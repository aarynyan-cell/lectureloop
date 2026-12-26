// Whisper 通道的纯逻辑：WAV 编码、重采样、静音切段、接口客户端（模拟 fetch）、提示词、过滤幻觉、词→字幕句对齐。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/js/lib/');
const P = await import(ROOT + 'pcm.js');
const W = await import(ROOT + 'whisper.js');

// ---- 合成音频：说话 = 200 Hz 正弦，静音 = 很小的噪声 ----
const tone = (sec, amp = 0.3, hz = 200) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = amp * Math.sin((2 * Math.PI * hz * i) / 16000) * (0.55 + 0.45 * Math.sin((2 * Math.PI * 4 * i) / 16000)); return a; };
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
const quiet = (sec, amp = 0.004) => { const n = Math.round(sec * 16000); const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = amp * rnd(); return a; };
const cat = (...xs) => { const out = new Float32Array(xs.reduce((a, x) => a + x.length, 0)); let o = 0; for (const x of xs) { out.set(x, o); o += x.length; } return out; };
const feedAll = (ch, x, block = 4096) => { for (let i = 0; i < x.length; i += block) ch.feed(x.subarray(i, Math.min(x.length, i + block))); };

test('WAV：编码后头部正确，解码回来和原信号接近；长度 = 采样数×2 + 44', async () => {
  const x = tone(0.5);
  const b = P.encodeWav(x);
  assert.equal(b.size, 44 + x.length * 2);
  assert.equal(b.type, 'audio/wav');
  const head = new TextDecoder().decode(new Uint8Array(await b.slice(0, 12).arrayBuffer()));
  assert.equal(head.slice(0, 4), 'RIFF'); assert.equal(head.slice(8, 12), 'WAVE');
  const d = await P.decodeWav(b);
  assert.equal(d.sampleRate, 16000); assert.equal(d.samples.length, x.length);
  let err = 0; for (let i = 0; i < x.length; i++) err = Math.max(err, Math.abs(x[i] - d.samples[i]));
  assert.ok(err < 1e-3, '量化误差 ' + err);
  // 超出范围的值被截断而不是回绕
  const c = await P.decodeWav(P.encodeWav(new Float32Array([2, -2, 0])));
  assert.ok(c.samples[0] > 0.99 && c.samples[1] < -0.99);
});

test('降采样：48k→16k 长度和能量保持；已经是 16k 原样返回；不支持升采样', () => {
  const src = new Float32Array(48000); for (let i = 0; i < src.length; i++) src[i] = 0.5 * Math.sin((2 * Math.PI * 300 * i) / 48000);
  const out = P.downsample(src, 48000);
  assert.equal(out.length, 16000);
  const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
  assert.ok(Math.abs(rms(out) - rms(src)) < 0.03, `${rms(out)} vs ${rms(src)}`);
  assert.equal(P.downsample(src, 16000), src);
  assert.equal(P.downsample(new Float32Array(44100), 44100).length, 16000);
  assert.throws(() => P.downsample(src, 8000));
});

test('切段：在停顿处切开，时间准确；纯静音不发出；喂入块大小不影响结果', () => {
  // 说 5 s，停 0.8 s，说 6 s，停 1.5 s（纯静音），说 4 s，结束
  const x = cat(tone(5), quiet(0.8), tone(6), quiet(1.5), tone(4));
  const run = (block) => { const segs = []; const ch = new P.Chunker({ onSegment: (s) => segs.push(s) }); ch.reset(10); feedAll(ch, x, block); ch.flush(); return segs; };
  const a = run(4096), b = run(1000), c = run(16000);
  for (const segs of [a, b, c]) {
    assert.equal(segs.length, 3, JSON.stringify(segs.map((s) => [s.t0, s.t1])));
    assert.ok(Math.abs(segs[0].t0 - 10) < 1e-6);
    assert.ok(Math.abs(segs[0].t1 - (10 + 5.4)) < 0.35, '第一段结束在停顿中间：' + segs[0].t1);
    assert.ok(Math.abs(segs[1].t0 - segs[0].t1) < 1e-6, '相邻两段首尾相接');
    assert.ok(segs[1].t1 > 10 + 11.5 && segs[1].t1 < 10 + 12.9);
    assert.ok(segs[2].t1 <= 10 + 17.3 + 0.01 && segs[2].t1 > 10 + 16.9);
    for (const s of segs) assert.equal(Math.round((s.t1 - s.t0) * 16000), s.samples.length);
  }
});

