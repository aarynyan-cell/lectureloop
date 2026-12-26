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

test('connected review settles YouTube overshoot and opens the saved source without disconnecting',async()=>{
 const commands=[];let receive;
 const previous=globalThis.chrome;
 globalThis.chrome={runtime:{connect:()=>({postMessage:m=>commands.push(m),disconnect(){},onMessage:{addListener:fn=>{receive=fn;}},onDisconnect:{addListener(){}}})}};
 try{
  const e=await watch.create({title:'Connected review fixture',url:'https://example.test/connected-review'});
  const cues=[{id:'r1',start:39.4,end:43.7,text:'A bright morning.'},{id:'r2',start:43.7,end:46.5,text:'A misty afternoon.'}];
  watch.update({autoTranslate:false,cues,seen:{r1:true,r2:true}});await watch.flush();
  await watch.connect('a'.repeat(32),'review-test');receive({type:'CONNECTED',url:e.url,title:e.title,capture:false});
  for(let i=0;i<30&&!watchState().connected;i++)await new Promise(r=>setImmediate(r));
  assert.equal(watchState().connected,true);
  watch.replay(cues[0]);watch.player({time:39.5,duration:900,paused:false,rate:1});watch.player({time:43.82,duration:900,paused:true,rate:1});
  assert.equal(watchState().replayCueId,'r1');assert.ok(watchState().player.time<43.7);
  const settle=commands.filter(x=>x.type==='COMMAND').at(-1);assert.equal(settle.command,'seek');assert.ok(settle.value<43.7);
  await watch.openCue(e,'r2');assert.equal(watchState().connected,true);assert.equal(watchState().replayCueId,null);
  assert.ok(commands.some(x=>x.type==='COMMAND'&&x.command==='seek'&&Math.abs(x.value-43.701)<.001));
  assert.match(location.hash,/cue=r2/);
  watch.disconnect();await watch.flush();
 }finally{globalThis.chrome=previous;}
});
