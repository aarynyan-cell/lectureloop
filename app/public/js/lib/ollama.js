// Native Ollama transport. Local inference only; never falls back to a cloud provider.
import { ApiError } from './errors.js';
import { fetchApi } from './provider-http.js';
import { estimateTokens } from './request-queue.js';

export const OLLAMA_BASE = 'http://127.0.0.1:11434';
let useProxy = false;
export const setOllamaProxy = (enabled) => { useProxy = !!enabled; };
export function localBase(base = OLLAMA_BASE) {
  let u;
  try { u = new URL(base || OLLAMA_BASE); } catch { throw new ApiError('bad_request', 'Ollama 地址无效'); }
  if (u.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(u.hostname) || u.username || u.password || u.search || u.hash || !['', '/'].includes(u.pathname)) throw new ApiError('bad_request', 'Ollama 仅支持本机地址，例如 http://127.0.0.1:11434');
  return u.origin;
}
export const localModels = (data) => (data?.models || []).filter((m) => !m.remote_host && !m.remote_model && !/cloud/i.test(m.name || m.model || '')).map((m) => m.name || m.model).filter(Boolean);
const endpoint = (base, path) => useProxy && ['http://127.0.0.1:11434', 'http://localhost:11434'].includes(localBase(base)) ? `api/ollama/${path}` : `${localBase(base)}/api/${path}`;
async function call(base, path, body, { signal, fetchFn = fetch, timeoutMs = 300000 } = {}) {
  try {
    const r = await fetchApi(endpoint(base, path), { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal }, { fetchFn, timeoutMs, maxRetries: 0 });
    const j = await r.json();
    if (j.error) throw new ApiError('upstream', String(j.error));
    return j;
  } catch (e) {
    if (e.code === 'network' || e.code === 'auth') throw new ApiError(e.code, '无法连接本机 Ollama。请启动 ollama serve；在线版需允许当前站点的 OLLAMA_ORIGINS 和浏览器的本地网络访问，或改用本地版。');
    if (e.status === 404) throw new ApiError('no_model', '本机没有这个模型，请先执行 ollama pull 模型名，再检测模型。');
    throw e;
  }
}
export async function listOllama(base = OLLAMA_BASE, options = {}) {
  return localModels(await call(base, 'tags', null, { timeoutMs: 5000, ...options }));
}
export async function askOllama({ model, base = OLLAMA_BASE }, task, options = {}) {
  const models = await listOllama(base, options);
  if (!models.includes(model)) throw new ApiError('no_model', '请选择已经下载到本机的 Ollama 模型（不使用 cloud 模型）');
  const maxTokens = Math.min(task.maxTokens || 3000, 3000);
  if (estimateTokens(task.system + task.user + JSON.stringify(task.schema)) + maxTokens > 7600) throw new ApiError('input_too_large', '该段超过本地模型的上下文预算，将缩小分段');
  const j = await call(base, 'chat', {
    model, stream: false, think: false, keep_alive: '5m', format: task.schema,
    options: { num_ctx: 8192, num_predict: maxTokens, temperature: 0.2 },
    messages: [{ role: 'system', content: task.system + '\nReturn only the JSON matching the supplied schema.' }, { role: 'user', content: task.user }],
  }, options);
  if (j.done_reason === 'length') throw new ApiError('max_tokens', '本地模型输出被截断，将缩小分段');
  try { return { data: JSON.parse(j.message.content), model: j.model || model }; }
  catch { throw new ApiError('bad_json', '本地模型没有返回有效 JSON，请换一个指令模型或缩小分段'); }
}
