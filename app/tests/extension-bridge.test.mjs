import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const code=await readFile(new URL('../../extension/background.js',import.meta.url),'utf8');
test('external bridge requires exact workspace tab, origin and session; only allowed player controls reach source',async()=>{
 let connect;const commands=[],messages=[];const session={sourceTab:1,appTab:2,app:'https://lt.multape.workers.dev/',url:'https://example.test/video',title:'Original',token:'test-session',capture:false};
 const chrome={storage:{session:{get:async()=>({watchSession:session}),set:async()=>{}}},tabs:{sendMessage:async(id,m)=>{commands.push([id,m]);},onRemoved:{addListener(){}}},runtime:{sendMessage:async()=>({ok:true}),onMessage:{addListener(){}},onConnectExternal:{addListener:fn=>connect=fn}},action:{setBadgeText:async()=>{}}};
 vm.runInNewContext(code,{chrome,URL,setTimeout,clearTimeout,crypto});
 const makePort=(sender)=>{let onMessage,onDisconnect;return {sender,disconnected:false,onMessage:{addListener:fn=>onMessage=fn},onDisconnect:{addListener:fn=>onDisconnect=fn},postMessage:m=>messages.push(m),disconnect(){this.disconnected=true;onDisconnect?.();},send:m=>onMessage(m)};};
 for(const [sender,token] of [[{tab:{id:3},url:session.app},session.token],[{tab:{id:2},url:'https://other.example/'},session.token],[{tab:{id:2},url:session.app},'wrong']]){const p=makePort(sender);connect(p);await p.send({type:'HELLO',session:token});assert.ok(p.disconnected);}
 assert.equal(commands.length,0);const p=makePort({tab:{id:2},url:session.app});connect(p);await p.send({type:'HELLO',session:session.token});assert.ok(messages.some(m=>m.type==='CONNECTED'));commands.length=0;
 await p.send({type:'COMMAND',command:'readCookies'});await p.send({type:'COMMAND',command:'replay',start:1,end:3});assert.equal(commands.length,1);assert.equal(commands[0][0],1);assert.equal(commands[0][1].command,'replay');p.disconnect();
});

test('video-page validation accepts hosted clean demo URLs while rejecting workspace query/hash lookalikes',()=>{
 const chrome={storage:{session:{get:async()=>({}),set:async()=>{}}},tabs:{onRemoved:{addListener(){}}},runtime:{onMessage:{addListener(){}},onConnectExternal:{addListener(){}}}};
 const context=vm.createContext({chrome,URL,setTimeout,clearTimeout,crypto});vm.runInContext(code,context);
 for(const url of ['https://lt.multape.workers.dev/watch-demo','https://lt.multape.workers.dev/watch-demo.html','https://lt.multape.workers.dev/watch-demo/','http://127.0.0.1:8787/watch-demo.html?check=tail-stop','https://example.test/video'])assert.equal(context.isVideoPage(url),true,url);
 for(const url of ['https://lt.multape.workers.dev/#/watch','https://lt.multape.workers.dev/?next=/watch-demo.html','https://lt.multape.workers.dev/#/watch-demo.html','https://lt.multape.workers.dev/watch-demo/settings','http://127.0.0.1:8787/#/practice','chrome://extensions/','not a URL'])assert.equal(context.isVideoPage(url),false,url);
});
test('slow workspace startup buffers at most two audio segments and reports capture failure explicitly',async()=>{
 let onMessage,onConnect,saved;const forwarded=[],offscreen=[];
 const chrome={storage:{session:{get:async()=>({}),set:async value=>{saved=value.watchSession;}}},scripting:{executeScript:async()=>{}},tabCapture:{getMediaStreamId:async()=> 'stream'},offscreen:{createDocument:async()=>{}},tabs:{get:async()=>({id:1,url:'https://example.test/video'}),create:async()=>({id:2}),sendMessage:async(id,m)=>m.type==='PROBE'?{video:true,url:'https://example.test/video',title:'Original test'}:undefined,onRemoved:{addListener(){}}},runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,getContexts:async()=>[{}],sendMessage:async m=>{offscreen.push(m);return {ok:true};},onMessage:{addListener:fn=>onMessage=fn},onConnectExternal:{addListener:fn=>onConnect=fn}},action:{setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{}}};
 vm.runInNewContext(code,{chrome,URL,setTimeout,clearTimeout,crypto});
 const call=(m,url)=>new Promise(resolve=>onMessage(m,{url},resolve));
 await call({type:'CONNECT',tabId:1,app:'https://lt.multape.workers.dev/',audio:true},chrome.runtime.getURL('popup.html'));
 for(let i=0;i<3;i++)await call({type:'AUDIO',id:'audio-'+i,data:'test'},chrome.runtime.getURL('offscreen.html'));
 assert.equal(saved.capture,false);assert.match(saved.captureError,/连接超时/);
 let handler,disconnect;const port={sender:{tab:{id:2},url:saved.app},onMessage:{addListener:fn=>handler=fn},onDisconnect:{addListener:fn=>disconnect=fn},postMessage:m=>forwarded.push(m),disconnect:()=>disconnect?.()};
 onConnect(port);await handler({type:'HELLO',session:saved.token});
 assert.deepEqual(forwarded.filter(m=>m.type==='AUDIO').map(m=>m.id),['audio-0','audio-1']);
 assert.ok(forwarded.some(m=>m.type==='ERROR'&&/连接超时/.test(m.error)));
 await call({type:'CAPTURE_ERROR',error:'track ended'},chrome.runtime.getURL('offscreen.html'));
 assert.ok(forwarded.some(m=>m.type==='CAPTURE_STOPPED'));assert.ok(forwarded.some(m=>m.type==='ERROR'&&m.error==='track ended'));port.disconnect();
});
test('unacknowledged archive blocks are bounded and acknowledgements release backpressure',async()=>{
 let onMessage,onConnect;const forwarded=[];const session={sourceTab:1,appTab:2,app:'https://lt.multape.workers.dev/',token:'archive-test',capture:true};
 const chrome={storage:{session:{get:async()=>({watchSession:session}),set:async()=>{}}},tabs:{sendMessage:async()=>{},onRemoved:{addListener(){}}},runtime:{getURL:p=>'chrome-extension://test/'+p,sendMessage:async()=>({ok:true}),onMessage:{addListener:fn=>onMessage=fn},onConnectExternal:{addListener:fn=>onConnect=fn}},action:{setBadgeText:async()=>{}}};
 vm.runInNewContext(code,{chrome,URL,setTimeout,clearTimeout,crypto});
 let receive,disconnect;const port={sender:{tab:{id:2},url:session.app},onMessage:{addListener:fn=>receive=fn},onDisconnect:{addListener:fn=>disconnect=fn},postMessage:m=>forwarded.push(m),disconnect:()=>disconnect?.()};onConnect(port);await receive({type:'HELLO',session:session.token});
 const block=id=>new Promise(resolve=>onMessage({type:'RECORD_AUDIO',id,data:'wav'},{url:chrome.runtime.getURL('offscreen.html')},resolve));
 for(let i=0;i<8;i++)await block('b'+i);assert.equal(session.capture,true);
 await receive({type:'RECORD_SAVED',id:'b0'});await block('b8');assert.equal(session.capture,true);
 await block('b9');assert.equal(session.capture,false);assert.equal(forwarded.filter(x=>x.type==='RECORD_AUDIO').length,9);assert.ok(forwarded.some(x=>x.type==='ERROR'&&/保存积压/.test(x.error)));port.disconnect();
});

