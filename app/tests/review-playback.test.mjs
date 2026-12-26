import test from 'node:test';
import assert from 'node:assert/strict';
import { replayTarget, replayTick } from '../public/js/lib/review-playback.js';
import { resolveGloss } from '../public/js/lib/gloss-result.js';

test('native replay overshoot settles inside the requested line once, and native resume releases it',()=>{
 const episode={offset:2,cues:[{id:'one',start:39.4,end:43.7},{id:'two',start:43.7,end:46.5}]};
 const target=replayTarget(episode.cues[0],episode);
 assert.equal(target.start,41.4);assert.equal(target.end,45.7);
 const running={time:42,paused:false,rate:1};assert.deepEqual(replayTick(target,running),{player:running});
 const ended=replayTick(target,{time:45.83,paused:true,rate:1});
 assert.ok(ended.seek<45.7 && ended.seek>45.6);assert.equal(ended.player.time,ended.seek);
 assert.equal(replayTick(target,{time:ended.seek,paused:true}).seek,undefined,'no seek loop');
 assert.equal(replayTick(target,{time:ended.seek,paused:false}).clear,true);
});
test('pausing to look up a word does not move playback, and an external seek cancels replay',()=>{
 const e={offset:10,cues:[{id:'asr',source:'asr',start:100,end:104}]},target=replayTarget(e.cues[0],e);
 assert.equal(target.start,100,'ASR uses media time, not imported subtitle offset');
 assert.deepEqual(replayTick(target,{time:102,paused:true}),{player:{time:102,paused:true}});
 assert.equal(replayTick(target,{time:7000,paused:true,seeking:true}).clear,true);
});
test('word glosses reject source copies, retry only failed items once, and keep valid definitions',async()=>{
 const calls=[],items=[{i:0,t:'misty'},{i:1,t:'humide'}];
 const result=await resolveGloss({items},async p=>{calls.push(p);return calls.length===1?{glosses:[{i:0,meaning:'misty'},{i:1,meaning:'潮湿的'}]}:{glosses:[{i:0,meaning:'雾蒙蒙的'}]};});
 assert.deepEqual(result,[{i:0,t:'雾蒙蒙的'},{i:1,t:'潮湿的'}]);
 assert.deepEqual(calls[1].items,[items[0]]);assert.equal(calls[1].retry,true);
 let attempts=0;await assert.rejects(resolveGloss({items},async()=>{attempts++;return {glosses:[{i:0,meaning:'misty'}]};}),/有效中文/);assert.equal(attempts,2);
 const ctl=new AbortController();ctl.abort(new Error('cancelled'));
 await assert.rejects(resolveGloss({items},()=>assert.fail('cancelled request'),{signal:ctl.signal}),/cancelled/);
});

test('local replay ignores the old paused endpoint emitted before its seek and play',()=>{
 const episode={cues:[{id:'one',start:39.4,end:43.7},{id:'two',start:43.7,end:46.5}]};
 const target=replayTarget(episode.cues[0],episode);
 assert.equal(replayTick(target,{time:43.68,paused:true}).seek,undefined);
 assert.equal(target.held,false);
 assert.equal(replayTick(target,{time:39.4,paused:true}).clear,undefined);
 replayTick(target,{time:39.45,paused:false});
 assert.equal(target.started,true);
 assert.ok(replayTick(target,{time:43.73,paused:true}).seek<43.7);
});
