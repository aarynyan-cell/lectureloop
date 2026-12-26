import test from 'node:test';
import assert from 'node:assert/strict';
import { askJsonOpenAI, listModels } from '../public/js/lib/llm-openai.js';
import { fetchApi } from '../public/js/lib/provider-http.js';
import { PROVIDERS, pickModels } from '../public/js/lib/providers.js';
import { relayResponseHeaders } from '../worker/relay.js';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const ok = () => json({ choices: [{ finish_reason: 'stop', message: { content: '{"items":[{"i":0,"t":"你好"}]}' } }] });
const task = { p: PROVIDERS.groq, key: 'dummy-test-key', model: 'openai/gpt-oss-20b', system: 'Return JSON', user: 'Hello', schema: { type: 'object' } };

test('503 重试成功且保持相同请求', async () => {
  const bodies = [], waits = [];
  const r = await askJsonOpenAI({ ...task, sleep: async (ms) => waits.push(ms), fetchFn: async (_url, init) => {
    bodies.push(init.body);
    return bodies.length === 1 ? json({ error: { message: 'Model is overloaded' } }, 503) : ok();
  } });
  assert.equal(r.data.items[0].t, '你好');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.equal(waits.length, 1);
});

test('持续 503 最多重试两次，保留上游原因', async () => {
  let calls = 0;
  await assert.rejects(askJsonOpenAI({ ...task, sleep: async () => {}, fetchFn: async () => {
    calls++; return json({ error: { message: 'Model overloaded', status: 'UNAVAILABLE' } }, 503);
  } }), (e) => e.status === 503 && /Model overloaded/.test(e.message) && e.providerCode === 'UNAVAILABLE');
  assert.equal(calls, 3);
});

test('Groq 429 遵循 Retry-After', async () => {
  let calls = 0; const waits = [];
  await askJsonOpenAI({ ...task, sleep: async (ms) => waits.push(ms), fetchFn: async () => ++calls === 1 ? json({ error: { message: 'tokens per minute exceeded' } }, 429, { 'retry-after': '2' }) : ok() });
  assert.deepEqual(waits, [2000]);
  assert.equal(calls, 2);
});

test('Gemini RetryInfo 提供退避时间', async () => {
  let calls = 0; const waits = [];
  await askJsonOpenAI({ ...task, sleep: async (ms) => waits.push(ms), fetchFn: async () => ++calls === 1 ? json({ error: { message: 'rate limit', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3s' }] } }, 429) : ok() });
  assert.deepEqual(waits, [3000]);
});

test('每日额度、零额度、长时间及无重置时间的 429 不反复请求', async () => {
  for (const [message, headers, kind] of [
    ['Requests per day exhausted', { 'retry-after': '2' }, 'daily'],
    ['quota exceeded, limit: 0', { 'retry-after': '2' }, 'quota'],
    ['too many requests', { 'retry-after': '3600' }, 'unknown'],
    ['Resource exhausted', {}, 'unknown'],
  ]) {
    let calls = 0;
    await assert.rejects(askJsonOpenAI({ ...task, fetchFn: async () => { calls++; return json({ error: { message } }, 429, headers); } }), (e) => e.code === 'rate_limit' && e.quotaKind === kind);
    assert.equal(calls, 1);
  }
});

test('400/401/403/404 不重试；隐藏上游回显的密钥', async () => {
  for (const status of [400, 401, 403, 404]) {
    let calls = 0;
    await assert.rejects(askJsonOpenAI({ ...task, fetchFn: async () => { calls++; return json({ error: { message: `Rejected ${task.key}` } }, status); } }), (e) => e.status === status && !e.message.includes(task.key) && e.message.includes('已隐藏'));
    assert.equal(calls, 1);
  }
});

test('不支持 JSON Schema 时退回 JSON object', async () => {
  const modes = [];
  await askJsonOpenAI({ ...task, p: PROVIDERS.gemini, fetchFn: async (_url, init) => {
    modes.push(JSON.parse(init.body).response_format.type);
    return modes.length === 1 ? json({ error: { message: 'unsupported response_format json_schema' } }, 400) : ok();
  } });
  assert.deepEqual(modes, ['json_schema', 'json_object']);
});

test('输出截断保留明确错误', async () => {
  await assert.rejects(askJsonOpenAI({ ...task, fetchFn: async () => json({ choices: [{ finish_reason: 'length', message: { content: '{' } }] }) }), (e) => e.code === 'max_tokens');
});

test('超时终止挂起连接；已取消时不发请求', async () => {
  await assert.rejects(fetchApi('https://example.test', {}, { timeoutMs: 5, fetchFn: async (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  }) }), (e) => e.code === 'timeout');
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(fetchApi('https://example.test', { signal: ctl.signal }, { fetchFn: async () => assert.fail('must not fetch') }), (e) => e.code === 'abort');
});

test('模型列表去重、去 models/ 前缀、处理地址末尾斜杠', async () => {
  const models = await listModels(PROVIDERS.gemini, 'dummy', { base: 'https://example.test/v1/', fetchFn: async (url) => {
    assert.equal(url, 'https://example.test/v1/models');
    return json({ models: [{ name: 'models/gemini-3.8-flash' }, { name: 'models/gemini-3.8-flash' }] });
  } });
  assert.deepEqual(models, ['gemini-3.8-flash']);
});

test('只选择真实存在的文本模型，禁用已下线默认模型', () => {
  const selected = pickModels(PROVIDERS.groq, ['whisper-large-v3', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'canopylabs/orpheus-v1-english']);
  assert.equal(selected.main, 'qwen/qwen3.8-27b');
  assert.equal(selected.fast, 'openai/gpt-oss-20b');
  assert.deepEqual(selected.list, ['openai/gpt-oss-20b', 'qwen/qwen3.8-27b']);
  assert.equal(pickModels({ defaults: { main: 'retired-model' } }, ['current-model']).main, 'current-model');
  assert.equal(pickModels(PROVIDERS.groq, ['whisper-large-v3']).main, null);
});

test('Gemini 主模型优先 Flash，数值排序并排除专用模型', () => {
  const selected = pickModels(PROVIDERS.gemini, ['models/gemini-3.9-flash', 'models/gemini-3.10-flash', 'models/gemini-4-pro', 'models/gemini-4-live', 'models/gemini-3.8-flash-tts', 'models/lyria-4']);
  assert.equal(selected.main, 'gemini-3.10-flash');
  assert.equal(selected.list.length, 3);
});

test('中继保留重试与额度响应头，过滤其它响应头', () => {
  const headers = relayResponseHeaders(new Headers({ 'retry-after': '5', 'x-ratelimit-remaining-tokens': '42', 'set-cookie': 'secret' }));
  assert.equal(headers['retry-after'], '5');
  assert.equal(headers['x-ratelimit-remaining-tokens'], '42');
  assert.equal(headers['set-cookie'], undefined);
});


test('rate queue wait does not consume transport timeout and every retry is scheduled', async () => {
  let scheduled = 0, calls = 0;
  const r = await fetchApi('https://api.example.test', {}, {
    timeoutMs: 5,
    schedule: async (run) => { scheduled++; await new Promise((r) => setTimeout(r, 20)); return run(); },
    sleep: async () => {},
    fetchFn: async (_url, init) => { assert.equal(init.signal.aborted, false); calls++; return calls === 1 ? new Response('busy', {status:503}) : Response.json({ok:true}); },
  });
  assert.equal((await r.json()).ok, true); assert.equal(scheduled, 2);
});