test('overlay preferences and word messages only pass from the connected video frame, and replies are bounded',async()=>{
 let receive,connect;const messages=[],source=[];
 const session={sourceTab:1,appTab:2,app:'https://lt.multape.workers.dev/',token:'overlay-session',capture:false};
 const chrome={storage:{session:{get:async()=>({watchSession:session}),set:async()=>{}}},tabs:{sendMessage:async(id,m)=>source.push([id,m]),onRemoved:{addListener(){}}},runtime:{getURL:p=>'chrome-extension://test/'+p,sendMessage:async()=>({ok:true}),onMessage:{addListener:fn=>receive=fn},onConnectExternal:{addListener:fn=>connect=fn}},action:{setBadgeText:async()=>{}}};
 vm.runInNewContext(code,{chrome,URL,setTimeout,clearTimeout,crypto});
 let send,disconnect;const port={sender:{tab:{id:2},url:session.app},onMessage:{addListener:fn=>send=fn},onDisconnect:{addListener:fn=>disconnect=fn},postMessage:m=>messages.push(m),disconnect:()=>disconnect?.()};
 connect(port);await send({type:'HELLO',session:session.token});messages.length=0;source.length=0;
 const call=(m,sender)=>new Promise(resolve=>receive(m,sender,resolve));
 const m={type:'FAVORITE_WORD',cueId:'c',word:'les amis',gloss:'朋友们'};
 await call(m,{tab:{id:3},frameId:0});await call(m,{tab:{id:1},frameId:1});assert.equal(messages.length,0);
 await call(m,{tab:{id:1},frameId:0});assert.equal(messages[0].word,'les amis');
 await call({type:'OVERLAY_SETTINGS',settings:{language:'fr',captionOpacity:0,apiKey:'never-forward'}},{tab:{id:1},frameId:0});
 assert.equal(messages[1].settings.language,'fr');assert.equal(messages[1].settings.apiKey,undefined);
 await send({type:'OVERLAY_RESULT',requestId:'1',gloss:'x'.repeat(3000),saved:true});
 assert.equal(source[0][0],1);assert.equal(source[0][1].gloss.length,2000);port.disconnect();
});
