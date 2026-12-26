import test from 'node:test';
import assert from 'node:assert/strict';
import { byok } from '../public/js/lib/byok.js';
import { testProvider } from '../public/js/lib/llm-client.js';
import { requests } from '../public/js/lib/request-queue.js';

function setup(t, model) {
  const oldStorage = globalThis.localStorage, oldFetch = globalThis.fetch, data = new Map();
  globalThis.localStorage = { getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k) };
  byok.save('groq', {key:'test-placeholder',model,fastModel:model});
  t.after(()=>{globalThis.localStorage=oldStorage;globalThis.fetch=oldFetch;});
}
test('provider health deadline aborts an unresponsive request and reports progress', async t => {
  setup(t,'health-network'); let signal; const statuses=[];
  globalThis.fetch = (_,init) => new Promise((resolve,reject) => { signal=init.signal; signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}); });
  await assert.rejects(testProvider('groq',{timeoutMs:30,onStatus:s=>statuses.push(s.stage)}),e=>e.code==='timeout');
  assert.equal(signal.aborted,true);
  assert.deepEqual(statuses,['requesting']);
});
test('health deadline also bounds same-model queue waits and prevents late requests', async t => {
  setup(t,'health-queued'); let release, started, calls=0;
  const ready=new Promise(r=>{started=r;});
  const block=requests.run('groq:health-queued',()=>new Promise(r=>{release=r;started();}));
  await ready;
  globalThis.fetch=async()=>{calls++;throw new Error('must not send after timeout');};
  await assert.rejects(testProvider('groq',{timeoutMs:20}),e=>e.code==='timeout');
  release(); await block;
  await new Promise(r=>setTimeout(r,10));
  assert.equal(calls,0);
});
