import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askOllama, listOllama, localBase, setOllamaProxy } from '../public/js/lib/ollama.js';
import { proxyOllama } from '../server/ollama.js';
import { relayHosts } from '../public/js/lib/providers.js';
const tags = { models: [{ name: 'qwen3:8b' }, { name: 'large:cloud' }, { name: 'alias', remote_host: 'https://ollama.com' }] };
const task = { system: 'Return JSON', user: 'Hello', schema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }, maxTokens: 3000 };
test('Ollama permits loopback only and excludes cloud models from discovery', async () => {
  assert.equal(localBase(), 'http://127.0.0.1:11434');
  for (const base of ['https://ollama.com', 'http://localhost.evil.test', 'http://user:pass@localhost:11434', 'http://127.0.0.1:11434/redirect', 'http://192.168.1.1:11434']) assert.throws(() => localBase(base));
  assert.deepEqual(await listOllama(undefined, { fetchFn: async () => Response.json(tags) }), ['qwen3:8b']);
  assert.equal(relayHosts().has('127.0.0.1'), false);
});
test('Ollama uses bounded context, schema and no thinking; accepts valid output', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({url, init}); return Response.json(url.endsWith('/tags') ? tags : { model: 'qwen3:8b', done_reason: 'stop', message: { content: '{"answer":"你好"}' } }); };
  const r = await askOllama({ model: 'qwen3:8b' }, task, { fetchFn });
  assert.equal(r.data.answer, '你好');
  const b = JSON.parse(calls.at(-1).init.body);
  assert.equal(b.think, false); assert.equal(b.stream, false); assert.deepEqual(b.format, task.schema);
  assert.equal(b.options.num_ctx, 8192); assert.equal(b.options.num_predict, 3000);
  assert.equal(calls.at(-1).init.headers.Authorization, undefined);
  await assert.rejects(askOllama({model:'large:cloud'}, task, {fetchFn}), (e) => e.code === 'no_model');
  await assert.rejects(askOllama({model:'qwen3:8b'}, {...task,user:'课'.repeat(5000)}, {fetchFn}), (e) => e.code === 'input_too_large');
});
test('truncated local generation is surfaced to resumable chunk splitter, no fallback', async () => {
  const fetchFn = async (url) => Response.json(url.endsWith('/tags') ? tags : { done_reason: 'length', message: { content: '{' } });
  await assert.rejects(askOllama({model:'qwen3:8b'}, task, {fetchFn}), (e) => e.code === 'max_tokens');
});
test('local bridge rejects foreign origins, rebinding hosts and model management', async () => {
  const never = async () => { throw new Error('must not fetch'); };
  for (const req of [new Request('http://evil.test:8787/api/ollama/tags'), new Request('http://127.0.0.1:8787/api/ollama/tags', {headers:{origin:'https://evil.test'}}), new Request('http://127.0.0.1:8787/api/ollama/pull',{method:'POST'})]) assert.ok((await proxyOllama(req,{fetchFn:never})).status >= 400);
});
test('local bridge forwards only local model and bounded options', async () => {
  let body;
  const fetchFn = async (url, init) => { if(url.endsWith('/tags')) return Response.json(tags); body=JSON.parse(init.body); return Response.json({message:{content:'{}'}}); };
  const req = new Request('http://localhost:8787/api/ollama/chat',{method:'POST',headers:{origin:'http://localhost:8787'},body:JSON.stringify({model:'qwen3:8b',messages:[{role:'user',content:'Hi'}],options:{num_ctx:1000000,num_predict:100000},tools:[{}]})});
  assert.equal((await proxyOllama(req,{fetchFn})).status,200);
  assert.equal(body.options.num_ctx,8192); assert.equal(body.options.num_predict,3000); assert.equal(body.tools,undefined);
});
test('local app uses same-origin bridge for default endpoint', async () => {
  setOllamaProxy(true);
  try { await listOllama(undefined,{fetchFn:async(url)=>{assert.equal(url,'api/ollama/tags'); return Response.json(tags);}}); }
  finally { setOllamaProxy(false); }
});

test('local notes use a concise schema and normalize omitted optional fields', async () => {
  const {localNotesTask,sanitizeNotes} = await import('../public/js/lib/ai-tasks.js');
  const t = localNotesTask({noteLang:'zh',cues:[{i:0,t:'Plants need sunlight.'}],segment:true});
  assert.deepEqual(t.schema.required, ['overview','parts','key_points']);
  assert.ok(t.system.includes('简体中文')); assert.equal(t.maxTokens,1800);
  const n=sanitizeNotes({overview:'植物需要阳光。',parts:[{start_cue:0,title:'植物',summary:'植物需要阳光。'}],key_points:[{cue:0,text:'植物需要阳光。'}]},1);
  assert.deepEqual(n.formulas,[]); assert.deepEqual(n.concepts,[]);
});
