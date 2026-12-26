import test from 'node:test';
import assert from 'node:assert/strict';
// No DOM: exercise persisted watch sessions with the existing DB adapter's memory fallback.
const noop = () => {};
globalThis.location = { hash: '#/watch' };
const { db, openDb, exportAll, importAll } = await import('../public/js/db.js');
const { watch, watchState } = await import('../public/js/lib/watch.js');
await openDb();
const source = '00:00:01,000 --> 00:00:03,000\nFirst line\n\n00:00:10,000 --> 00:00:12,000\nSkipped line\n\n00:00:20,000 --> 00:00:22,000\nCurrent line';
const file = (text, name = 'test.srt') => ({ size: text.length, name, text: async () => text });
test('watch session import, seeks, bookmarks, calibration and backup round trip preserve classroom data', async () => {
  await db.put('lessons', { id: 'existing', title: 'Untouched classroom' });
  await watch.load(); await watch.create({ title: 'Synthetic episode', url: 'https://example.test/video' });
  await watch.import(file(source));
  watch.player({ time: 1.5, duration: 30, rate: 1, paused: false });
  watch.player({ time: 20.5, duration: 30, rate: 1, paused: false, seeking: true });
  assert.deepEqual(Object.keys(watchState().episode.seen), ['s0', 's2']);
  watch.favorite(watchState().episode.cues[0]);
  watch.update({ offset: .5 });
  watch.disconnect();
  await watch.select(watchState().episode); // flush pending persistence
  assert.equal(watchState().episode.favorites.length, 1);
  assert.equal(watchState().episode.offset, .5);
  assert.equal((await db.get('lessons', 'existing')).title, 'Untouched classroom');
  const backup = await exportAll();
  assert.ok(JSON.stringify(backup).includes('Synthetic episode'));
  assert.ok(JSON.stringify(backup).includes('First line'));
  await importAll(backup);
  const rows = await db.all('kv');
  assert.ok(rows.some((r) => r.key.startsWith('watch:episode:') && r.value.favorites.length === 1));
  await watch.import(file('00:00:01,000 --> 00:00:03,000\n你好', 'translated.vtt'), true);
  assert.equal(watchState().episode.cues[0].tr.zh, '你好');
  await watch.import(file(source));
  assert.deepEqual(watchState().episode.seen, {});
  assert.equal(watchState().episode.favorites.length, 1);
  watch.disconnect();
});

test('word favorites persist with definitions and source cues through edits and backups', async () => {
  await watch.create({ title: 'Word review fixture' });
  watch.update({autoTranslate:false}); await watch.import(file(source));
  const cues=watchState().episode.cues;
  await assert.rejects(watch.saveWord('Skipped',cues[1],'跳过'),/请先播放/);
  watch.player({time:1.5,duration:30,paused:true,rate:1});
  await watch.saveWord('First',cues[0],'第一');
  await watch.saveWord('First',cues[0],'首个');
  assert.equal(watchState().episode.wordFavorites.length,1);
  assert.equal(watchState().episode.wordFavorites[0].gloss,'首个');
  assert.equal(watchState().episode.favorites.length,0);
  const data=await exportAll();await importAll(data);
  const stored=(await db.get('kv','watch:episode:'+watchState().episode.id)).value.wordFavorites[0];
  assert.equal(stored.cueId,'s0');assert.equal(stored.quote,'First line');assert.equal(stored.gloss,'首个');
  watch.disconnect();
});
