import test from 'node:test';
import assert from 'node:assert/strict';
import { splitCues, runLongTask } from '../public/js/lib/long-task.js';
import { RequestQueue } from '../public/js/lib/request-queue.js';
import { LiveQueue } from '../public/js/lib/live-queue.js';
const memory = () => { const m = new Map(); return { get: async (k) => m.get(k), put: async (k, v) => m.set(k, v) }; };
const lecture = (n = 2160) => Array.from({ length: n }, (_, i) => ({ i, t: `Minute ${i / 12}: We discuss topic ${i}, its definition and a worked example with careful explanations.` }));
const notes = (p) => ({ model: 'test', notes: { overview: 'Segment summary', parts: [{ startCue: 0, title: 'Topic', summary: 'Summary' }], keyPoints: p.cues.map((c) => ({ cue: c.i, text: c.t })), concepts: [], formulas: [], emphasized: [], questions: [] } });

test('三小时、2160句：所有内容完整分段，所有回听索引还原', async () => {
  const cues = lecture(), chunks = splitCues(cues), progress = [];
  assert.ok(chunks.length > 30);
  assert.deepEqual(chunks.flat(), cues);
  assert.ok(chunks.every((c) => c.reduce((n, x) => n + x.t.length + 20, 0) <= 4500));
  const r = await runLongTask('notes', { cues }, { identity: 'test', jobId: '3h', cache: memory(), runChunk: async (p) => notes(p), onProgress: async (x) => progress.push(x) });
  assert.deepEqual(r.notes.keyPoints.map((x) => x.cue), cues.map((c) => c.i));
  assert.equal(progress.at(-1).state, 'done');
  assert.equal(progress.at(-1).done, chunks.length);
});

test('失败后复用完成段；改变输入、模型或生成版本会使相应缓存失效', async () => {
  const cues = lecture(100), cache = memory(); let calls = 0;
  const opts = { identity: 'a', jobId: 'resume', cache, maxChars: 1500 };
  await assert.rejects(runLongTask('notes', { cues }, { ...opts, runChunk: async (p) => { if (++calls === 3) throw new Error('503'); return notes(p); } }));
  calls = 0;
  await runLongTask('notes', { cues }, { ...opts, runChunk: async (p) => { calls++; return notes(p); } });
  assert.equal(calls, splitCues(cues, 1500).length - 2);
  calls = 0;
  await runLongTask('notes', { cues }, { ...opts, runChunk: async (p) => { calls++; return notes(p); } });
  assert.equal(calls, 0);
  await runLongTask('notes', { cues }, { ...opts, identity: 'b', runChunk: async (p) => { calls++; return notes(p); } });
  assert.equal(calls, splitCues(cues, 1500).length);
});

test('超长单句不丢字；截断会细分，恢复时不会重试已知过大的父段', async () => {
  const cues = [{ i: 27, t: 'a long sentence '.repeat(400) }];
  assert.equal(splitCues(cues, 900).flat().map((c) => c.t).join(''), cues[0].t);
  const cache = memory(); let calls = 0;
  const runChunk = async (p) => { calls++; if (p.cues.reduce((n, c) => n + c.t.length, 0) > 900) throw Object.assign(new Error('truncated'), { code: 'max_tokens' }); return notes(p); };
  const r = await runLongTask('notes', { cues }, { identity: 'test', jobId: 'split', cache, runChunk });
  assert.ok(r.notes.keyPoints.every((p) => p.cue === 27));
  calls = 0;
  await runLongTask('notes', { cues }, { identity: 'test', jobId: 'split', cache, runChunk });
  assert.equal(calls, 0);
});

test('暂停后检查点可恢复，语言结果的局部序号还原且词汇去重', async () => {
  const cues = lecture(30), cache = memory(), ctl = new AbortController(); let calls = 0;
  const runChunk = async (p) => { calls++; return { model: 'test', language: { vocab: [{ term: 'tree', cue: 0 }], patterns: [{ template: 'For example', cue: 1 }], corrections: [{ wrong: 'treat', right: 'tree', cues: [0], count: 1 }] } }; };
  await assert.rejects(runLongTask('language', { cues }, { identity: 't', jobId: 'lang', cache, maxChars: 1000, signal: ctl.signal, runChunk, onProgress: async (p) => { if (p.done === 1) ctl.abort(); } }), (e) => e.code === 'abort');
  const r = await runLongTask('language', { cues }, { identity: 't', jobId: 'lang', cache, maxChars: 1000, runChunk });
  assert.equal(r.language.vocab.length, 1);
  assert.equal(r.language.corrections[0].count, splitCues(cues, 1000).length);
});

test('请求队列串行，token预算与 Retry-After 冷却跨实例保持', async () => {
  const m = new Map(), state = { get: (k) => m.get(k) || {}, set: (k, v) => m.set(k, v) };
  let now = 1000000; const times = [];
  const q = new RequestQueue({ state, now: () => now, sleep: async (ms) => { now += ms; }, locks: null });
  await Promise.all([1, 2, 3].map(() => q.run('g', async () => times.push(now), { tokens: 4000, policy: { rpm: 8, tpm: 7000 } })));
  assert.ok(times[1] - times[0] >= 60000 && times[2] - times[1] >= 60000);
  await q.observe('g', new Response('{"error":{"message":"tokens per minute"}}', { status: 429, headers: { 'retry-after': '90' } }));
  const before = now;
  await q.run('g', async () => {}, { policy: { rpm: 8, tpm: 7000 }, tokens: 1 });
  assert.ok(now - before >= 90000);
  await q.observe('g', new Response('{"error":{"message":"Requests per day exhausted"}}', { status: 429 }));
  const q2 = new RequestQueue({ state, now: () => now, sleep: async () => assert.fail('must not sleep'), locks: null });
  await assert.rejects(q2.run('g', () => assert.fail('must not send')), (e) => e.quotaKind === 'daily');
  q2.reset('g');
  await q2.run('g', async () => {});
});

test('字幕批次失败不丢句；恢复、去重与取消行为', async () => {
  const sent = []; let fail = true;
  const q = new LiveQueue({ text: () => 'A sentence', batchMs: 100000, maxLines: 5, process: async (ids) => { if (fail) throw new Error('429'); sent.push(...ids); } });
  for (let i = 0; i < 12; i++) { q.add(i); q.add(i); }
  await q.flush(); assert.equal(q.pending.size, 12); assert.equal(q.paused, true);
  fail = false; q.resume();
  while (q.pending.size) await q.flush();
  assert.deepEqual(sent, Array.from({ length: 12 }, (_, i) => i));
  q.close(); q.add(13); assert.equal(q.pending.size, 0);
});
