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
  watch.disconnect();receive({type:'DISCONNECTED'});await new Promise(r=>setImmediate(r));await watch.flush();
 }finally{globalThis.chrome=previous;}
});
test('disconnect drains the final archive message even if the bridge closes before async handlers finish',async()=>{
 const originalChrome=globalThis.chrome,originalAudio=globalThis.Audio;
 globalThis.self ||= globalThis;
 globalThis.cancelAnimationFrame ||= ()=>{};
 globalThis.Audio=class {currentTime=0;readyState=1;addEventListener(){}pause(){}async play(){}removeAttribute(){}load(){}};
 let receive,closed;const sent=[];
 const p={postMessage:m=>sent.push(m),disconnect(){closed?.();},onMessage:{addListener:fn=>receive=fn},onDisconnect:{addListener:fn=>closed=fn}};
 globalThis.chrome={runtime:{connect:()=>p}};
 const {getRecording,pauseSpeakers}=await import('../public/js/lib/recordings.js');
 const {encodeWav}=await import('../public/js/lib/pcm.js');
 try{
  const e=await watch.create({title:'Final archive regression',url:'https://example.test/tail'});
  watch.update({autoTranslate:false});await watch.flush();await pauseSpeakers(e.recordingId);
  await watch.connect('a'.repeat(32),'tail-test');receive({type:'CONNECTED',url:e.url,title:e.title,capture:true});
  for(let i=0;i<30&&!watchState().connected;i++)await new Promise(r=>setImmediate(r));
  const {actions}=await import('../public/js/store.js');
  await assert.rejects(actions.resetAll(),/结束并保存/);
  assert.ok(await db.get('kv','watch:episode:'+e.id),'active capture must be protected before clearing any data');
  watch.disconnect();
  assert.equal(watchState().connected,true,'keep the bridge alive while offscreen flushes');
  const blob=encodeWav(new Float32Array(16000));
  receive({type:'RECORD_AUDIO',id:'tail',start:12,seconds:1,rate:1,data:Buffer.from(await blob.arrayBuffer()).toString('base64')});
  receive({type:'DISCONNECTED'});closed();
  for(let i=0;i<60&&!watchState().localReady;i++)await new Promise(r=>setImmediate(r));
  assert.equal((await getRecording(e.recordingId)).segments.length,1);
  assert.equal(watchState().connected,false);assert.equal(watchState().localReady,true);
  assert.ok(sent.some(m=>m.type==='RECORD_SAVED'&&m.id==='tail'));
  await watch.remove(e.id);
 }finally{globalThis.chrome=originalChrome;globalThis.Audio=originalAudio;}
});