test('切段：一直不停地讲也会在 24 秒内切开（落在相对安静的位置），每段不超过上限', () => {
  const parts = []; for (let i = 0; i < 6; i++) parts.push(tone(9.5), quiet(0.12)); // 只有 0.12 s 的小缝，不够 0.5 s
  const x = cat(...parts); // ≈ 58 s
  const segs = []; const ch = new P.Chunker({ onSegment: (s) => segs.push(s) });
  feedAll(ch, x); ch.flush();
  assert.ok(segs.length >= 3, '段数 ' + segs.length);
  for (const s of segs) assert.ok(s.t1 - s.t0 <= 24.1, '过长：' + (s.t1 - s.t0));
  const total = segs.reduce((a, s) => a + (s.t1 - s.t0), 0);
  assert.ok(Math.abs(total - x.length / 16000) < 0.2, '没有丢音频：' + total);
});

test('切段：暂停后 reset(t) 重新对齐时间；太短的碎片（<1 s）不发；噪声底自适应（背景噪声较大的教室也能切）', () => {
  const segs = []; const ch = new P.Chunker({ onSegment: (s) => segs.push(s) });
  ch.reset(0); feedAll(ch, cat(tone(4), quiet(1))); ch.reset(100); feedAll(ch, cat(tone(4), quiet(1))); ch.flush();
  assert.equal(segs.length, 2);
  assert.ok(segs[0].t0 === 0 && segs[1].t0 === 100, JSON.stringify(segs.map((s) => s.t0)));
  const tiny = []; const c2 = new P.Chunker({ onSegment: (s) => tiny.push(s) }); feedAll(c2, tone(0.5)); c2.flush();
  assert.equal(tiny.length, 0);
  // 背景噪声 0.02 的教室：说话 0.3 的正弦，间隙里只有噪声
  const noisy = []; const c3 = new P.Chunker({ onSegment: (s) => noisy.push(s) });
  feedAll(c3, cat(quiet(2, 0.04), tone(5), quiet(1, 0.04), tone(5), quiet(1, 0.04))); c3.flush();
  assert.equal(noisy.length, 2, JSON.stringify(noisy.map((s) => [+s.t0.toFixed(1), +s.t1.toFixed(1)])));
});

// ---------- 接口客户端 ----------
const okBody = { text: 'Hello, world.', duration: 3, words: [{ word: 'Hello', start: 0.1, end: 0.4 }, { word: 'world', start: 0.5, end: 0.9 }], segments: [{ start: 0, end: 1, text: ' Hello, world.', avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.1 }] };
const fakeFetch = (status, body, headers = {}) => async (url, init) => { fakeFetch.last = { url, init }; return { ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body }; };

