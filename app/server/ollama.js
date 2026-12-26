// Same-origin local bridge, with a fixed loopback destination and no model management APIs.
import { localModels, OLLAMA_BASE } from '../public/js/lib/ollama.js';
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
export async function proxyOllama(request, { fetchFn = fetch, base = OLLAMA_BASE } = {}) {
  const url = new URL(request.url);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || (request.headers.get('origin') && request.headers.get('origin') !== url.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: '只允许本机同源访问' }, 403);
  const path = url.pathname.replace('/api/ollama/', '');
  if ((path === 'tags' && request.method !== 'GET') || (path === 'chat' && request.method !== 'POST') || !['tags', 'chat'].includes(path)) return json({ error: 'Not Found' }, 404);
  try {
    const tags = await fetchFn(`${base}/api/tags`, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]) });
    if (!tags.ok) return json({ error: 'Ollama 模型列表不可用' }, tags.status);
    const data = await tags.json();
    const allowed = localModels(data);
    if (path === 'tags') return json({ models: allowed.map((name) => ({ name })) });
    const b = await request.json();
    if (!allowed.includes(b.model)) return json({ error: '请选择已下载的本地模型' }, 400);
    if (!Array.isArray(b.messages) || !b.messages.length || b.messages.length > 4 || b.messages.some((m) => !['system', 'user'].includes(m.role) || typeof m.content !== 'string') || JSON.stringify(b.messages).length > 50000) return json({ error: '请求格式或长度无效' }, 400);
    const body = { model: b.model, messages: b.messages, format: b.format || 'json', stream: false, think: false, keep_alive: '5m', options: { num_ctx: 8192, num_predict: Math.max(256, Math.min(3000, Number(b.options?.num_predict) || 3000)), temperature: 0.2 } };
    const r = await fetchFn(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.any([request.signal, AbortSignal.timeout(300000)]) });
    return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  } catch (e) { return json({ error: e.name === 'TimeoutError' ? 'Ollama 请求超时，请减小模型或分段' : '无法连接本机 Ollama，请先启动 ollama serve' }, 503); }
}
