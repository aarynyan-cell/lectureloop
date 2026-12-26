// 课后用 Whisper 重新转写：改写句子（纯函数）+ 转写整节课（直传 / 分段）+ 还原。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../');
const R = await import(ROOT + 'public/js/lib/retranscribe.js');
const P = await import(ROOT + 'public/js/lib/pcm.js');
const { startMock } = await import(ROOT + 'tools/mock-api.mjs');

const mkWords = (spec) => { const out = []; let t = spec.start ?? 0; for (const part of spec.parts) { if (typeof part === 'number') { t += part; continue; } for (const w of part.split(' ')) { out.push({ w, s: t, e: t + 0.3 }); t += 0.35; } } return out; };

const CUES = () => [
  { i: 0, start: 0, end: 2, text: 'so the margin it large', tr: { zh: '旧译文0' } },
  { i: 1, start: 3, end: 5, text: 'we use a colonel trick', tr: { zh: '旧译文1' } },
  { i: 2, start: 6, end: 8, text: 'my own edit here', edited: true, raw: 'maybe edit here' },
  { i: 3, start: 9, end: 11, text: 'okay that is all', tr: { zh: '好的，就这些' } },
  { i: 4, start: 40, end: 42, text: 'noise' },
];
const WORDS = mkWords({ parts: ['So the margin, is large.', 1, 'We use a kernel trick.', 1, 'something else entirely different', 1, 'Okay, that is all.'] });

test('改写：文字被换成 Whisper 的；原文留在 asr；译文只在文字实质变化时清掉；手动编辑过的句子保持；没有对到词的句子保持', () => {
  const before = JSON.stringify(CUES());
  const cues = CUES();
  const r = R.applyWhisperWords(cues, WORDS);
  assert.equal(JSON.stringify(cues), before, '不修改传入的数组');
  const t = r.cues;
  assert.equal(t[0].text, 'So the margin, is large.'); assert.equal(t[0].asr, 'so the margin it large'); assert.equal(t[0].ws, 1); assert.equal(t[0].tr, undefined);
  assert.equal(t[1].text, 'We use a kernel trick.'); assert.equal(t[1].tr, undefined);
  assert.deepEqual(t[2], cues[2], '手动编辑过的句子不动');
  assert.equal(t[3].text, 'Okay, that is all.'); assert.deepEqual(t[3].tr, { zh: '好的，就这些' }, '只差标点：译文保留'); assert.equal(t[3].asr, 'okay that is all');
  assert.deepEqual(t[4], cues[4], '没有对到词：保持原样');
  assert.deepEqual([r.refined, r.changed, r.kept], [3, 2, 1]);
  // 时间/序号不变
  assert.deepEqual(t.map((c) => [c.i, c.start, c.end]), cues.map((c) => [c.i, c.start, c.end]));
});

test('改写：术语表里的“常被听成”规则也会应用在 Whisper 的文字上（原文在 raw，fx 记录）；原来的 raw/fx 被覆盖为新文字的', () => {
  const cues = [{ i: 0, start: 0, end: 3, text: 'the super vector machine works', raw: 'the soup are vector machine works', fx: [{ wrong: 'soup are', right: 'super' }] }];
  const words = mkWords({ parts: ['The support vector machine works.'] });
  const r = R.applyWhisperWords(cues, words, { rules: [{ wrong: 'support vector', right: 'SVM', reason: 'x' }] });
  assert.equal(r.cues[0].text, 'The SVM machine works.'); assert.equal(r.cues[0].raw, 'The support vector machine works.'); assert.deepEqual(r.cues[0].fx, [{ wrong: 'support vector', right: 'SVM' }]);
  assert.equal(r.cues[0].asr, 'the soup are vector machine works', '原始识别文字（修正前）');
  const none = R.applyWhisperWords(cues, words);
  assert.equal(none.cues[0].raw, undefined); assert.equal(none.cues[0].fx, undefined);
});

test('还原：恢复浏览器识别的文字，去掉 Whisper 标记；手动编辑过的不动；只差标点的句子保留译文', () => {
  const w = R.applyWhisperWords(CUES(), WORDS).cues;
  const r = R.revertWhisperCues(w);
  assert.deepEqual([r.reverted], [3]);
  assert.equal(r.cues[0].text, 'so the margin it large'); assert.equal(r.cues[0].ws, undefined); assert.equal(r.cues[0].asr, undefined); assert.equal(r.cues[0].tr, undefined);
  assert.equal(r.cues[3].text, 'okay that is all'); assert.deepEqual(r.cues[3].tr, { zh: '好的，就这些' });
  assert.deepEqual(r.cues[2], CUES()[2]);
  // 再改写一次再还原，结果和最初一样（除去被清掉的译文）
  const again = R.revertWhisperCues(R.applyWhisperWords(r.cues, WORDS).cues).cues;
  assert.deepEqual(again.map((c) => c.text), CUES().map((c) => c.text));
});

