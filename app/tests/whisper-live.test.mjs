// 上课时的 Whisper 校对通道（不含浏览器音频接口）：喂入合成音频，对着模拟 Groq 接口，检查字幕被正确改写。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../');
const { WhisperLive } = await import(ROOT + 'public/js/lib/whisper-live.js');
const { startMock } = await import(ROOT + 'tools/mock-api.mjs');

const tone = (sec, hz) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / 16000) * (0.55 + 0.45 * Math.sin((2 * Math.PI * 4 * i) / 16000)); return a; };
let seed = 3; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
const quiet = (sec) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = 0.004 * rnd(); return a; };
const cat = (...xs) => { const out = new Float32Array(xs.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of xs) { out.set(x, o); o += x.length; } return out; };
const feed = (w, x) => { for (let i = 0; i < x.length; i += 4096) w.feedPcm(x.subarray(i, Math.min(x.length, i + 4096)), 16000); };

// 时间线（秒）：静音 1 | 段0 4 秒 | 静音 1 | 段1 3 秒 | 静音 1.2 | 段2 5 秒 | 静音 1 | 段3 3 秒 | 静音 2
const AUDIO = cat(quiet(1), tone(4, 200), quiet(1), tone(3, 250), quiet(1.2), tone(5, 300), quiet(1), tone(3, 350), quiet(2));
const SCRIPT = ['So the margin, is large.', 'We use a kernel trick.', 'Support vectors define the hyperplane.', 'Okay, that is all.'];
// Web Speech 的“字幕”：时间有 ±0.5 秒的误差，文字听错了
const WS = [[1.4, 5.3, 'so the margin it large'], [6.2, 9.1, 'we use a colonel trick'], [10.4, 15.3, 'support vector define the high plane'], [16.2, 19.1, 'okay that is all']];

async function setup(opts = {}) {
  const srv = await startMock(0);
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const ctl = (b) => fetch(origin + '/__whisper', { method: 'POST', body: JSON.stringify(b) });
  await ctl({ reset: true, script: SCRIPT });
  const lines = WS.map(([start, end, text]) => ({ start, end, text }));
  const refined = [];
  const w = new WhisperLive({ key: 'gsk_mock', base: origin + '/groq/openai/v1', elapsed: () => 0, getLines: () => lines, refine: (i, text) => { refined.push([i, text]); lines[i] = { ...lines[i], text }; }, ...opts });
  w.backoff = 0.01;
  w.chunker.reset(0);
  return { srv, origin, ctl, lines, refined, w, log: async () => (await fetch(origin + '/__whisper/log')).json() };
}

