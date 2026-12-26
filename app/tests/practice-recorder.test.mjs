import test from 'node:test';
import assert from 'node:assert/strict';
import { PracticeRecorder } from '../public/js/lib/practice-recorder.js';

test('three hours of 5-second recording events persist incrementally, including final tail, without accumulating a full in-memory recording',async()=>{
 let rec,stopped=false;const records=[],status=[];
 const oldRecorder=globalThis.MediaRecorder,oldNavigator=globalThis.navigator,oldSelf=globalThis.self;globalThis.self=globalThis;
 class Recorder{
  static isTypeSupported(){return true;} constructor(){rec=this;this.state='inactive';}
  start(){this.state='recording';} pause(){this.state='paused';} resume(){this.state='recording';}
  stop(){this.state='inactive';this.ondataavailable({data:new Blob(['tail'])});queueMicrotask(()=>this.onstop());}
 }
 globalThis.MediaRecorder=Recorder;
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){stopped=true;}}]})}}});
 const p=new PracticeRecorder({mode:'solo',transcribe:false,language:'en',onTurn(){},onStatus:s=>status.push(s),onAudio:async(blob,seq)=>records.push([seq,blob.size])});
 try{
  await p.start();for(let i=0;i<2160;i++)rec.ondataavailable({data:new Blob([new Uint8Array(32)])});
  p.pause();assert.equal(rec.state,'paused');p.resume();assert.equal(rec.state,'recording');
  const result=await p.stop();assert.equal(records.length,2161);assert.deepEqual(records.at(-1),[2160,4]);assert.ok(records.every((r,i)=>r[0]===i));assert.equal(p.session.chunks.length,0);assert.ok(stopped);assert.equal(result.pending,0);assert.ok(status.some(s=>s.phase==='paused'));
 }finally{globalThis.MediaRecorder=oldRecorder;globalThis.self=oldSelf;Object.defineProperty(globalThis,'navigator',{configurable:true,value:oldNavigator});}
});