// ---- 与模拟接口联调 ----
const tone = (sec, hz) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = 0.3 * Math.sin((2 * Math.PI * hz * i) / 16000) * (0.55 + 0.45 * Math.sin((2 * Math.PI * 4 * i) / 16000)); return a; };
let seed = 11; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
const quiet = (sec) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = 0.004 * rnd(); return a; };
const cat = (...xs) => { const out = new Float32Array(xs.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of xs) { out.set(x, o); o += x.length; } return out; };
const PCM = cat(quiet(1), tone(4, 200), quiet(1), tone(3, 250), quiet(1.2), tone(5, 300), quiet(1), tone(3, 350), quiet(2));
const SCRIPT = ['So the margin, is large.', 'We use a kernel trick.', 'Support vectors define the hyperplane.', 'Okay, that is all.'];

async function mock() {
  const srv = await startMock(0);
  const origin = `http://127.0.0.1:${srv.address().port}`;
  const ctl = (b) => fetch(origin + '/__whisper', { method: 'POST', body: JSON.stringify(b) });
  await ctl({ reset: true, script: SCRIPT });
  return { srv, base: origin + '/groq/openai/v1', ctl, log: async () => (await fetch(origin + '/__whisper/log')).json() };
}

test('整节课转写（直传）：整个文件一次上传；词时间戳就是录音时间；进度回调', async () => {
  const { srv, base, log } = await mock();
  try {
    const prog = [];
    const r = await R.transcribeLesson({ blob: P.encodeWav(PCM), duration: 21.2, key: 'gsk_mock', base, terms: ['hyperplane'], onProgress: (p) => prog.push(p) });
    assert.deepEqual([r.mode, r.requests], ['direct', 1]);
    assert.equal(r.words.map((w) => w.w).join(' '), SCRIPT.join(' '));
    assert.ok(Math.abs(r.words[0].s - 1) < 0.1 && r.words.at(-1).e < 20, 'ts ' + r.words[0].s + ' ' + r.words.at(-1).e);
    assert.deepEqual(prog.map((p) => [p.phase, p.done, p.total]), [['upload', 0, 1], ['upload', 1, 1]]);
    const reqs = await log();
    assert.equal(reqs.length, 1); assert.match(reqs[0].prompt, /hyperplane/);
    // 对齐到句子：Web Speech 句子有 ±0.5 秒误差
    const cues = [{ i: 0, start: 1.4, end: 5.3, text: 'so the margin it large' }, { i: 1, start: 6.2, end: 9.1, text: 'we use a colonel trick' }, { i: 2, start: 10.4, end: 15.3, text: 'support vector define the high plane' }, { i: 3, start: 16.2, end: 21.2, text: 'okay that is all' }];
    assert.deepEqual(R.applyWhisperWords(cues, r.words).cues.map((c) => c.text), SCRIPT);
  } finally { srv.close(); }
});

test('整节课转写（分段）：文件超过单次上限时解码 → 按静音切段 → 并发上传；时间偏移正确；重试限流；进度', async () => {
  const { srv, base, ctl, log } = await mock();
  try {
    await ctl({ fail: { status: 429, times: 1 } });
    const prog = [];
    const r = await R.transcribeLesson({ blob: P.encodeWav(PCM), duration: 21.2, key: 'gsk_mock', base, maxDirect: 1000, decode: async () => PCM, onProgress: (p) => prog.push(p), backoff: 0.01 });
    assert.equal(r.mode, 'chunked'); assert.equal(r.requests, 4);
    assert.equal(r.words.map((w) => w.w).join(' '), SCRIPT.join(' '));
    assert.ok(r.words.every((w, i) => i === 0 || w.s >= r.words[i - 1].s), '按时间排序');
    assert.ok(Math.abs(r.words[5].s - 6) < 0.3, '第二段的词落在第二段的位置：' + r.words[5].s);
    assert.deepEqual(prog[0], { phase: 'decode', done: 0, total: 1 });
    assert.equal(prog.at(-1).done, 4);
    assert.ok((await log()).length >= 5, '有一次被限流重试');
  } finally { srv.close(); }
});

test('整节课转写：密钥无效立即失败（不重试）；录音太长且需要解码时给出明确提示；取消', async () => {
  const { srv, base, log } = await mock();
  try {
    const e = await R.transcribeLesson({ blob: P.encodeWav(PCM), key: 'bad', base }).catch((x) => x);
    assert.equal(e.code, 'auth'); assert.equal((await log()).length, 1);
    const long = await R.transcribeLesson({ blob: { size: 50 * 1024 * 1024, type: 'audio/webm' }, duration: 80 * 60, key: 'gsk_mock', base }).catch((x) => x);
    assert.match(long.message, /70 分钟/);
    const ac = new AbortController(); ac.abort();
    const ab = await R.transcribeLesson({ blob: P.encodeWav(PCM), key: 'gsk_mock', base, signal: ac.signal, maxDirect: 1000, decode: async () => PCM }).catch((x) => x);
    assert.equal(ab.code, 'abort');
  } finally { srv.close(); }
});
