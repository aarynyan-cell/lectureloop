// 同一服务商/模型串行预算；Web Locks + localStorage 协调同源标签页。只保存计数，不保存密钥/正文。
import { ApiError } from './errors.js';
export const delay = (ms, signal) => new Promise((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(new ApiError('abort', '已暂停，进度已保存')); };
  if (signal?.aborted) return reject(new ApiError('abort', '已暂停，进度已保存'));
  const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
  signal?.addEventListener('abort', stop, { once: true });
});
export const estimateTokens = (s) => Math.ceil((String(s).match(/[\u0000-\u007f]/g)?.length || 0) / 3 + (String(s).match(/[^\u0000-\u007f]/g)?.length || 0) * 2);
export function ratePolicy(id, profile = 'free') {
  if (id === 'ollama' || id === 'custom') return { rpm: 120, tpm: 0 };
  if (profile === 'standard') return { rpm: 30, tpm: 0 };
  return id === 'groq' ? { rpm: 8, tpm: 7000 } : id === 'gemini' ? { rpm: 4, tpm: 50000 } : { rpm: 20, tpm: 0 };
}
const memory = new Map();
const storage = {
  get(k) { try { return JSON.parse(localStorage.getItem('lectureloop.budget.' + k)) || {}; } catch { return memory.get(k) || {}; } },
  set(k, v) { memory.set(k, v); try { localStorage.setItem('lectureloop.budget.' + k, JSON.stringify(v)); } catch {} },
};
export class RequestQueue {
  constructor({ state = storage, now = Date.now, sleep = delay, locks = globalThis.navigator?.locks } = {}) { this.state = state; this.now = now; this.sleep = sleep; this.locks = locks; this.tails = new Map(); }
  reset(bucket) { this.state.set(bucket, {}); }
  async run(bucket, fn, { policy = ratePolicy(''), tokens = 0, signal, onStatus } = {}) {
    if (policy.tpm && tokens > policy.tpm) throw new ApiError('input_too_large', '单次请求超过当前 token 预算，将尝试缩小分段', 413);
    const previous = this.tails.get(bucket) || Promise.resolve();
    const run = async () => {
      if (signal?.aborted) throw new ApiError('abort', '已暂停，进度已保存');
      const take = async () => {
        for (;;) {
          if (signal?.aborted) throw new ApiError('abort', '已暂停，进度已保存');
          const now = this.now(), s = this.state.get(bucket);
          if (s.blocked && s.until > now) throw new ApiError('rate_limit', '此模型的每日额度或账户额度已用完。已暂停请求；额度恢复后在设置里点“重新检查额度”。', 429, { quotaKind: 'daily', retryAfter: (s.until - now) / 1000 });
          const events = (s.events || []).filter((e) => now - e.t < 60000);
          let until = Math.max(s.cooldown || 0, (s.last || 0) + 60000 / policy.rpm);
          if (policy.tpm && events.reduce((n, e) => n + e.tokens, tokens) > policy.tpm) until = Math.max(until, events[0].t + 60010);
          if (until > now) { onStatus?.({ stage: 'waiting', message: `等待服务商预算，约 ${Math.ceil((until - now) / 1000)} 秒`, waitMs: until - now }); await this.sleep(Math.min(until - now, 30000), signal); continue; }
          this.state.set(bucket, { ...s, blocked: false, last: now, events: [...events, { t: now, tokens }] });
          onStatus?.({ stage: 'requesting', message: '正在处理当前分段' });
          return fn();
        }
      };
      return this.locks ? this.locks.request('lectureloop.api.' + bucket, { signal }, take).catch((e) => { if (signal?.aborted || e?.name === 'AbortError') throw new ApiError('abort', '已暂停，进度已保存'); throw e; }) : take();
    };
    const next = previous.catch(() => {}).then(run);
    const tail = next.catch(() => {}); this.tails.set(bucket, tail);
    try { return await next; } finally { if (this.tails.get(bucket) === tail) this.tails.delete(bucket); }
  }
  async observe(bucket, response) {
    if (response.status !== 429) return;
    let body = ''; try { body = await response.clone().text(); } catch {}
    const daily = /per.?day|daily|\bRPD\b|\bTPD\b|requestsperday|insufficient_quota|billing|limit\s*[:=]\s*0\b|quotaValue"\s*:\s*"?0\b/i.test(body);
    const ra = response.headers.get('retry-after');
    let sec = ra == null ? NaN : Number(ra);
    if (ra != null && !Number.isFinite(sec)) sec = (Date.parse(ra) - this.now()) / 1000;
    if (!Number.isFinite(sec)) { const m = body.match(/"retryDelay"\s*:\s*"([\d.]+)s"/); sec = m ? +m[1] : daily ? 86400 : 60; }
    const s = this.state.get(bucket), until = this.now() + Math.max(1, sec) * 1000;
    this.state.set(bucket, { ...s, ...(daily ? { blocked: true, until } : { cooldown: until }) });
  }
}
export const requests = new RequestQueue();
export const requestBucket = (sel) => `${sel.id}:${sel.model}`;
