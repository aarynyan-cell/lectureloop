import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location = {hash:'#/watch'};
const {db,openDb} = await import('../public/js/db.js');
const a = await import('../public/js/lib/watch.js?tab-a');
const b = await import('../public/js/lib/watch.js?tab-b');
await openDb();
const cue = i => ({id:String(i),start:i*2,end:i*2+1,text:`Original test line ${i}`,source:'asr'});

test('an old inactive workspace cannot overwrite newer subtitles, and stale edits fail safely',async()=>{
  const e=await a.watch.create({title:'Persistence fixture'}), key='watch:episode:'+e.id;
  a.watch.update({autoTranslate:false,cues:[cue(0)]});await a.watch.flush();
  await b.watch.select((await db.get('kv',key)).value);
  a.watch.update({cues:[cue(0),cue(1),cue(2)]});await a.watch.flush();
  b.watch.disconnect();await b.watch.flush();
  assert.equal((await db.get('kv',key)).value.cues.length,3,'closing an unchanged stale tab does not write');
  b.watch.update({language:'fr'});await b.watch.flush();
  assert.match(b.watchState().error,/其他标签页/);
  assert.ok(b.watchState().saveError);
  assert.equal((await db.get('kv',key)).value.cues.length,3,'a stale setting change cannot replace newer subtitles');
  await b.watch.select(e);
  assert.equal(b.watchState().episode.cues.length,3,'select reads the latest record, not a stale library snapshot');
  assert.equal(b.watchState().saveError,'');
  b.watch.update({language:'fr'});await b.watch.flush();
  a.watch.disconnect();await a.watch.flush();
  assert.equal((await db.get('kv',key)).value.language,'fr');
});

test('queued saves from the same workspace advance revisions without false conflicts',async()=>{
  const e=await a.watch.create({title:'Ordered saves fixture'}),key='watch:episode:'+e.id;
  a.watch.update({autoTranslate:false,cues:[cue(0)]});const first=a.watch.flush();
  a.watch.update({cues:[cue(0),cue(1)]});const second=a.watch.flush();
  await Promise.all([first,second]);
  assert.equal((await db.get('kv',key)).value.cues.length,2);
  assert.equal(a.watchState().error,'');
});
