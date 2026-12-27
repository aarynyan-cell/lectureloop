import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const code=await readFile(new URL('../../extension/content.js',import.meta.url),'utf8');
function harness(){
  let listener,tick;const sent=[];
  const node=()=>({children:[],style:{},dataset:{},append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}},remove(){this.removed=true;},attachShadow(){return this.shadow=node();},getElementById(id){for(const c of this.children){if(c.id===id)return c;const x=c.getElementById?.(id);if(x)return x;}}});
  const root=node();
  const video={currentTime:0,duration:100,playbackRate:1,paused:false,seeking:false,isConnected:true,clientWidth:800,clientHeight:450,textTracks:[],getBoundingClientRect:()=>({width:800,height:450,left:0,bottom:450}),pause(){this.paused=true;},async play(){this.paused=false;}};
  const chrome={runtime:{id:'test',sendMessage:async m=>sent.push(m),onMessage:{addListener:fn=>listener=fn}}};
  vm.runInNewContext(code,{chrome,document:{title:'Original test',documentElement:root,createElement:node,querySelectorAll:()=>[video]},location:{href:'https://example.test/video'},HTMLVideoElement:class{},setInterval:fn=>{tick=fn;return 1;},clearInterval(){}});
  const call=m=>listener(m,{id:'test'},()=>{});
  return {video,sent,root,chrome,call,tick:()=>tick(),overlay:()=>root.children.filter(n=>!n.removed).at(-1)};
}
test('video overlay displays delayed live ASR and updates its translation, without showing old lines after a seek',()=>{
  const h=harness();h.call({type:'ATTACH'});
  const cues=[{id:'a',source:'asr',start:1,end:3,text:'A useful sentence.',translation:''}];
  for(let t=1;t<=8;t++){h.video.currentTime=t;h.tick();}
  h.call({type:'CAPTIONS',live:true,since:0,cues});h.tick();
  assert.equal(h.overlay().style.display,'block');assert.equal(h.overlay().shadow.getElementById('original').textContent,'A useful sentence.');
  assert.match(h.overlay().shadow.getElementById('status').textContent,/最近识别/);
  h.call({type:'CAPTIONS',live:true,since:0,cues:[{...cues[0],translation:'一句有用的话。'}]});h.tick();assert.equal(h.overlay().shadow.getElementById('translation').textContent,'一句有用的话。');
  h.video.currentTime=70;h.tick();assert.equal(h.overlay().style.display,'none');
  h.video.currentTime=2;h.tick();assert.equal(h.overlay().shadow.getElementById('status').textContent,'');
});
test('overlay keeps timed captions exact and supports replay and all workspace speed choices',()=>{
  const h=harness();h.call({type:'ATTACH'});
  h.call({type:'CAPTIONS',live:false,cues:[{id:'a',start:1,end:3,text:'Original line'}]});
  h.video.currentTime=4;h.tick();assert.equal(h.overlay().style.display,'none');
  for(const value of [.5,.75,1,1.25,1.5,2]){h.call({type:'COMMAND',command:'rate',value});assert.equal(h.video.playbackRate,value);}
  h.call({type:'COMMAND',command:'replay',start:1,end:3});assert.equal(h.video.currentTime,1);assert.equal(h.video.paused,false);
  h.video.currentTime=3.1;h.tick();assert.equal(h.video.paused,true);
  h.call({type:'DETACH'});h.call({type:'ATTACH'});h.call({type:'CAPTIONS',live:false,cues:[{id:'a',start:1,end:3,text:'Original line'}]});h.video.currentTime=2;h.tick();assert.equal(h.overlay().shadow.getElementById('original').textContent,'Original line');
});
test('a stale video script removes its overlay after extension reload or synchronous messaging failure',async()=>{
 for(const missing of [true,false]){
  const h=harness();h.call({type:'ATTACH'});assert.ok(h.overlay());
  if(missing)h.chrome.runtime=undefined;else h.chrome.runtime.sendMessage=()=>{throw new Error('Extension context invalidated');};
  assert.doesNotThrow(()=>h.tick());assert.equal(h.overlay(),undefined);
 }
 const h=harness();h.call({type:'ATTACH'});h.chrome.runtime.sendMessage=async()=>{throw new Error('No receiving end');};h.tick();await new Promise(r=>setImmediate(r));assert.equal(h.overlay(),undefined);
});
test('reconnecting from an old saved position cannot hide new live captions before that position',()=>{
 const h=harness();h.video.currentTime=10;h.call({type:'ATTACH'});
 h.call({type:'CAPTIONS',live:true,since:420,cues:[]});
 for(let t=11;t<=18;t++){h.video.currentTime=t;h.tick();}
 h.call({type:'CAPTIONS',live:true,since:10,cues:[{id:'fresh',source:'asr',start:11,end:14,text:'New speech.',translation:'新的语音。'}]});h.tick();
 assert.equal(h.overlay().style.display,'block');assert.equal(h.overlay().shadow.getElementById('original').textContent,'New speech.');
 h.video.currentTime=60;h.tick();
 h.call({type:'CAPTIONS',live:true,since:10,cues:[{id:'fresh',source:'asr',start:11,end:14,text:'New speech.'}]});h.tick();
 assert.equal(h.overlay().style.display,'none','an older workspace message cannot undo a real forward seek');
});
test('video captions gain speaker labels without delaying or replacing bilingual text',()=>{
 const h=harness();h.call({type:'ATTACH'});h.video.currentTime=2;
 const cue={id:'a',start:1,end:3,text:'Original line',translation:'原句'};
 h.call({type:'CAPTIONS',cues:[cue]});h.tick();assert.equal(h.overlay().shadow.getElementById('original').textContent,'Original line');
 h.call({type:'CAPTIONS',cues:[{...cue,speaker:'A · Teacher'}]});h.tick();assert.equal(h.overlay().shadow.getElementById('original').textContent,'A · Teacher · Original line');assert.equal(h.overlay().shadow.getElementById('translation').textContent,'原句');
});
test('replay survives its own asynchronous seek but a later manual seek cancels it',()=>{
 const h=harness();h.call({type:'ATTACH'});
 h.call({type:'COMMAND',command:'replay',start:10,end:13});
 h.video.seeking=true;h.tick();h.tick();
 h.video.seeking=false;h.video.currentTime=10.2;h.tick();
 h.video.currentTime=13.1;h.tick();assert.equal(h.video.paused,true,'slow replay seek must not cancel the sentence endpoint');
 h.call({type:'COMMAND',command:'replay',start:10,end:13});
 h.video.seeking=true;h.tick();h.video.seeking=false;h.tick();
 h.video.currentTime=11;h.video.seeking=true;h.tick();
 h.video.seeking=false;h.video.currentTime=14;h.tick();assert.equal(h.video.paused,false,'manual seeking cancels replay');
});
