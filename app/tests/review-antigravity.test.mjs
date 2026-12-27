import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubtitles } from '../public/js/lib/watch-core.js';
import { Player } from '../public/js/lib/player.js';

globalThis.self=globalThis;
globalThis.location={hash:'#/materials',origin:'http://127.0.0.1:8787'};
globalThis.requestAnimationFrame=()=>1;
globalThis.cancelAnimationFrame=()=>{};
test('invalid subtitle numeric entities cannot abort an otherwise usable subtitle file',()=>{
 const cues=parseSubtitles('00:00:01,000 --> 00:00:03,000\nHello &#999999999999999999999; &#x110000; &#xD800; &#0; &#x1F600;');
 assert.equal(cues.length,1);
 assert.equal(cues[0].text,'Hello � � � � 😀');
});
test('single-sentence TTS replay waits for the utterance end, including pause/resume',async()=>{
 const previous=globalThis.speechSynthesis, originalUtterance=globalThis.SpeechSynthesisUtterance;
 let utterance;
 globalThis.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
 globalThis.speechSynthesis={getVoices:()=>[{name:'Test English',lang:'en-US',localService:true}],cancel(){},speak(u){utterance=u;}};
 const p=new Player();
 try{
  await p.load({cues:[{start:0,end:2,text:'This sentence needs more than two seconds to pronounce.'},{start:2,end:4,text:'Next.'}],duration:4,tts:{mode:'on'}});
  assert.equal(p.engine.kind,'tts');p.replayCue(0);
  p.engine.t0=performance.now()-10000;p._tick(false);
  assert.equal(p.state.playing,true,'estimated subtitle time must not cut off spoken audio');
  p.pause();p.play();utterance.onend();
  assert.equal(p.state.playing,false);assert.equal(p.curCue,0);assert.equal(p.loop,null);
 }finally{p.dispose();globalThis.speechSynthesis=previous;globalThis.SpeechSynthesisUtterance=originalUtterance;}
});
test('deleting from a cold tape library removes the durable audio as well as the material',async()=>{
 const {db,openDb}=await import('../public/js/db.js');await openDb();
 const {watch}=await import('../public/js/lib/watch.js?cold-library');
 const {practice}=await import('../public/js/lib/practice.js?cold-library');
 const {appendAudio,pauseSpeakers}=await import('../public/js/lib/recordings.js');
 const {encodeWav}=await import('../public/js/lib/pcm.js');
 for(const [mode,controller,prefix] of [['watch',watch,'watch:episode:'],['practice',practice,'practice:session:']]){
  const id='cold-'+mode,recordingId='record-'+id,key='recording-'+id;
  await pauseSpeakers(recordingId);await appendAudio(recordingId,{key,blob:encodeWav(new Float32Array(160)),start:0,seconds:.01});
  await db.put('kv',{key:prefix+id,value:{id,title:'Cold library',recordingId,cues:[],turns:[],audioKeys:[]}});
  await controller.remove(id);
  assert.equal(await db.get('kv',prefix+id),undefined);
  assert.equal(await db.get('audio',key),undefined,mode+' recording must not be orphaned');
  assert.equal(await db.get('kv','recording:'+recordingId),undefined);
 }
});
