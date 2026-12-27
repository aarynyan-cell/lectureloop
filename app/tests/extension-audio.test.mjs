import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {PCMBlocks} from '../public/js/lib/recording-core.js';
import {Chunker,StreamingDownsampler,encodeWav} from '../public/js/lib/pcm.js';
const code=(await readFile(new URL('../../extension/offscreen.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
const workletCode=await readFile(new URL('../../extension/audio-worklet.js',import.meta.url),'utf8');
function harness(getMedia){
 let listener,processor,Processor,port;const sent=[],tracks=[];
 const node=()=>({connect(){},disconnect(){}});
 vm.runInNewContext(workletCode,{Float32Array,AudioWorkletProcessor:class{constructor(){this.port=port;}},registerProcessor:(name,p)=>{assert.equal(name,'lectureloop-pcm');Processor=p;}});
 class AudioWorkletNode {
  constructor(){
   this.port={onmessage:null,postMessage:data=>processor.port.onmessage({data})};
   port={onmessage:null,postMessage:data=>this.port.onmessage?.({data})};
   processor=new Processor();
  }
  connect(){} disconnect(){}
 }
 class AudioContext{
  constructor(){this.sampleRate=48000;this.destination={};this.audioWorklet={addModule:async url=>assert.match(url,/audio-worklet.js$/)};}
  createMediaStreamSource(){return node();} createGain(){return {...node(),gain:{value:1}};}
  createScriptProcessor(){throw new Error('deprecated capture must not be used');}
  async resume(){} async close(){}
 }
 const stream=()=>{const t={stop(){this.stopped=true;},stopped:false};tracks.push(t);return {getTracks:()=>[t]};};
 const chrome={runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,sendMessage:async m=>{sent.push(m);return {ok:true};},onMessage:{addListener:fn=>listener=fn}}};
 const context=vm.createContext({PCMBlocks,Chunker,StreamingDownsampler,encodeWav,AudioContext,AudioWorkletNode,Uint8Array,Math,crypto,btoa,setTimeout,clearTimeout,chrome,navigator:{mediaDevices:{getUserMedia:getMedia||(async()=>stream())}}});
 vm.runInContext(code,context);
 return {sent,tracks,stream,chrome,call:m=>new Promise(resolve=>listener({...m,target:'offscreen'},{},resolve)),feed:(seconds,amplitude=.15,frames=128)=>{const frame=new Float32Array(frames).fill(amplitude);for(let n=0;n<Math.round(seconds*48000/frames);n++)processor.process([[frame]]);}};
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
test('worklet flush preserves a partial PCM batch and accepts variable render block sizes',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:5,rate:1,paused:false}});
 h.feed(1.13,.15,192);await h.call({type:'STOP_CAPTURE',flush:true});
 const a=h.sent.find(m=>m.type==='AUDIO');assert.ok(a);assert.equal(a.seconds,1.12,'retain the final worklet batch through the last complete 20 ms speech frame');
});
test('invalidated extension runtime stops capture without an uncaught sendMessage exception',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:0,rate:1,paused:false}});
 h.chrome.runtime=undefined;assert.doesNotThrow(()=>h.feed(.2));await new Promise(r=>setImmediate(r));assert.ok(h.tracks.every(t=>t.stopped));
});
test('archival stream retains silence and sub-second tail separately from speech recognition',async()=>{
 const h=harness();await h.call({type:'START_CAPTURE',streamId:'synthetic'});await h.call({type:'PLAYER',player:{time:20,rate:1.5,paused:false}});h.feed(.37,0,128);await h.call({type:'STOP_CAPTURE',flush:true});
 assert.equal(h.sent.filter(m=>m.type==='AUDIO').length,0);const a=h.sent.filter(m=>m.type==='RECORD_AUDIO');assert.equal(a.length,1);assert.equal(a[0].start,20);assert.equal(a[0].rate,1.5);assert.ok(Math.abs(a[0].seconds-.37)<.01);
});
test('pause/resume does not false-trigger buffering stall while actual playback stall pauses capture and resyncs',async()=>{
 let now=10000;
 const FakeDate=class extends Date{static now(){return now;}};
 let listener,processor,Processor,port;const sent=[];
 const node=()=>({connect(){},disconnect(){}});
 vm.runInNewContext(workletCode,{Float32Array,AudioWorkletProcessor:class{constructor(){this.port=port;}},registerProcessor:(_,p)=>{Processor=p;}});
 class AudioWorkletNode{constructor(){this.port={onmessage:null,postMessage:data=>processor.port.onmessage({data})};port={onmessage:null,postMessage:data=>this.port.onmessage?.({data})};processor=new Processor();}connect(){}disconnect(){}}
 class AudioContext{constructor(){this.sampleRate=48000;this.destination={};this.audioWorklet={addModule:async()=>{}};}createMediaStreamSource(){return node();}createGain(){return {...node(),gain:{value:1}};}async resume(){}async close(){}}
 const chrome={runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,sendMessage:async m=>{sent.push(m);return {ok:true};},onMessage:{addListener:fn=>listener=fn}}};
 vm.runInContext(code,vm.createContext({Date:FakeDate,PCMBlocks,Chunker,StreamingDownsampler,encodeWav,AudioContext,AudioWorkletNode,Uint8Array,Math,crypto,btoa,setTimeout,clearTimeout,chrome,navigator:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})}}}));
 const call=m=>new Promise(r=>listener({...m,target:'offscreen'},{},r));
 const feed=(sec)=>{const f=new Float32Array(128).fill(.15);for(let n=0;n<Math.round(sec*48000/128);n++)processor.process([[f]]);};
 await call({type:'START_CAPTURE',streamId:'s'});
 await call({type:'PLAYER',player:{time:10,rate:1,paused:true}});
 now+=5000; // paused for 5 seconds
 await call({type:'PLAYER',player:{time:10,rate:1,paused:false}}); // resume at same time -> must NOT stall
 feed(2);
 // Now simulate buffering stall: playing=true, time frozen for 1200ms
 now+=1200;
 await call({type:'PLAYER',player:{time:10,rate:1,paused:false}});
 feed(2); // must be ignored while stalled
 // Recovery at time=12
 now+=200;
 await call({type:'PLAYER',player:{time:12,rate:1,paused:false}});
 feed(2);
 await call({type:'STOP_CAPTURE',flush:true});
 const audio=sent.filter(m=>m.type==='AUDIO');
 assert.equal(audio.length,2,'resumed segment and post-stall segment must both submit, stalled audio dropped');
 assert.deepEqual(audio.map(a=>a.start),[10,12]);
});
