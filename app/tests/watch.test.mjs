import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseSubtitles, activeCues, mediaStart, mediaEnd, safeContext, watchTask, sanitizeWatch, mergeTimedCues, mergeRanges, rangeCovered } from '../public/js/lib/watch-core.js';
import { StreamingDownsampler } from '../public/js/lib/pcm.js';
import { WatchASR, recognitionProfile } from '../public/js/lib/watch-asr.js';

const sample = 'WEBVTT\n\n00:01.5 --> 00:03.250 align:start\n<v Alice>Hello &amp; welcome.</v>\n\n2\n00:00:04,000 --> 00:00:06,000\nSecond line.\n\n3\n00:00:07,000 --> 00:00:09,000\nFUTURE_CANARY_SECRET';
test('watch parses SRT/VTT fractional timestamps, speaker tags, overlap and invalid input', () => {
  const c = parseSubtitles(sample); assert.equal(c[0].start, 1.5); assert.equal(c[0].end, 3.25); assert.equal(c[0].text, 'Hello & welcome.'); assert.equal(c.length, 3);
  assert.throws(() => parseSubtitles('nothing'), /没有读到/);
  assert.throws(() => parseSubtitles('x'.repeat(8 * 1024 * 1024 + 1)), /超过/);
  assert.equal(parseSubtitles('00:00:01.000 --> 00:00:04.000\nA\n\n00:00:02.000 --> 00:00:05.000\nB').length, 2);
});
test('offset affects imported subtitles and replay but not native captions or ASR', () => {
  const c = parseSubtitles(sample), e = { cues: c, offset: 2 };
  assert.equal(activeCues(e, 1.5).length, 0); assert.equal(activeCues(e, 3.5)[0].id, c[0].id); assert.equal(activeCues(e, 5.25).length, 0);
  assert.equal(mediaStart(c[0], e), 3.5); assert.equal(mediaEnd(c[0], e), 5.25);
  assert.equal(mediaStart({ ...c[0], source: 'native' }, e), 1.5);
  assert.equal(mediaStart({ ...c[0], source: 'asr' }, e), 1.5);
});
test('spoiler boundary uses individually seen cues, excludes skipped content and later watched scenes when replaying', () => {
  const cues = parseSubtitles(sample), e = { cues, seen: { s0: true, s1: true }, offset: 0 };
  assert.throws(() => safeContext(e, cues[2]), /请先播放/);
  const task = watchTask({ mode: 'explain', items: [{ i: 0, t: cues[1].text }], context: safeContext(e, cues[1]) });
  assert.doesNotMatch(task.user, /FUTURE_CANARY/); assert.match(task.system, /Never.*plot/);
  e.seen.s2 = true; assert.deepEqual(safeContext(e, cues[0]), []);
  delete e.seen.s1; assert.deepEqual(safeContext(e, cues[2]), ['Hello & welcome.']);
});
test('model translation must cover every requested cue and preserve requested order', () => {
  const items = [{ i: 0 }, { i: 1 }];
  assert.throws(() => sanitizeWatch({ translations: [{ i: 0, t: 'a' }] }, 'translate', items), /不完整/);
  assert.deepEqual(sanitizeWatch({ translations: [{ i: 1, t: 'b' }, { i: 0, t: 'a' }] }, 'translate', items).translations, [{ i: 0, t: 'a' }, { i: 1, t: 'b' }]);
  assert.throws(() => sanitizeWatch({}, 'explain', []));
});
test('3-hour subtitles remain stable and replay does not duplicate cues or ASR intervals', () => {
  const stamp = (s) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')},000`;
  const text = Array.from({ length: 2160 }, (_, i) => `${i+1}\n${stamp(i*5)} --> ${stamp(i*5+4)}\nOriginal line ${i}`).join('\n\n');
  const cues = parseSubtitles(text); assert.equal(cues.length, 2160); assert.equal(cues.at(-1).end, 10799);
  assert.equal(mergeTimedCues(cues, [{ ...cues[100], id: 'again' }]).length, 2160);
  const ranges = mergeRanges([[0, 20], [20.1, 40], [80, 90]]); assert.deepEqual(ranges, [[0, 40], [80, 90]]);
  assert.equal(rangeCovered(ranges, 5, 35), true); assert.equal(rangeCovered(ranges, 40, 80), false);
});
test('streaming resampling retains fractional samples, avoiding hours-long clock drift', () => {
  for (const rate of [44100, 48000]) {
    const r = new StreamingDownsampler(rate); let samples = 0;
    for (let i = 0; i < 1000; i++) samples += r.feed(new Float32Array(4096)).length;
    assert.ok(Math.abs(samples - 4096000 * 16000 / rate) < 1);
    assert.ok(r.tail.length < 5);
  }
});
const job = { id: 'j1', data: btoa('audio'), start: 30, seconds: 10, rate: 1.5 };
const waitIdle = async (q) => { for (let i = 0; i < 100 && q.running; i++) await new Promise((r) => setTimeout(r, 1)); };
test('watch recognition profiles leave auto detection open and treat French-accented English as English', () => {
  assert.equal(recognitionProfile().language, '');
  assert.match(recognitionProfile().prompt, /Detect the spoken language; do not translate/);
  assert.equal(recognitionProfile('fr').language, 'fr');
  assert.equal(recognitionProfile('en').language, 'en');
  assert.equal(recognitionProfile('en-fr').language, 'en');
  assert.match(recognitionProfile('en-fr').prompt, /English with a French accent/);
});
test('queued speech keeps its language profile while later audio uses the new selection', async () => {
  let language = 'auto', release;
  const requests = [], outputs = [], statuses = [];
  const result = (lang, text) => ({ language: lang, words: [{ w: text, s: 0, e: 1 }], segments: [] });
  const q = new WatchASR({ config: () => ({ language }), onCues: c => outputs.push(c), onStatus: s => statuses.push(s), transcribe: req => {
    requests.push(req);
    return requests.length === 1 ? new Promise(r => { release = r; }) : Promise.resolve(result('en', 'Hello.'));
  } });
  q.add(job);
  language = 'en-fr'; q.add({ ...job, id: 'accent' });
  language = 'fr';
  release(result('fr', 'Bonjour.')); await waitIdle(q);
  assert.deepEqual(requests.map(r => r.language), ['', 'en']);
  assert.match(requests[1].prompt, /French accent/);
  assert.deepEqual(outputs.map(c => c[0].language), ['fr', 'en']);
  assert.ok(statuses.some(s => s.language === 'fr'));
  assert.equal(statuses.at(-1).language, 'en');
  q.close();
});
test('silence cannot create a detected-language label', async () => {
  let status;
  const q = new WatchASR({ config: () => ({ language: 'auto' }), onCues: () => {}, onStatus: s => { status = s; }, transcribe: async () => ({ language: 'fr', words: [{ w: '.', s: 0, e: 1 }], segments: [] }) });
  q.add(job); await waitIdle(q); assert.equal(status.language, ''); q.close();
});
test('watch ASR maps audio time through playback speed; retains failed job for manual retry', async () => {
  let calls = 0, output, pauses = 0;
  const q = new WatchASR({ config: () => ({}), onCues: (c) => { output = c; }, onPause: () => pauses++, wait: async () => {}, transcribe: async () => {
    calls++; if (calls <= 3) throw Object.assign(new Error('offline'), { code: 'network' });
    return { words: [{ w: 'Hello.', s: 1, e: 2 }], segments: [] };
  } });
  q.add(job); await waitIdle(q); assert.equal(q.jobs.length, 1); assert.equal(q.paused, true); assert.equal(pauses, 1);
  q.resume(); await waitIdle(q); assert.equal(q.jobs.length, 0); assert.equal(output[0].start, 31.5); assert.equal(output[0].end, 33); q.close();
});
test('watch ASR stops on permanent quota errors, avoids duplicate API calls and bounds memory', async () => {
  let calls = 0;
  const q = new WatchASR({ config: () => ({}), covered: () => false, onCues: () => {}, transcribe: async () => { calls++; throw Object.assign(new Error('quota'), { code: 'quota', fatal: true }); } });
  q.add(job); await waitIdle(q); assert.equal(calls, 1); assert.equal(q.paused, true); q.close();
  const skip = new WatchASR({ config: () => ({}), covered: () => true, onCues: () => {}, transcribe: async () => { calls++; } });
  skip.add(job); assert.equal(skip.jobs.length, 0); assert.equal(calls, 1); skip.close();
  let release;
  const bounded = new WatchASR({ config: () => ({}), onCues: () => {}, transcribe: () => new Promise((r) => { release = r; }) });
  for (let i = 0; i < 1000; i++) bounded.add({ ...job, id: String(i) });
  assert.equal(bounded.jobs.length, 12); assert.equal(bounded.paused, true); bounded.close(); release({ words: [], segments: [] }); await waitIdle(bounded);
});
test('watch ASR rejects punctuation-only silence without dropping short multilingual speech', async () => {
  const outputs = [];
  let calls = 0;
  const q = new WatchASR({ config: () => ({}), onCues: (c) => outputs.push(c), transcribe: async () => ({
    words: (calls++ === 0 ? ['.', '?!', '…', '。', '\u200b'] : ['Yes.', '7.', '你好。', 'مرحبًا!', 'Okay', '.']).map((w, i) => ({ w, s: i, e: i + .5 })),
    segments: [],
  }) });
  q.add(job); await waitIdle(q);
  assert.deepEqual(outputs[0], []);
  assert.equal(q.done, 1);
  q.add({ ...job, id: 'speech' }); await waitIdle(q);
  assert.deepEqual(outputs[1].map((c) => c.text), ['Yes.', '7.', '你好。', 'مرحبًا!', 'Okay.']);
  assert.equal(outputs[1][0].start, 30);
  assert.equal(outputs[1].at(-1).end, 38.25);
  q.close();
});
test('cancellation prevents old audio from writing into another episode', async () => {
  let release, commits = 0;
  const q = new WatchASR({ config: () => ({}), onCues: () => commits++, transcribe: () => new Promise((r) => { release = r; }) });
  q.add(job); q.close(); release({ words: [{ w: 'old', s: 0, e: 1 }], segments: [] }); await waitIdle(q); assert.equal(commits, 0);
});
test('extension stays least-privilege and packages exactly the tested shared PCM engine', async () => {
  const manifest = JSON.parse(await readFile(new URL('../../extension/manifest.json', import.meta.url)));
  assert.equal(manifest.manifest_version, 3); assert.equal(manifest.minimum_chrome_version, '116');
  assert.equal(manifest.host_permissions, undefined); assert.equal(manifest.permissions.includes('activeTab'), true);
  assert.equal(await readFile(new URL('../../extension/pcm.js', import.meta.url), 'utf8'), await readFile(new URL('../public/js/lib/pcm.js', import.meta.url), 'utf8'));
});
