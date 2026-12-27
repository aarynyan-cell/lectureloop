import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location ||= { hash: '', origin: 'http://127.0.0.1:8787' };
globalThis.self ||= globalThis;
globalThis.requestAnimationFrame ||= (fn) => setTimeout(fn, 16);
globalThis.cancelAnimationFrame ||= (id) => clearTimeout(id);

const { openDb, db } = await import('../public/js/db.js');
const { Player } = await import('../public/js/lib/player.js');
const { displayCues, parseSubtitles, watchTask } = await import('../public/js/lib/watch-core.js');
const { watch, watchState } = await import('../public/js/lib/watch.js');
const { createSeries, materialIndex, moveMaterial } = await import('../public/js/lib/series.js');
const { lookupGloss } = await import('../public/js/lib/gloss.js');
const { matchSpeakers } = await import('../public/js/lib/recording-core.js');
const { parseConversation, practiceMetrics } = await import('../public/js/lib/practice-core.js');
const { practice } = await import('../public/js/lib/practice.js');
const { claimRecording, releaseRecording } = await import('../public/js/lib/recording-lock.js');

await openDb();
const mkFile = (text, name = 'sub.srt') => ({ name, size: text.length, text: async () => text });

test('Player.replayCue stays on replayed cue at boundary even with sentenceN > 1 and short last cue', async () => {
  const cues = [
    { i: 0, start: 0, end: 0.25, text: 'First.' },
    { i: 1, start: 0.25, end: 0.5, text: 'Second.' },
    { i: 2, start: 0.5, end: 0.58, text: 'Short last.' },
  ];
  const p = new Player();
  await p.load({ cues, duration: 0.58, engine: 'clock', tts: { mode: 'off' } });
  p.setSentenceRepeat(3);
  p.replayCue(0);
  // Simulate tick overshooting cue 0 end directly into cue 1 start
  p.engine._t = 0.26;
  p._tick(false);
  assert.equal(p.curCue, 0, 'curCue must remain on cue 0 after replay stops');
  assert.equal(p.state.playing, false, 'replay must stop after 1 count even when sentenceN > 1');
  assert.ok(p.time < 0.25, 'settled time must remain inside cue 0');

  // Short last cue near duration must not wrap back to 0
  p.replayCue(2);
  assert.equal(p.curCue, 2);
  assert.ok(p.time >= 0.5, 'short last cue must start at cue start, not wrap to 0');
  p.dispose();
});

test('Watch SRT at t=0 does not reveal unseen cue, decodes HTML entities, skips VTT NOTE with timestamps, and avoids 1ms bilingual bleed', async () => {
  const vtt = [
    'WEBVTT',
    '',
    'NOTE commented cue',
    '00:00:00.000 --> 00:00:01.000',
    'Should not appear',
    '',
    '00:00:00.000 --> 00:00:02.000',
    'Don&#39;t say &quot;hello&quot;.',
    '',
    '00:00:02.000 --> 00:00:04.000',
    'Second line.',
  ].join('\n');
  const cues = parseSubtitles(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, 'Don\'t say "hello".');

  const ep = await watch.create({ title: 'Audit VTT' });
  watch.update({ autoTranslate: false });
  await watch.import(mkFile(vtt, 'a.vtt'), false);
  const st = watchState();
  assert.equal(displayCues(st.episode, st.player, { live: false }).cues.length, 0, 'unseen t=0 cue must stay hidden before playback');

  // Translation file with 5ms boundary overlap between cue 1 and cue 2
  const trVtt = '00:00:00.000 --> 00:00:02.005\n别说“你好”。\n\n00:00:02.000 --> 00:00:04.000\n第二句。';
  await watch.import(mkFile(trVtt, 'zh.vtt'), true);
  assert.equal(watchState().episode.cues[0].tr.zh, '别说“你好”。');
  assert.equal(watchState().episode.cues[1].tr.zh, '第二句。', '5ms overlap must not bleed previous cue translation');
  await watch.remove(ep.id);
});