test('Whisper 通道：每句字幕被改写成 Whisper 的文字（序号和时间不变）；先到的句子先改，最后一句在下课时改', async () => {
  const { srv, w, refined, lines, log } = await setup();
  try {
    feed(w, AUDIO);
    // 还没下课：前面几句（后面有下一句的）已经能改写
    for (let i = 0; i < 100 && refined.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(refined.length >= 2, '课中已改写 ' + refined.length);
    assert.deepEqual(refined.slice(0, 2), [[0, 'So the margin, is large.'], [1, 'We use a kernel trick.']]);
    const st = await w.finish(5000);
    assert.deepEqual(refined.map(([i]) => i), [0, 1, 2, 3], '每句只改一次，按顺序');
    assert.deepEqual(lines.map((l) => l.text), SCRIPT);
    assert.deepEqual(lines.map((l) => [l.start, l.end]), WS.map(([a, b]) => [a, b]), '时间不变');
    assert.deepEqual([st.refined, st.failed, st.err, st.dead], [4, 0, '', false]);
    // 提示词：术语（没有）+ 前文接力；语言/模型正确
    const reqs = await log();
    assert.ok(reqs.length >= 2 && reqs.every((r) => r.language === 'en' && r.model === 'whisper-large-v3-turbo'));
    assert.ok(reqs.some((r) => /So the margin/.test(r.prompt || '')), '后面的请求带上了前面已转写的文字作为上文');
  } finally { srv.close(); }
});

test('Whisper 通道：术语表进入提示词；暂停期间的声音不处理，恢复后时间重新对齐', async () => {
  const { srv, w, log } = await setup({ terms: ['support vector machine', 'hyperplane'] });
  try {
    feed(w, cat(quiet(0.5), tone(4, 200), quiet(1)));
    w.pause();
    feed(w, cat(tone(4, 250), quiet(1)));                       // 暂停期间：应被丢弃
    w.resume();                                                   // 会话时间是 elapsed()（测试里恒为 0）
    feed(w, cat(tone(3, 300), quiet(1)));
    await w.finish(5000);
    const reqs = await log();
    assert.equal(reqs.length, 2, '暂停期间的 4 秒没有被发送：' + reqs.length);
    assert.ok(reqs.every((r) => /^Okay, so today we continue with the lecture\..* Lecture vocabulary: support vector machine, hyperplane\./.test(r.prompt)));
    assert.deepEqual(reqs.map((r) => r.matched), [[0], [2]]);
  } finally { srv.close(); }
});

test('Whisper 通道：密钥无效 → 通道停止并报告原因，字幕保持 Web Speech 的原样，不抛错', async () => {
  const { srv, w, refined, lines } = await setup({ key: 'bad-key' });
  try {
    feed(w, AUDIO);
    const st = await w.finish(5000);
    assert.equal(st.dead, true); assert.match(st.err, /拒绝了密钥|Invalid/);
    assert.equal(refined.length, 0);
    assert.deepEqual(lines.map((l) => l.text), WS.map((x) => x[2]));
    feed(w, tone(4, 200));                                          // 通道停止后继续喂声音：忽略，不报错
  } finally { srv.close(); }
});

test('Whisper 通道：限流（429）和服务端错误会退避重试，最终成功；不会丢字幕', async () => {
  const { srv, w, ctl, refined } = await setup();
  try {
    await ctl({ fail: { status: 429, times: 2 } });
    feed(w, AUDIO);
    const st = await w.finish(10000);
    assert.equal(refined.length, 4); assert.equal(st.failed, 0); assert.equal(st.dead, false);
  } finally { srv.close(); }
  const t2 = await setup();
  try {
    await t2.ctl({ fail: { status: 503, times: 3 } });
    feed(t2.w, AUDIO);
    const st = await t2.w.finish(10000);
    assert.equal(t2.refined.length, 4); assert.equal(st.dead, false);
  } finally { t2.srv.close(); }
});

test('Whisper 通道：某一段始终失败（连续重试后放弃）→ 只有那一段的字幕保持原样，其它句子照常改写', async () => {
  const { srv, w, ctl, refined, lines } = await setup({ concurrency: 1 });
  try {
    await ctl({ fail: { status: 503, times: 3 } });             // 第一段连试 3 次都失败（1 次 + 2 次重试）→ 放弃
    feed(w, AUDIO);
    const st = await w.finish(10000);
    assert.equal(st.failed, 1);
    assert.equal(lines[0].text, WS[0][2], '第一句保持 Web Speech 原文');
    assert.deepEqual(lines.slice(1).map((l) => l.text), SCRIPT.slice(1));
    assert.equal(st.dead, false);
  } finally { srv.close(); }
});

test('Whisper 通道：结果乱序返回（后发的先到）也按先后顺序提交', async () => {
  const w = new WhisperLive({ key: 'gsk_x', elapsed: () => 0, getLines: () => [], refine: () => {} });
  const mk = (seq, t0, t1, text, s) => ({ job: { seq, seg: { t0, t1, samples: new Float32Array(0), voiced: 3 } }, words: text.split(' ').map((x, i) => ({ w: x, s: s + i * 0.3, e: s + i * 0.3 + 0.25 })) });
  const a = mk(0, 1, 5, 'So the margin it large', 1.4), b = mk(1, 5.5, 9.5, 'We use a kernel trick', 6.2);
  w.seq = 2;
  w._commit(b.job, b.words);                                    // 后发的先到：暂不提交
  assert.equal(w.store.length, 0); assert.equal(w.coveredUntil, 0);
  w._commit(a.job, a.words);
  assert.equal(w.store.length, 10); assert.equal(w.nextCommit, 2); assert.equal(w.coveredUntil, 9.5);
  assert.deepEqual(w.store.map((x) => x.w), 'So the margin it large We use a kernel trick'.split(' '), '先 a 后 b');
  assert.ok(/kernel trick$/.test(w.prevText), '前文接力用于下一次请求的提示词');
});
