import test from 'node:test';
import assert from 'node:assert/strict';
import {PCMBlocks,matchSpeakers,cueSpeakers,segmentAt,nextSegment} from '../public/js/lib/recording-core.js';
import {db,openDb,exportAll,audioOwners} from '../public/js/db.js';
import {appendAudio,getRecording,updateRecording,pauseSpeakers,analyzeRecording} from '../public/js/lib/recordings.js';
import {encodeWav} from '../public/js/lib/pcm.js';
await openDb();
test('three-hour PCM archive stays bounded, includes silence and preserves partial tail',()=>{
 let count=0,samples=0,end=0,max=0;const blocks=new PCMBlocks(s=>{count++;samples+=s.samples.length;max=Math.max(max,s.samples.length);assert.equal(s.start,end);end=s.start+s.seconds*s.rate;});
 const second=new Float32Array(16000);for(let n=0;n<10800;n++)blocks.feed(second);blocks.feed(new Float32Array(123));blocks.flush();
 assert.equal(count,901);assert.equal(samples,10800*16000+123);assert.equal(max,12*16000);assert.equal(blocks.buffer.length,12*16000);assert.equal(blocks.used,0);
});
test('archive resets preserve separate source timelines after seek and speed change',()=>{
 const out=[],blocks=new PCMBlocks(s=>out.push(s));blocks.reset(100,2);blocks.feed(new Float32Array(32000));blocks.reset(15,1);blocks.feed(new Float32Array(8000));blocks.flush();
 assert.deepEqual(out.map(s=>[s.start,s.seconds,s.rate]),[[100,2,2],[15,.5,1]]);
});
test('voice labels remain stable across reordered chunks and unrelated materials start fresh',()=>{
 const one=matchSpeakers([],[{speaker:8,embedding:[1,0,0]},{speaker:4,embedding:[0,1,0]}]);
 const two=matchSpeakers(one.profiles,[{speaker:0,embedding:[0,0,1]},{speaker:7,embedding:[1,.01,0]}]);
 assert.deepEqual(one.mapping,{8:'A',4:'B'});assert.deepEqual(two.mapping,{0:'C',7:'A'});assert.equal(matchSpeakers([],[{speaker:7,embedding:[0,1,0]}]).mapping[7],'A');
 assert.equal(matchSpeakers(one.profiles,[{speaker:2,embedding:[NaN,0]}]).profiles.length,2);
});
test('manual attribution wins over late model results; mixed speech remains explicit',()=>{
 const cue={id:'line',start:1,end:5},r={intervals:[{start:1,end:3,speaker:'A'},{start:3,end:5,speaker:'B'}]};
 assert.deepEqual(cueSpeakers(r,cue),['A','B']);assert.deepEqual(cueSpeakers({...r,overrides:{line:'C'}},cue),['C']);assert.deepEqual(cueSpeakers({...r,overrides:{line:''}},cue),[]);
});
test('stored WAV segments survive backup ownership and inference failure without blocking archival',async()=>{
 const id='test-recording';await pauseSpeakers(id);const blob=encodeWav(new Float32Array(16000));
 await appendAudio(id,{key:'recording-test-0',blob,start:0,seconds:1});await appendAudio(id,{key:'recording-test-1',blob,start:1,seconds:1});
 assert.equal((await getRecording(id)).segments.length,2);const data=await exportAll();assert.ok(audioOwners(data).has('recording-test-1'));assert.equal((await db.get('audio','recording-test-0')).blob.size,32044);
 const original=globalThis.fetch;globalThis.fetch=async()=>{throw new TypeError('offline');};try{await analyzeRecording(id,{resume:true});assert.match((await getRecording(id)).speakerError,/本地/);assert.equal((await getRecording(id)).segments.length,2);}finally{globalThis.fetch=original;}
});
test('delayed inference preserves concurrent names and manual corrections',async()=>{
 const id='test-concurrent';await pauseSpeakers(id);await appendAudio(id,{key:'recording-concurrent',blob:encodeWav(new Float32Array(16000)),start:0,seconds:1});
 let complete,entered;const started=new Promise(r=>entered=r),original=globalThis.fetch;
 globalThis.fetch=async url=>url.endsWith('/health')?{ok:true,json:async()=>({ready:true})}:new Promise(resolve=>{complete=resolve;entered();});
 try{const task=analyzeRecording(id,{resume:true});await started;await updateRecording(id,r=>({...r,profiles:[{id:'A',name:'Teacher',embedding:[1,0],count:1}],overrides:{line:'A'}}));complete({ok:true,json:async()=>({segments:[{start:0,end:1,speaker:0}],speakers:[{speaker:0,embedding:[1,0]}]})});await task;const r=await getRecording(id);assert.equal(r.profiles[0].name,'Teacher');assert.equal(r.overrides.line,'A');assert.equal(r.done.length,1);}finally{globalThis.fetch=original;}
});
test('local replay selects the newest overlapping take and skips unrecorded gaps',()=>{
 const segments=[{key:'old',start:0,end:10,savedAt:1},{key:'new',start:2,end:5,savedAt:2},{key:'later',start:100,end:110,savedAt:3}];
 assert.equal(segmentAt(segments,3).key,'new');assert.equal(segmentAt(segments,50),undefined);assert.equal(nextSegment(segments,50).key,'later');
});
test('player sees later saved blocks and replays across the first 12-second boundary',async()=>{
 const {SegmentedEngine}=await import('../public/js/lib/segmented-player.js');
 const OriginalAudio=globalThis.Audio;
 globalThis.Audio=class {currentTime=0;addEventListener(){}pause(){}async play(){}removeAttribute(){}load(){}};
 try{
  const id='growing-audio';await pauseSpeakers(id);await appendAudio(id,{key:'grow-1',blob:encodeWav(new Float32Array(12*16000)),start:0,seconds:12});
  const p=new SegmentedEngine(id);await p.ready();assert.equal(p.duration,12);
  await appendAudio(id,{key:'grow-2',blob:encodeWav(new Float32Array(4*16000)),start:12,seconds:4});p.setRecording(await getRecording(id));assert.equal(p.duration,16);
  await p.seek(7.6);await p.play();await p.advance();assert.equal(p.segment.key,'grow-2');assert.equal(p.time,12);await p.advance();assert.equal(p.time,16);assert.equal(p.playing,false);p.dispose();
 }finally{globalThis.Audio=OriginalAudio;}
});
test('interrupted file imports can resume despite a persisted importing flag without duplicating saved chunks',async()=>{
 const {importRecordingFile}=await import('../public/js/lib/recordings.js');const id='resume-import';await pauseSpeakers(id);await updateRecording(id,r=>({...r,importing:true}));
 const original=globalThis.fetch,blob=encodeWav(new Float32Array(16000)),data=Buffer.from(await blob.arrayBuffer()).toString('base64');
 globalThis.fetch=async url=>url.endsWith('/health')?{ok:true,json:async()=>({ready:true})}:new Response(JSON.stringify({start:0,seconds:1,data})+'\n');
 try{await importRecordingFile(id,blob);await importRecordingFile(id,blob);const r=await getRecording(id);assert.equal(r.segments.length,1);assert.equal(r.importComplete,true);assert.equal(r.importing,false);}finally{globalThis.fetch=original;}
});
test('manual speaker merges apply both old automatic labels and explicit corrections',()=>{
 const record={aliases:{B:'A'},intervals:[{start:0,end:2,speaker:'B'}],overrides:{manual:'B'}};
 assert.deepEqual(cueSpeakers(record,{id:'auto',start:0,end:2}),['A']);assert.deepEqual(cueSpeakers(record,{id:'manual',start:3,end:4}),['A']);
});
test('a late speaker result from before restore cannot alter the restored recording',async()=>{
 const {resetRecordingCaches}=await import('../public/js/lib/recordings.js');
 const id='restore-in-flight';await pauseSpeakers(id);await appendAudio(id,{key:'old-take',blob:encodeWav(new Float32Array(16000)),start:0,seconds:1});
 let finish,entered;const started=new Promise(r=>entered=r),original=globalThis.fetch;
 globalThis.fetch=async url=>url.endsWith('/health')?{ok:true,json:async()=>({ready:true})}:new Promise(resolve=>{finish=resolve;entered();});
 try{
  const task=analyzeRecording(id,{resume:true});await started;
  resetRecordingCaches();
  await updateRecording(id,r=>({...r,segments:[],done:[],profiles:[],intervals:[],speakerStatus:'Restored'}));
  finish({ok:true,json:async()=>({segments:[{start:0,end:1,speaker:0}],speakers:[{speaker:0,embedding:[1,0]}]})});await task;
  const restored=await getRecording(id);assert.deepEqual(restored.intervals,[]);assert.deepEqual(restored.done,[]);assert.equal(restored.speakerStatus,'Restored');
 }finally{globalThis.fetch=original;}
});
test('a speed change during segment loading wins and metadata listeners are released',async()=>{
 const {SegmentedEngine}=await import('../public/js/lib/segmented-player.js');const OriginalAudio=globalThis.Audio;
 globalThis.Audio=class{
  currentTime=0;readyState=0;paused=true;listeners=new Map();
  addEventListener(type,fn){const set=this.listeners.get(type)||new Set();set.add(fn);this.listeners.set(type,set);}
  removeEventListener(type,fn){this.listeners.get(type)?.delete(fn);}
  emit(type){for(const fn of [...this.listeners.get(type)||[]])fn();}
  pause(){this.paused=true;}async play(){this.paused=false;}removeAttribute(){}load(){}
 };
 const id='loading-rate';await pauseSpeakers(id);await appendAudio(id,{key:'loading-rate-1',blob:encodeWav(new Float32Array(32000)),start:0,seconds:2});
 const p=new SegmentedEngine(id);
 try{
  await p.ready();const seeking=p.seek(.5);await new Promise(r=>setImmediate(r));
  p.setRate(1.5);p.el.emit('loadedmetadata');await seeking;
  assert.equal(p.el.playbackRate,1.5,'an in-flight load cannot restore the old speed');
  assert.equal(p.el.listeners.get('loadedmetadata').size,0);assert.equal(p.el.listeners.get('error').size,0);
 }finally{p.dispose();globalThis.Audio=OriginalAudio;}
});
