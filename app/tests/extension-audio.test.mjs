import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {Chunker,StreamingDownsampler,encodeWav} from '../public/js/lib/pcm.js';
const code=(await readFile(new URL('../../extension/offscreen.js',import.meta.url),'utf8')).replace(/^import .*;\n/,'');
function harness(getMedia){
 let listener,processor;const sent=[],tracks=[];
 const node=()=>({connect(){},disconnect(){}});
 class AudioContext{
  constructor(){this.sampleRate=48000;this.destination={};}
  createMediaStreamSource(){return node();} createGain(){return {...node(),gain:{value:1}};}
  createScriptProcessor(){processor={...node(),onaudioprocess:null};return processor;}
  async resume(){} async close(){}
 }
 const stream=()=>{const t={stop(){this.stopped=true;},stopped:false};tracks.push(t);return {getTracks:()=>[t]};};
 const context=vm.createContext({Chunker,StreamingDownsampler,encodeWav,AudioContext,Uint8Array,Math,crypto,btoa,chrome:{runtime:{sendMessage:async m=>{sent.push(m);return {ok:true};},onMessage:{addListener:fn=>listener=fn}}},navigator:{mediaDevices:{getUserMedia:getMedia||(async()=>stream())}}});
 vm.runInContext(code,context);
 return {sent,tracks,stream,call:m=>new Promise(resolve=>listener({...m,target:'offscreen'},{},resolve)),feed:(seconds,amplitude=.15)=>{const frame=new Float32Array(4096).fill(amplitude);for(let n=0;n<Math.round(seconds*48000/4096);n++)processor.onaudioprocess?.({inputBuffer:{getChannelData:()=>frame}});}};
}
test('explicit stop flushes final short speech segment before closing tab capture',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:100,rate:1.5,paused:false}});h.feed(3);
 await h.call({type:'STOP_CAPTURE',flush:true});const audio=h.sent.filter(m=>m.type==='AUDIO');assert.equal(audio.length,1);assert.equal(audio[0].start,100);assert.equal(audio[0].rate,1.5);assert.ok(audio[0].seconds>2.8&&audio[0].seconds<3.2);assert.equal(Buffer.from(audio[0].data,'base64').subarray(0,4).toString(),'RIFF');assert.ok(h.tracks.every(t=>t.stopped));
});
test('closing disconnected workspace discards buffered audio and cancels pending capture start',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:0,rate:1,paused:false}});h.feed(3);await h.call({type:'STOP_CAPTURE'});assert.equal(h.sent.filter(m=>m.type==='AUDIO').length,0);
 let resolve;const pending=new Promise(r=>resolve=r),h2=harness(()=>pending);const start=h2.call({type:'START_CAPTURE',streamId:'pending'});await new Promise(r=>setImmediate(r));await h2.call({type:'STOP_CAPTURE'});resolve(h2.stream());const result=await start;assert.equal(result.ok,false);assert.ok(h2.tracks.every(t=>t.stopped));
});
test('seek and playback speed changes split audio onto the correct video timeline',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:10,rate:1,paused:false}});h.feed(2);
 await h.call({type:'PLAYER',player:{time:60,rate:2,paused:false,seeking:true}});await h.call({type:'PLAYER',player:{time:60,rate:2,paused:false,seeking:false}});h.feed(2);await h.call({type:'STOP_CAPTURE',flush:true});
 const audio=h.sent.filter(m=>m.type==='AUDIO');assert.deepEqual(audio.map(a=>[a.start,a.rate]),[[10,1],[60,2]]);assert.equal(new Set(audio.map(a=>a.id)).size,2);
});
test('continuous speech submits within twelve seconds and reports an audio level',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:0,rate:1,paused:false}});h.feed(13);await new Promise(r=>setImmediate(r));
 assert.ok(h.sent.some(m=>m.type==='CAPTURE_STATUS'&&m.level>.1));assert.ok(h.sent.some(m=>m.type==='AUDIO'&&m.seconds<=12.1));await h.call({type:'STOP_CAPTURE'});
});
