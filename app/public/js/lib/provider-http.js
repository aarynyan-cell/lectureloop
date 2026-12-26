// 文本 API 的超时、错误诊断与有上限的重试；不会记录密钥或请求正文。
import { ApiError } from './errors.js';

const cancelled = () => new ApiError('abort', '已取消请求');
const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(cancelled());
  const abort = () => { clearTimeout(timer); reject(cancelled()); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
});

function safeDetail(text, key) {
  let out = String(text || '');
  if (key) out = out.split(key).join('[密钥已隐藏]');
  return out.replace(/Bearer\s+\S+|(?:AIza|gsk_|sk-)[\w-]{12,}/gi, '[密钥已隐藏]').slice(0, 500);
}

async function statusError(r, key) {
  const raw = await r.text();
  let body;
  try { body = JSON.parse(raw); } catch { body = {}; }
  const upstream = body?.error || body;
  const detail = safeDetail(upstream?.message || (typeof upstream === 'string' ? upstream : raw), key);
  const providerCode = safeDetail(upstream?.code || upstream?.status || '', key);
  const details = Array.isArray(upstream?.details) ? upstream.details : [];
  const retryInfo = details.find((d) => String(d['@type']).endsWith('RetryInfo'));
  const ra = r.headers.get('retry-after')?.trim() || null;
  let retryAfter = ra == null ? Number.parseFloat(retryInfo?.retryDelay) : Number(ra);
  if (ra != null && !Number.isFinite(retryAfter)) retryAfter = (Date.parse(ra) - Date.now()) / 1000;
  if (!Number.isFinite(retryAfter) || retryAfter < 0) retryAfter = null;
  const quotaText = `${providerCode} ${detail} ${JSON.stringify(details)}`;
  const daily = /per.?day|daily|\bRPD\b|\bTPD\b|requestsperday|tokensperday/i.test(quotaText);
  const quota = /insufficient_quota|billing|payment|credit|limit\s*[:=]\s*0\b|quotaValue"\s*:\s*"?0\b/i.test(quotaText);
  const extra = { providerCode, retryAfter, quotaKind: daily ? 'daily' : quota ? 'quota' : 'unknown', retryable: false };
  const suffix = detail ? `：${detail}` : '';
  if (r.status === 401 || r.status === 403) return new ApiError('auth', `密钥或访问权限被拒绝（${r.status}）${suffix}`, r.status, extra);
  if (r.status === 429) {
    extra.retryable = !daily && !quota && retryAfter !== null && retryAfter <= 30;
    const hint = daily ? '每日额度已用完，需等待重置' : quota ? '当前模型的额度或计费配置不可用，请检查服务商控制台' : '触发请求频率或 token 限制，请降低频率或缩短输入';
    return new ApiError('rate_limit', `${hint}（429）${retryAfter !== null ? `，建议等待 ${Math.ceil(retryAfter)} 秒` : ''}${suffix}`, 429, extra);
  }
  if (r.status >= 500) {
    extra.retryable = [500, 502, 503, 504].includes(r.status);
    return new ApiError('upstream', `服务商暂时不可用（${r.status}）${suffix}`, r.status, extra);
  }
  return new ApiError('bad_request', `服务商拒绝了请求（${r.status}）${suffix}`, r.status, extra);
}

/** 读完整个响应也计入超时；最多重试两次，长等待/每日额度/参数/认证错误不自动重试。 */
export async function fetchApi(url, init = {}, { fetchFn = fetch, key = '', timeoutMs = 120000, maxRetries = 2, sleep = wait, schedule = (run) => run() } = {}) {
  const retries = Math.max(0, Math.min(2, maxRetries));
  for (let attempt = 0; ; attempt++) {
    if (init.signal?.aborted) throw cancelled();
    let error;
    try {
      return await schedule(async () => {
        if (init.signal?.aborted) throw cancelled();
        const ctl = new AbortController();
        const abort = () => ctl.abort();
        init.signal?.addEventListener('abort', abort, { once: true });
        // 排队时间不计入网络超时；只有实际发送时才启动计时器。
        const timer = setTimeout(() => ctl.abort(), timeoutMs);
        try {
          const r = await fetchFn(url, { ...init, signal: ctl.signal });
          const text = await r.text();
          const response = new Response([204, 205, 304].includes(r.status) ? null : text, { status: r.status, statusText: r.statusText, headers: r.headers });
          if (!response.ok) throw await statusError(response, key);
          return response;
        } catch (e) {
          if (init.signal?.aborted) throw cancelled();
          if (ctl.signal.aborted) throw new ApiError('timeout', `请求超时（${Math.ceil(timeoutMs / 1000)} 秒），请缩短输入或稍后重试`);
          if (e instanceof TypeError) throw new ApiError('network', '无法连接服务商（网络问题、浏览器跨域限制，或需要使用中继）');
          throw e;
        } finally {
          clearTimeout(timer);
          init.signal?.removeEventListener('abort', abort);
        }
      });
    } catch (e) { error = e; }
    if (attempt >= retries || !error.retryable || error.retryAfter > 30) throw error;
    const delay = error.retryAfter == null ? 1000 * 2 ** attempt + Math.floor(Math.random() * 250) : Math.max(250, error.retryAfter * 1000);
    await sleep(delay, init.signal);
  }
}
