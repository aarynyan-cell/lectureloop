// 浏览器端的统一 AI 客户端：按"笔记/词汇"与"实时翻译"各自选中的服务商调用。
//   Anthropic → 官方 SDK 的浏览器打包（流式 + 结构化输出 + 服务端 fallbacks）
//   其它      → OpenAI 兼容接口（llm-openai.js）；浏览器跨域被拦截时自动走同源中继（/relay）
// 提示词、Schema 与结果校验在共享的 ai-tasks.js，所有服务商完全一致。
import { requests, requestBucket, ratePolicy, estimateTokens } from './request-queue.js';
import { ApiError } from './errors.js';
import { watchTask, sanitizeWatch } from './watch-core.js';
import { practiceTask, sanitizePractice } from './practice-core.js';
import { resolveGloss } from './gloss-result.js';
import { askOllama } from './ollama.js';
import { byok } from './byok.js';
import { PROVIDERS, detectProvider, pickModels } from './providers.js';
import { askJsonOpenAI, listModels } from './llm-openai.js';
import { localNotesTask, notesTask, sanitizeNotes, languageTask, sanitizeLanguage, translateTask, glossTask, glossaryTask, sanitizeGlossary, recapTask, sanitizeRecap, alignTranslation, supportsServerFallback, FALLBACK_BETA, looksLikeNotes, looksLikeLanguage } from './ai-tasks.js';

// ---------- 中继 ----------
const relay = { checked: false, ok: false };
async function relayAvailable() {
  if (relay.checked) return relay.ok;
  relay.checked = true;
  try { relay.ok = !!(await (await fetch('relay')).json()).relay; } catch { relay.ok = false; }
  return relay.ok;
}
/** 对 CORS 情况未知的服务商：先直连，网络层失败（TypeError，通常是跨域）再走中继 */
export function fetchFor(p) {
  return async (url, init = {}) => {
    if (p.cors === 'yes' || p.cors === 'direct') return fetch(url, init);
    try {
      return await fetch(url, init);
    } catch (e) {
      if (!(e instanceof TypeError) || !(await relayAvailable())) throw e;
      return fetch('relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body ?? null }), signal: init.signal });
    }
  };
}

// ---------- Anthropic（官方 SDK 浏览器版）----------
let Anthropic = null;
let client = null;
let sig = '';
async function anthropicClient(key, base) {
  Anthropic ||= (await import('../../vendor/anthropic-sdk.mjs')).default;
  const s = `${key}|${base}`;
  if (!client || s !== sig) {
    client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, ...(base ? { baseURL: base } : {}) }); // 密钥属于用户本人，只在本人浏览器里使用
    sig = s;
  }
  return client;
}
function wrapAnthropic(e) {
  if (e instanceof ApiError) return e;
  if (e?.name === 'AbortError' || e?.name === 'APIUserAbortError') return new ApiError('abort', '已取消请求');
  if (Anthropic) {
    if (e instanceof Anthropic.AuthenticationError) return new ApiError('auth', 'Claude 密钥无效或无权限', 401);
    if (e instanceof Anthropic.PermissionDeniedError) return new ApiError('auth', '这个密钥没有调用该模型的权限', 403);
    if (e instanceof Anthropic.RateLimitError) return new ApiError('rate_limit', 'Claude 请求过于频繁或额度不足，请稍后重试', 429);
    if (e instanceof Anthropic.BadRequestError) return new ApiError('bad_request', `Claude 拒绝了请求参数：${e.message}`, 400);
    if (e instanceof Anthropic.APIConnectionError) return new ApiError('network', '无法连接 Claude API（网络或浏览器拦截）', 0);
    if (e instanceof Anthropic.APIError) return new ApiError('upstream', `Claude API 错误 ${e.status}：${e.message}`, e.status || 0);
  }
  return new ApiError('upstream', String(e?.message || e));
}
async function askAnthropic({ key, model, base }, { system, user, schema, effort, maxTokens }, { signal, timeoutMs = 120000 } = {}) {
  const c = await anthropicClient(key, base);
  const body = { model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }], output_config: { effort, format: { type: 'json_schema', schema } } };
  const fb = supportsServerFallback(model);
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) ctl.abort();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let msg;
  try {
    msg = fb ? await c.beta.messages.stream({ ...body, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal: ctl.signal }).finalMessage() : await c.messages.stream(body, { signal: ctl.signal }).finalMessage();
  } catch (e) {
    if (signal?.aborted) throw new ApiError('abort', '已取消请求');
    if (ctl.signal.aborted) throw new ApiError('timeout', `请求超时（${Math.ceil(timeoutMs / 1000)} 秒），请缩短输入或稍后重试`);
    if (fb && e instanceof Anthropic.BadRequestError && /fallback|beta/i.test(e.message || '')) {
      try { msg = await c.messages.stream(body, { signal: ctl.signal }).finalMessage(); } catch (e2) { throw signal?.aborted ? new ApiError('abort', '已取消请求') : ctl.signal.aborted ? new ApiError('timeout', '请求超时，请缩短输入或稍后重试') : wrapAnthropic(e2); }
    } else throw wrapAnthropic(e);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
  if (msg.stop_reason === 'refusal') {
    const d = msg.stop_details || {};
    throw new ApiError('refusal', `模型拒绝了该请求（${d.category || 'unknown'}）${d.explanation ? '：' + d.explanation : ''}`, 422);
  }
  if (msg.stop_reason === 'max_tokens') throw new ApiError('max_tokens', '输出被截断（超过 max_tokens），请缩短输入', 422);
  const text = (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return { data: JSON.parse(text), model: msg.model || model }; } catch { throw new ApiError('bad_json', '模型返回的内容不是有效 JSON'); }
}