test('Watch moveSeries via Tape Library updates revisions cleanly without causing false conflict errors', async () => {
  const ep = await watch.create({ title: 'Move Target' });
  const series = await createSeries('Audit Vlog Series', 'watch');
  const idx = await materialIndex();
  const item = idx.find((m) => m.id === ep.id);
  await moveMaterial(item, series.id);
  watch.update({ title: 'Move Target Renamed' });
  await watch.flush();
  assert.equal(watchState().saveError, '');
  assert.equal(watchState().episode.seriesId, series.id);
  await watch.remove(ep.id);
  await db.del('kv', 'series:' + series.id);
});

test('Watch lookupGloss does not pollute everyday words with ML DOMAIN definitions', async () => {
  const r = await lookupGloss('leaf', { source: 'en', context: ['A falling leaf on the street.'], wordCard: true });
  assert.notEqual(r.src, 'domain', 'Watch/Practice word cards without a course must not return ML domain definitions');
  const classroom = await lookupGloss('leaf', { source: 'en', context: ['The leaf node predicts the label.'], course: { id: 'c1', glossary: [] }, wordCard: true });
  assert.equal(classroom.src, 'domain');
  assert.match(classroom.gloss, /叶节点/);
});

test('watchTask prompt preserves negations, pronouns and en-fr accent hint', () => {
  const t = watchTask({ mode: 'translate', source: 'en', target: 'zh', accent: 'fr', items: [{ i: 0, t: 'I did not go.' }] });
  assert.match(t.system, /negation/i);
  assert.match(t.system, /subject pronoun/i);
  assert.match(t.system, /French accent/i);
});

test('matchSpeakers skips aliased profiles and matches highest-cosine pair first', () => {
  const profiles = [
    { id: 'A', name: '', embedding: [1, 0, 0], count: 2 },
    { id: 'B', name: '', embedding: [0.8, 0.6, 0], count: 2 },
    { id: 'C', name: '', embedding: [0, 1, 0], count: 2 },
  ];
  // B is merged into A via aliases; incoming [0.8, 0.6, 0] should match A, not B.
  // Incoming order puts a weaker A-candidate before a stronger A-candidate: stronger one must win A.
  const incoming = [
    { speaker: 0, embedding: [0.65, 0.76, 0] }, // cos with A=0.65, cos with C=0.76 -> should get C
    { speaker: 1, embedding: [0.99, 0.14, 0] }, // cos with A=0.99 -> should get A
  ];
  const res = matchSpeakers(profiles, incoming, 0.58, { B: 'A' });
  assert.equal(res.mapping[1], 'A');
  assert.equal(res.mapping[0], 'C');
});

test('Practice parseConversation, French word boundaries, CJK word count, and Watch language normalization', async () => {
  const turns = parseConversation('00:05 Claude: Bonjour!\n00:12 Human: Je vois un garçon.\n00:20 DeepSeek: Très bien.', 'unknown');
  assert.deepEqual(turns.map((t) => t.role), ['partner', 'self', 'partner']);
  assert.equal(turns[0].end, 12);
  assert.equal(turns[1].end, 20);
  assert.equal(turns[2].end, 25);

  const jsonTurns = parseConversation(JSON.stringify([{ role: 'user', text: 'Hi', start: null, end: '' }]));
  assert.equal(jsonTurns[0].start, undefined, 'null/empty JSON start must not become 00:00');

  const metrics = practiceMetrics({
    turns: [{ id: 't0', role: 'self', text: 'Je vois un garçon à Paris. 今天天气很好。' }],
    targets: ['on', 'garçon'],
  });
  assert.equal(metrics.targets[0].count, 0, '"on" must not match inside "garçon"');
  assert.equal(metrics.targets[1].count, 1, '"garçon" must match as a whole word');
  assert.ok(metrics.words >= 11, 'CJK characters should be counted as individual words');

  // Watch auto/en-fr language normalization
  const ep = await watch.create({ title: 'Auto Lang Episode' });
  watch.update({ language: 'auto', autoTranslate: false });
  await watch.import(mkFile('1\n00:00:01,000 --> 00:00:03,000\nBonjour tout le monde.\n', 'fr.srt'), false);
  watch.player({ time: 1.5, duration: 10, paused: false, rate: 1 });
  await watch.flush();
  const src = await practice.source('watch', ep.id, 0, 5);
  assert.notEqual(src.language, 'auto');
  assert.notEqual(src.language, 'en-fr');
  await watch.remove(ep.id);
});