test('saved French retranscription pauses, resumes, preserves favorites/audio and restores its subtitle backup',async()=>{
 const {byok}=await import('../public/js/lib/byok.js');
 const {appendAudio,pauseSpeakers,getRecording}=await import('../public/js/lib/recordings.js');
 const {encodeWav}=await import('../public/js/lib/pcm.js');
 const {recordingOwner}=await import('../public/js/lib/recording-lock.js');
 const get=byok.get,fetch=globalThis.fetch;
 let calls=0,secondStarted;
 const second=new Promise(r=>secondStarted=r);
 byok.get=()=>({key:'fixture-only'});
 globalThis.fetch=async(url,init)=>{
  assert.match(url,/\/audio\/transcriptions$/);assert.equal(init.body.has('prompt'),false);assert.equal(init.body.has('language'),false);
  calls++;
  if(calls===2){secondStarted();return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));}
  return new Response(JSON.stringify({language:'french',text:'Bonjour.',words:[{word:'Bonjour.',start:0,end:.8}]}));
 };
 try{
  const e=await watch.create({title:'French correction fixture'});watch.update({autoTranslate:false});
  const old={id:'old',start:0,end:1,text:'Wrong English',tr:{zh:'旧译文'}};
  watch.update({cues:[old],seen:{old:true},imported:'old.srt'});watch.favorite(old);await watch.saveWord('Wrong',old,'原收藏');
  await pauseSpeakers(e.recordingId);
  const blob=encodeWav(new Float32Array(16000).fill(.1));
  for(let i=0;i<2;i++)await appendAudio(e.recordingId,{key:'saved-french-'+i,blob,start:i,seconds:1});
  const task=watch.retranscribeSaved();await second;
  assert.equal(recordingOwner(),'watch');
  await assert.rejects(watch.import(file(source)),/暂停重新听写/);
  await assert.rejects(watch.create(),/暂停重新听写/);
  watch.pauseRetranscribe();await task;
  assert.equal(watchState().episode.retranscribe.next,1);assert.equal(recordingOwner(),null);
  assert.equal(watchState().episode.transcriptBackup.cues[0].text,'Wrong English');
  await watch.retranscribeSaved();
  assert.equal(calls,3);assert.equal(watchState().episode.retranscribe,null);
  assert.deepEqual(watchState().episode.cues.map(c=>c.language),['fr','fr']);
  assert.equal(watchState().episode.favorites[0].text,'Wrong English');assert.equal(watchState().episode.wordFavorites[0].gloss,'原收藏');
  await watch.restoreTranscript();assert.deepEqual(watchState().episode.cues,[old]);assert.equal(watchState().episode.imported,'old.srt');
  assert.equal((await getRecording(e.recordingId)).segments.length,2);assert.ok((await db.get('audio','saved-french-0')).blob.size);
  await watch.flush();assert.equal((await db.get('kv','watch:episode:'+e.id)).value.cues[0].text,'Wrong English');
 }finally{watch.pauseRetranscribe();byok.get=get;globalThis.fetch=fetch;}
});

test('overlay word saving rejects unseen or unrelated text and persists valid phrases',async()=>{
 await watch.create({title:'Overlay storage fixture'});watch.update({autoTranslate:false});
 const cue={id:'phrase',start:0,end:2,text:'Bonjour les amis.',language:'fr'};
 watch.update({cues:[cue],seen:{}});
 await watch.overlayAction({type:'FAVORITE_WORD',cueId:cue.id,word:'les amis',gloss:'朋友们'});
 assert.equal(watchState().episode.wordFavorites,undefined);
 watch.update({seen:{phrase:true}});
 await watch.overlayAction({type:'FAVORITE_WORD',cueId:cue.id,word:'unrelated',gloss:'无关'});
 assert.equal(watchState().episode.wordFavorites,undefined);
 await watch.overlayAction({type:'FAVORITE_WORD',cueId:cue.id,word:'les amis',gloss:'朋友们'});
 const saved=(await db.get('kv','watch:episode:'+watchState().episode.id)).value.wordFavorites[0];
 assert.equal(saved.text,'les amis');assert.equal(saved.gloss,'朋友们');assert.equal(saved.quote,cue.text);
});

test('resuming covered retranscription restores untranslated saved cues instead of leaving a stale queue count',async()=>{
 const {byok}=await import('../public/js/lib/byok.js');
 const {appendAudio,pauseSpeakers}=await import('../public/js/lib/recordings.js');
 const {encodeWav}=await import('../public/js/lib/pcm.js');
 const get=byok.get;byok.get=()=>({key:'fixture-only'});
 try{
  const e=await watch.create({title:'Resume translation queue fixture'});watch.update({autoTranslate:false});
  await pauseSpeakers(e.recordingId);await appendAudio(e.recordingId,{key:'covered-fr',blob:encodeWav(new Float32Array(16000)),start:0,seconds:1});
  watch.update({cues:[{id:'fr',start:0,end:1,text:'Bonjour.',language:'fr',source:'asr'}],seen:{fr:true},transcribed:[[0,1]],retranscribe:{next:0,total:1}});
  watch.update({autoTranslate:true});assert.equal(watchState().pending,1);
  await watch.retranscribeSaved();assert.equal(watchState().episode.retranscribe,null);
  assert.equal(watchState().pending,1,'existing untranslated speech is re-added to the new queue');
  watch.update({autoTranslate:false});assert.equal(watchState().pending,0,'closed queues cannot leave a phantom pending count');
 }finally{watch.update({autoTranslate:false});byok.get=get;}
});