// ---------- 统一入口 ----------
async function ask(sel, task, options = {}) {
  if (!sel) throw new ApiError('no_key', '未设置 API 密钥');
  if (!sel.model) throw new ApiError('no_model', `请先为 ${sel.provider.name} 选择模型`);
  const bucket = requestBucket(sel), policy = ratePolicy(sel.id, sel.profile);
  const budget = sel.profile !== 'standard' && ['groq', 'gemini'].includes(sel.id) ? Math.min(task.maxTokens, 3000) : task.maxTokens;
  if (sel.id === 'ollama') return requests.run('ollama:local', () => askOllama(sel, task, options), { policy, signal: options.signal, onStatus: options.onStatus });
  if (sel.provider.kind === 'anthropic') return requests.run(bucket, () => askAnthropic(sel, task, options), { policy, signal: options.signal, onStatus: options.onStatus });
  const direct = fetchFor(sel.provider);
  const fetchFn = async (url, init) => { const response = await direct(url, init); await requests.observe(bucket, response); return response; };
  const schedule = (run) => requests.run(bucket, run, {
    policy, signal: options.signal, onStatus: options.onStatus,
    tokens: estimateTokens(task.system + task.user + JSON.stringify(task.schema)) + budget,
  });
  return askJsonOpenAI({ p: sel.provider, key: sel.key, model: sel.model, base: sel.base || sel.provider.base, fetchFn, ...task, maxTokens: budget, signal: options.signal, schedule });
}

export async function notesInBrowser(p, options = {}) {
  const selection = options.selection || byok.sel('main');
  const { data, model } = await ask(selection, selection?.id === 'ollama' ? localNotesTask(p) : notesTask(p), options);
  if (!looksLikeNotes(data)) throw new ApiError('bad_json', '模型返回的结构不符合要求（可换一个更强的模型）');
  return { model, notes: sanitizeNotes(data, p.cues.length) };
}
export async function watchInBrowser(p, options = {}) {
  const selection = byok.sel(p.mode === 'translate' ? 'fast' : 'main');
  if (p.mode === 'translate') {
    const { translateWatch } = await import('./watch-translation.js');
    return translateWatch(p, async task => (await ask(selection, watchTask(task), options)).data, options);
  }
  const { data } = await ask(selection, watchTask(p), options);
  return sanitizeWatch(data, p.mode, p.items);
}
export async function practiceInBrowser(p, options = {}) {
  const { data, model } = await ask(options.selection || byok.sel('main'), practiceTask(p), options);
  return { model, report: sanitizePractice(data, p.cues) };
}
export async function languageInBrowser(p, options = {}) {
  const { data, model } = await ask(options.selection || byok.sel('main'), languageTask(p), options);
  if (!looksLikeLanguage(data)) throw new ApiError('bad_json', '模型返回的结构不符合要求（可换一个更强的模型）');
  return { model, language: sanitizeLanguage(data, p.cues) };
}
export async function translateInBrowser({ source, targets, items, context = [], glossary = [], accent, fixes = [], background = '', mode }, sel = byok.sel('fast'), options = {}) {
  const results = {};
  await Promise.all(targets.filter((t) => t !== source).map(async (target) => {
    if(mode==='gloss'){results[target]=await resolveGloss({items,source,context,glossary,accent,fixes,background},async p=>(await ask(sel,glossTask(p),options)).data,options);return;}
    const task = translateTask({ items, source, target, context, glossary, accent, fixes });
    const { data } = await ask(sel, task, options);
    const out = alignTranslation(items, data);
    if (!out) throw new ApiError('bad_json', '翻译结果为空');
    results[target] = out;
  }));
  return { provider: sel?.id || 'browser', results };
}