test('转写客户端：请求字段（模型、语言、提示词、词/段时间戳、鉴权头）；返回的时间加上偏移；标点从 segment 对回词上', async () => {
  const blob = new Blob([new Uint8Array(100)], { type: 'audio/wav' });
  const r = await W.transcribeAudio({ key: 'gsk_test', blob, language: 'en', prompt: 'Lecture vocabulary: SVM.', offset: 100, fetchImpl: fakeFetch(200, okBody) });
  const { url, init } = fakeFetch.last;
  assert.equal(url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer gsk_test');
  const fd = init.body;
  assert.equal(fd.get('model'), 'whisper-large-v3-turbo'); assert.equal(fd.get('language'), 'en');
  assert.equal(fd.get('prompt'), 'Lecture vocabulary: SVM.'); assert.equal(fd.get('response_format'), 'verbose_json'); assert.equal(fd.get('temperature'), '0');
  assert.deepEqual(fd.getAll('timestamp_granularities[]'), ['word', 'segment']);
  assert.equal(fd.get('file').name, 'audio.wav');
  assert.deepEqual(r.words.map((w) => [w.w, +w.s.toFixed(2), +w.e.toFixed(2)]), [['Hello,', 100.1, 100.4], ['world.', 100.5, 100.9]]);
  assert.equal(r.segments[0].s, 100);
});

test('automatic transcription omits the language constraint and normalizes detected English/French', async () => {
  const r = await W.transcribeAudio({ key: 'test', blob: new Blob(['audio'], { type: 'audio/wav' }), language: '', fetchImpl: fakeFetch(200, { ...okBody, language: 'french' }) });
  assert.equal(fakeFetch.last.init.body.has('language'), false);
  assert.equal(r.language, 'fr');
  assert.equal(W.parseTranscription({ language: 'English' }).language, 'en');
  assert.equal(W.parseTranscription({ language: 'en' }).language, 'en');
  assert.equal(W.parseTranscription({}).language, '');
  assert.equal(W.parseTranscription({ language: 'Spanish' }).language, '');
});

test('转写客户端：没有 words 时用 segments 按字数摊开时间；词数和 segment 对不上时保留原词，不乱改', () => {
  const r = W.parseTranscription({ segments: [{ start: 2, end: 6, text: 'one two three four' }] });
  assert.deepEqual(r.words.map((w) => w.w), ['one', 'two', 'three', 'four']);
  assert.ok(r.words[0].s === 2 && Math.abs(r.words.at(-1).e - 6) < 1e-9);
  assert.ok(r.words.every((w, i) => i === 0 || w.s >= r.words[i - 1].e - 1e-9));
  const r2 = W.parseTranscription({ words: [{ word: 'a', start: 0, end: 1 }, { word: 'b', start: 1, end: 2 }], segments: [{ start: 0, end: 2, text: 'a b c' }] });
  assert.deepEqual(r2.words.map((w) => w.w), ['a', 'b']);
});

test('转写客户端：错误分类（密钥/太大/限流带等待时间/请求有误/服务端/断网/超时/取消），fatal 只包括不用重试的', async () => {
  const blob = new Blob([new Uint8Array(10)], { type: 'audio/wav' });
  const run = (f, extra = {}) => W.transcribeAudio({ key: 'k', blob, fetchImpl: f, ...extra }).then(() => null, (e) => e);
  let e = await run(fakeFetch(401, { error: { message: 'Invalid API Key' } }));
  assert.deepEqual([e.code, e.fatal], ['auth', true]); assert.match(e.message, /Invalid API Key/);
  e = await run(fakeFetch(413, {})); assert.deepEqual([e.code, e.fatal], ['size', true]);
  e = await run(fakeFetch(429, { error: { message: 'rate' } }, { 'retry-after': '7' })); assert.deepEqual([e.code, e.fatal, e.retryAfter], ['rate', false, 7]);
  e = await run(fakeFetch(400, { error: { message: 'bad file' } })); assert.deepEqual([e.code, e.fatal], ['bad', true]); assert.match(e.message, /bad file/);
  e = await run(fakeFetch(503, {})); assert.deepEqual([e.code, e.fatal], ['server', false]);
  e = await run(async () => { throw new TypeError('Failed to fetch'); }); assert.deepEqual([e.code, e.fatal], ['network', false]);
  e = await run(async (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x')))), { timeoutMs: 30 }); assert.equal(e.code, 'timeout');
  const ac = new AbortController();
  const p = run(async (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('x')))), { signal: ac.signal });
  ac.abort(); assert.equal((await p).code, 'abort');
  e = await W.transcribeAudio({ key: '', blob, fetchImpl: fakeFetch(200, okBody) }).catch((x) => x); assert.equal(e.code, 'auth');
  e = await W.transcribeAudio({ key: 'k', blob: { size: 30 * 1024 * 1024, type: 'audio/wav' }, fetchImpl: fakeFetch(200, okBody) }).catch((x) => x); assert.equal(e.code, 'size');
});

test('过滤幻觉：静音里编出的 “Thank you.”、低置信度且无语音的段、循环重复的段会被丢掉；正常的口音英语保留', () => {
  const mk = (segs) => W.parseTranscription({ segments: segs.map(([s, e, text, nsp, lp, cr]) => ({ start: s, end: e, text, no_speech_prob: nsp, avg_logprob: lp, compression_ratio: cr })) });
  let r = mk([[0, 3, 'the margin depends on the support vectors', 0.02, -0.4, 1.3], [3, 4, 'Thank you.', 0.5, -0.9, 0.8]]);
  let f = W.filterHallucinations(r); assert.equal(f.words.map((w) => w.w).join(' '), 'the margin depends on the support vectors'); assert.equal(f.dropped, 2);
  r = mk([[0, 5, 'so so so so so so so so so so so so', 0.1, -0.3, 3.1]]); assert.equal(W.filterHallucinations(r).words.length, 0);
  r = mk([[0, 5, 'blah blah', 0.8, -1.4, 1.2]]); assert.equal(W.filterHallucinations(r).words.length, 0);
  r = mk([[0, 5, 'we use a kernel function here', 0.1, -1.1, 1.4]]); assert.equal(W.filterHallucinations(r).words.length, 6, '法语口音的真实讲话（置信度偏低但有语音）不能被误删');
  r = mk([[0, 2, 'Thank you.', 0.05, -0.3, 1]]); assert.equal(W.filterHallucinations(r, { voicedSec: 5 }).words.length, 2, '真的有人说 thank you 时保留');
  assert.equal(W.filterHallucinations(r, { voicedSec: 1 }).words.length, 0, '只有一秒的声音时判定为幻觉');
});

test('提示词：始终有一句风格句（真实接口上它决定输出有没有大小写和标点）；术语在前、前文在后；总长不超限；术语去重；按语言选风格句', () => {
  const STYLE = 'Okay, so today we continue with the lecture. Let me explain this carefully, step by step.';
  assert.equal(W.buildPrompt({}), STYLE);
  const p = W.buildPrompt({ terms: ['SVM', 'svm', 'kernel trick', 'hyperplane'], prev: 'The margin is the distance to the hyperplane.' });
  assert.equal(p, STYLE + ' Lecture vocabulary: SVM, kernel trick, hyperplane. The margin is the distance to the hyperplane.');
  const long = W.buildPrompt({ terms: Array.from({ length: 200 }, (_, i) => `term${i}`), prev: 'x '.repeat(500), max: 600 });
  assert.ok(long.length <= 600, '长度 ' + long.length);
  assert.ok(long.startsWith(STYLE + ' Lecture vocabulary: term0, term1'));
  const tail = W.buildPrompt({ prev: 'a '.repeat(500), max: 200 });
  assert.ok(tail.length <= 200 && tail.length > 150 && tail.startsWith(STYLE));
  assert.match(W.buildPrompt({ lang: 'fr' }), /^Alors, aujourd'hui/); assert.match(W.buildPrompt({ lang: 'zh' }), /^好的/); assert.match(W.buildPrompt({ lang: 'de' }), /^Okay/);
});

// ---------- 对齐 ----------
const mkWords = (spec) => { const out = []; let t = spec.start ?? 0; for (const part of spec.parts) { if (typeof part === 'number') { t += part; continue; } for (const w of part.split(' ')) { out.push({ w, s: t, e: t + 0.3 }); t += 0.35; } } return out; };
const L = (start, end, text) => ({ start, end, text });
const texts = (res) => res.map((r) => W.joinWords(r.ws));

test('对齐：句子时间准确时，每句分到自己的词；分界落在停顿处', () => {
  const words = mkWords({ parts: ['the margin is the distance', 0.8, 'between the hyperplane and the closest points', 0.9, 'we call those support vectors'] });
  const lines = [L(0, 1.8, 'the margin is the distance'), L(2.6, 5, 'between the hyper plane and the closest points'), L(6.2, 8, 'we call those support vectors')];
  const res = W.alignWords(words, lines);
  assert.deepEqual(texts(res), ['the margin is the distance', 'between the hyperplane and the closest points', 'we call those support vectors']);
  assert.equal(res.at(-1).next, words.length);
});

test('对齐：句子的起止时间偏差 ±1 秒也能靠停顿 + 词数找到正确分界', () => {
  const words = mkWords({ parts: ['we maximize the margin', 0.7, 'subject to the constraints', 0.6, 'on every training example'] });
  const shift = (d) => [L(0 + d, 1.5 + d, 'we maximize the margin'), L(2.2 + d, 3.9 + d, 'subject to the constraints'), L(4.5 + d, 6 + d, 'on every training example')];
  for (const d of [-1, -0.6, 0.6, 1]) assert.deepEqual(texts(W.alignWords(words, shift(d))), ['we maximize the margin', 'subject to the constraints', 'on every training example'], 'd=' + d);
});

test('对齐：Web Speech 听错的词数不同（把 support vectors 听成 4 个词），仍按停顿分界；改写的文字是 Whisper 的', () => {
  const words = mkWords({ parts: ['support vector machines', 0.9, 'find the maximum margin'] });
  const lines = [L(0, 1.2, 'sup port vec tors machines'), L(2.1, 3.5, 'find the maximum margin')];
  assert.deepEqual(texts(W.alignWords(words, lines)), ['support vector machines', 'find the maximum margin']);
});

test('对齐：这一批后面还有一句时，只取到它的开始前；多出来的词留给后面（next）', () => {
  const words = mkWords({ parts: ['first sentence here', 0.8, 'second sentence there', 0.8, 'third one'] });
  const lines = [L(0, 1.2, 'first sentence here'), L(2.0, 3.4, 'second sentence there')];
  const res = W.alignWords(words, lines, { nextStart: 4.6 });
  assert.deepEqual(texts(res), ['first sentence here', 'second sentence there']);
  assert.equal(res.at(-1).next, 6);                       // 剩下 "third one" 两个词
});

test('对齐：这几句之前、之后与任何字幕都不沾边的词（没被 Web Speech 识别出来的话）不会塞进别的句子', () => {
  const words = [...mkWords({ start: 0, parts: ['stray words before'] }), ...mkWords({ start: 20, parts: ['the real line is here'] })];
  const res = W.alignWords(words, [L(20, 21.8, 'the real line is here')]);
  assert.deepEqual(texts(res), ['the real line is here']);
});

test('对齐：某一句在 Whisper 里一个词也没有（空），返回空数组（调用方保持原文）；其余句子不受影响', () => {
  const words = mkWords({ parts: ['alpha beta gamma', 30, 'delta epsilon zeta'] });
  const lines = [L(0, 1.2, 'alpha beta gamma'), L(10, 11, 'noise'), L(30.5, 31.7, 'delta epsilon zeta')];
  const res = W.alignWords(words, lines);
  assert.deepEqual(texts(res), ['alpha beta gamma', '', 'delta epsilon zeta']);
});

test('joinWords / sameWords：标点前不留空格；只差标点和大小写算同一句（不需要重新翻译）', () => {
  assert.equal(W.joinWords([{ w: 'Hello' }, { w: ',' }, { w: 'world' }, { w: '.' }]), 'Hello, world.');
  assert.ok(W.sameWords('so the margin, is large.', 'So the margin is large'));
  assert.ok(!W.sameWords('support vectors', 'support vector machines'));
});

// ---------- 与模拟接口联调（真实的 fetch + multipart） ----------
test('模拟 Groq 接口：按频率认出说话段，返回词时间戳（不带标点）+ segment（带标点）→ 客户端合并后字幕有标点；失败注入和鉴权可用', async () => {
  const { startMock } = await import(path.join(ROOT, '../../../tools/mock-api.mjs'));
  const srv = await startMock(0);
  const base = `http://127.0.0.1:${srv.address().port}/groq/openai/v1`;
  const ctl = (b) => fetch(base.replace('/groq/openai/v1', '/__whisper'), { method: 'POST', body: JSON.stringify(b) });
  try {
    await ctl({ reset: true, script: ['So the margin, is large.', 'We use a kernel.', 'Okay next.'] });
    // 3 个说话段：频率 200 / 250 / 300 Hz → script[0] / [1] / [2]
    const x = cat(quiet(0.5), tone(2, 0.3, 200), quiet(1), tone(2.5, 0.3, 250), quiet(1), tone(1.5, 0.3, 300), quiet(0.5));
    const blob = P.encodeWav(x);
    const r = await W.transcribeAudio({ key: 'gsk_mock', base, blob, prompt: 'Lecture vocabulary: SVM.', offset: 50 });
    assert.deepEqual(r.words.map((w) => w.w), 'So the margin, is large. We use a kernel. Okay next.'.split(' '));
    assert.ok(Math.abs(r.words[0].s - (50 + 0.5)) < 0.1, '第一个词的时间 ' + r.words[0].s);
    assert.ok(r.words[5].s > r.words[4].e && r.words[5].s > 50 + 3.4 && r.words[5].s < 50 + 3.8);
    const log = await (await fetch(base.replace('/groq/openai/v1', '/__whisper/log'))).json();
    assert.deepEqual([log[0].model, log[0].language, log[0].prompt, log[0].response_format, log[0].gran, log[0].file], ['whisper-large-v3-turbo', 'en', 'Lecture vocabulary: SVM.', 'verbose_json', ['word', 'segment'], 'audio.wav']);
    // 与对齐配合：三句字幕（Web Speech 听错了）→ 改写成 Whisper 的文字
    const lines = [L(50.4, 52.6, 'so the margin it large'), L(53.6, 56.2, 'we use a kernel'), L(57.2, 58.8, 'okay next')];
    const al = W.alignWords(r.words, lines);
    assert.deepEqual(texts(al), ['So the margin, is large.', 'We use a kernel.', 'Okay next.']);
    // 错误：密钥不对 / 限流（带 retry-after）/ 服务端
    assert.equal((await W.transcribeAudio({ key: 'bad', base, blob }).catch((e) => e)).code, 'auth');
    await ctl({ fail: { status: 429, times: 1 } });
    const e429 = await W.transcribeAudio({ key: 'gsk_mock', base, blob }).catch((e) => e);
    assert.deepEqual([e429.code, e429.retryAfter], ['rate', 1]);
    await ctl({ fail: { status: 503, times: 1 } });
    assert.equal((await W.transcribeAudio({ key: 'gsk_mock', base, blob }).catch((e) => e)).code, 'server');
    assert.equal((await W.transcribeAudio({ key: 'gsk_mock', base, blob })).words.length, 11, '失败注入用完后恢复正常');
  } finally { srv.close(); }
});
