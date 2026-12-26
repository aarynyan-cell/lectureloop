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