/** 课堂讲解：总结并讲解刚才这一段（用"笔记/词汇"那个服务商；质量比速度重要） */
export async function recapInBrowser(p, options = {}) {
  const { data, model } = await ask(byok.sel('main'), recapTask(p), options);
  const recap = sanitizeRecap(data, p.cues[0].i, p.cues.at(-1).i);
  if (!recap) throw new ApiError('bad_json', '模型没有返回有效的讲解（可换一个更强的模型）');
  return { model, recap };
}

/** 根据课程题目/目录生成术语表（用"笔记/词汇"那个服务商，不追求速度） */
export async function glossaryInBrowser(p) {
  const { data, model } = await ask(byok.sel('main'), glossaryTask(p));
  return { model, terms: sanitizeGlossary(data, p.existing || []) };
}

/** 用某个已保存的服务商翻译一句话，验证"能真正调用"（比只列模型更接近真实使用） */
export async function testProvider(id, { timeoutMs = 45000, onStatus } = {}) {
  const e = byok.get(id);
  const provider = PROVIDERS[id];
  if (!e) throw new ApiError('no_key', '未保存该服务商的密钥');
  const picked = pickModels(provider, e.models || []);
  const sel = { id, provider, key: e.key, profile: e.profile || 'free', model: (e.fastModel || e.model || picked.fast || picked.main)?.replace(/^models\//, ''), base: e.base || byok.baseOverride(id) || '' };
  const ctl = new AbortController(); let timer;
  // A health check includes queue/lock waiting in its deadline. Aborted queued
  // checks cannot later send a request after the UI has already reported timeout.
  const deadline = new Promise((_, reject) => { timer = setTimeout(() => { ctl.abort(); reject(new ApiError('timeout', `连接测试超过 ${Math.ceil(timeoutMs / 1000)} 秒（含排队等待），已取消。请检查网络、额度或换一个模型后再试。`)); }, timeoutMs); });
  try {
    const task = watchTask({ mode: 'translate', source: 'en', target: 'zh', items: [{ i: 0, t: 'Today we are talking about decision trees.' }] });
    const { data } = await Promise.race([ask(sel, { ...task, maxTokens: 400 }, { signal: ctl.signal, onStatus }), deadline]);
    return sanitizeWatch(data, 'translate', [{ i: 0 }]).translations[0].t;
  } finally { clearTimeout(timer); }
}

// ---------- 识别 + 探测 ----------
async function anthropicModels(key, base) {
  let r;
  try {
    r = await fetch(`${base || PROVIDERS.anthropic.base}/v1/models?limit=100`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
  } catch (e) {
    throw new ApiError('network', '无法连接 Anthropic（网络问题）');
  }
  if (r.status === 401 || r.status === 403) throw new ApiError('auth', '密钥无效或无权限', r.status);
  if (!r.ok) throw new ApiError('upstream', `HTTP ${r.status}`, r.status);
  return ((await r.json()).data || []).map((m) => m.id);
}

/**
 * 识别并验证密钥：按格式得到候选服务商，逐个调用其 /models，第一个返回成功的就是它。
 * @param {{candidates?:string[], base?:string}} opts  candidates 指定服务商（高级选项）；base 为自定义 Base URL
 * @returns {Promise<{ok:true,id:string,models:string[],main:string|null,fast:string|null}|{ok:false,tried:{id:string,code:string,message:string}[]}>}
 */
export async function probeKey(key, { candidates, base } = {}) {
  const ids = candidates?.length ? candidates : detectProvider(key).map((c) => c.id);
  const tried = [];
  for (const id of ids) {
    const p = PROVIDERS[id];
    const b = base || byok.baseOverride(id);
    try {
      const models = id === 'anthropic' ? await anthropicModels(key, b) : await listModels(p, key, { fetchFn: fetchFor(p), base: b || p.base });
      return { ok: true, id, models, ...pickModels(p, models) };
    } catch (e) {
      tried.push({ id, code: e.code || 'error', message: e.message });
    }
  }
  return { ok: false, tried };
}
