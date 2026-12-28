import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveQueue } from '../public/js/lib/live-queue.js';
import { WatchASR } from '../public/js/lib/watch-asr.js';
import { captionWindow,overlaySettings,overlayWord } from '../public/js/lib/watch-overlay.js';
import { reprocessRecording } from '../public/js/lib/watch-reprocess.js';
import { transcribeAudio } from '../public/js/lib/whisper.js';
import { mergeTimedCues } from '../public/js/lib/watch-core.js';
const job={id:'test',start:0,seconds:12,rate:1,data:btoa('audio')};
test('Whisper auto detection sends no English instruction or forced language to transcriptions',async()=>{
 let request;
 await transcribeAudio({key:'test',language:'',prompt:'',blob:new Blob(['audio']),fetchImpl:async(url,init)=>{request={url,init};return new Response(JSON.stringify({language:'french',text:'Bonjour',words:[{word:'Bonjour',start:0,end:1}]}));}});
 assert.match(request.url,/\/audio\/transcriptions$/);assert.equal(request.init.body.has('language'),false);assert.equal(request.init.body.has('prompt'),false);
});
test('explicit language correction cancels the in-flight profile and reprocesses queued audio',async()=>{
 const requests=[],out=[];let finish;
 const q=new WatchASR({config:()=>({language:'auto'}),onCues:c=>out.push(c),transcribe:async req=>{
  requests.push(req);if(requests.length===1)return new Promise(r=>finish=r);
  return {language:'fr',words:[{w:'Bonjour.',s:0,e:1}],segments:[]};
 }});
 q.add(job);q.add({...job,id:'second',start:12});q.setLanguage('fr');
 assert.equal(requests[0].signal.aborted,true);
 finish({language:'en',words:[{w:'Hello.',s:0,e:1}],segments:[]});await q.idle();
 assert.deepEqual(requests.map(r=>r.language),['','fr','fr']);assert.deepEqual(out.map(c=>c[0].text),['Bonjour.','Bonjour.']);q.close();
});
test('unchanged subtitle ticks cannot repeatedly queue or notify an in-flight translation',async()=>{
 let complete,text='Bonjour.',updates=0,calls=0;
 const q=new LiveQueue({batchMs:100000,text:()=>text,onChange:()=>updates++,process:async()=>{calls++;await new Promise(r=>complete=r);}});
 q.add('c');for(let i=0;i<1000;i++)q.add('c');assert.equal(updates,1);
 const running=q.flush();for(let i=0;i<1000;i++)q.add('c');assert.equal(updates,1);assert.equal(q.pending.size,0);
 text='Bonjour les amis.';q.add('c');assert.equal(q.pending.size,1,'changed source text still needs another translation');
 complete();await running;assert.equal(calls,1);q.close();
});
test('three-hour captions only cross the bridge in a bounded nearby time window',()=>{
 const cues=Array.from({length:10800},(_,i)=>({id:String(i),start:i,end:i+1,text:'Bonjour.'}));
 const nearby=captionWindow(cues,5400,c=>c.start,c=>c.end);
 assert.ok(nearby.length<160);assert.ok(nearby.some(c=>c.start===5400));
 assert.equal(mergeTimedCues(cues,[cues[3]]),cues,'duplicate native cues preserve array identity');
 assert.deepEqual(overlaySettings({captionOpacity:0,captionDisplay:'translation',language:'fr',target:'zh',secret:'no'}),{captionOpacity:0,captionDisplay:'translation',language:'fr',target:'zh'});
 assert.deepEqual(overlaySettings({captionOpacity:NaN,language:'bad',target:'bad'}),{});
 assert.equal(overlayWord({text:'Bonjour les amis.'},'les amis'),'les amis');assert.throws(()=>overlayWord({text:'Bonjour.'},'unrelated'));
});
test('saved recording retranscription is sequential, resumable and checks cancellation before the next read',async()=>{
 const read=[],jobs=[],progress=[];let entered,finish;
 const ctl=new AbortController();let busy=false;
 const segments=Array.from({length:900},(_,i)=>({key:String(i),start:i*12,seconds:12,rate:1}));
 const task=reprocessRecording({segments,next:5,signal:ctl.signal,readAudio:async key=>{assert.equal(busy,false);read.push(key);return {blob:new Blob(['audio'])};},queue:{add:j=>{busy=true;jobs.push(j);},idle:()=>new Promise(r=>{finish=()=>{busy=false;r();};entered?.();})},onProgress:async i=>{progress.push(i);ctl.abort();}});
 await new Promise(r=>{entered=r;if(finish)r();});assert.deepEqual(read,['5']);assert.equal(jobs[0].start,60);finish();
 await assert.rejects(task,{name:'AbortError'});assert.deepEqual(progress,[6]);assert.deepEqual(read,['5']);
});

test('saved retranscription preserves provider errors and never advances a rejected audio job',async()=>{
 const segments=[{key:'one',start:0,seconds:1,rate:1}],ctl=new AbortController();let progress=0;
 const args={segments,signal:ctl.signal,readAudio:async()=>({blob:new Blob(['audio'])}),onProgress:()=>progress++};
 const q=new WatchASR({config:()=>({language:'auto'}),onCues(){},transcribe:async()=>{throw Object.assign(new Error('Groq quota exhausted (429)'),{fatal:true});}});
 await assert.rejects(reprocessRecording({...args,queue:q}),/Groq quota exhausted \(429\)/);
 assert.equal(q.lastError,'Groq quota exhausted (429)');assert.equal(progress,0);q.close();
 await assert.rejects(reprocessRecording({...args,queue:{add:()=>false}}),/无法加入/);assert.equal(progress,0);
});