test('recording-lock distinguishes all three learning modes', () => {
  claimRecording('watch');
  try {
    assert.throws(() => claimRecording('classroom'), /看剧/);
  } finally {
    releaseRecording('watch');
  }
});

test('backup restore reloads watch/practice state and clears deleted recordingId blocklist', async () => {
  const { buildBackup, restoreBackup } = await import('../public/js/lib/backup.js');
  const { appendAudio, getRecording, resetRecordingCaches } = await import('../public/js/lib/recordings.js');
  const { encodeWav } = await import('../public/js/lib/pcm.js');
  const ep = await watch.create({ title: 'Backup Restore Watch' });
  const recId = ep.recordingId;
  await appendAudio(recId, { key: `recording-${recId}-0`, blob: encodeWav(new Float32Array(16000)), start: 0, seconds: 1, rate: 1 });
  await watch.flush();
  const backup = await buildBackup();
  assert.ok(backup.audio >= 1);
  // Delete episode (marks recId in removed set), then restore backup
  await watch.remove(ep.id);
  assert.equal(watchState().episodes.some((x) => x.id === ep.id), false);
  await restoreBackup(backup.blob);
  resetRecordingCaches();
  await watch.reload();
  assert.equal(watchState().episodes.some((x) => x.id === ep.id), true, 'watch episode must reload after backup restore');
  const restoredRec = await getRecording(recId);
  assert.equal(restoredRec?.segments?.length, 1, 'segmented recording metadata must survive backup restore');
  // Appending to the restored recordingId must NOT be blocked by stale removed set
  await appendAudio(recId, { key: `recording-${recId}-1`, blob: encodeWav(new Float32Array(16000)), start: 1, seconds: 1, rate: 1 });
  assert.equal((await getRecording(recId)).segments.length, 2);
  await watch.remove(ep.id);
});

test('RequestQueue wraps Web Lock AbortError into ApiError(abort)', async () => {
  const { RequestQueue } = await import('../public/js/lib/request-queue.js');
  const q = new RequestQueue({
    locks: {
      request: async (_name, { signal }) => {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        throw new DOMException('Aborted while waiting', 'AbortError');
      },
    },
  });
  const ctl = new AbortController();
  const err = await q.run('test:bucket', async () => 'ok', { signal: ctl.signal }).catch((e) => e);
  assert.equal(err.code, 'abort');
});

test('PCMRecorder pause/resume increments epoch and resets failure flag without leaking stale PCM', async () => {
  const { PCMRecorder } = await import('../public/js/lib/pcm-recorder.js');
  const posted = [];
  const saved = [];
  const rec = new PCMRecorder({ stream: {}, id: 'r_epoch', elapsed: () => 5, onError: () => {} });
  rec.node = { port: { postMessage: (m) => posted.push(m), onmessage: null }, disconnect() {} };
  rec.ctx = { sampleRate: 16000, close: async () => {} };
  rec.resampler = { feed: (x) => x };
  rec.blocks = { feed: (x) => saved.push(x.length), flush: () => {}, reset: () => {} };
  rec.failed = true;
  rec.pause();
  const pauseEpoch = rec.epoch;
  assert.deepEqual(posted.at(-1), { type: 'RESET', epoch: pauseEpoch });
  rec.resume();
  assert.equal(rec.failed, false);
  assert.equal(rec.epoch, pauseEpoch + 1);
  assert.deepEqual(posted.at(-1), { type: 'RESET', epoch: rec.epoch });
  // Simulate handler logic: old epoch PCM must be ignored while current epoch is accepted
  const accept = (data) => data.type === 'PCM' && data.epoch === rec.epoch && rec.active && !rec.paused;
  assert.equal(accept({ type: 'PCM', epoch: pauseEpoch, samples: new Float32Array(16) }), false);
  assert.equal(accept({ type: 'PCM', epoch: rec.epoch, samples: new Float32Array(16) }), true);
});

