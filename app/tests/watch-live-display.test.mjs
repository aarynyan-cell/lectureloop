import test from 'node:test';
import assert from 'node:assert/strict';
import { displayCues } from '../public/js/lib/watch-core.js';
import { translateWatch, needsWatchTranslation } from '../public/js/lib/watch-translation.js';

const episode = { cues: [{id:'a',source:'asr',start:1,end:3,text:'Earlier'}, {id:'b',source:'asr',start:7,end:9,text:'Latest'}, {id:'c',source:'asr',start:20,end:22,text:'Future'}], seen:{a:true,b:true,c:true}, offset:0 };
test('live captions show delayed speech, but replay, seeks and stale speech keep honest timing', () => {
  assert.equal(displayCues(episode,{time:14,rate:1},{live:true}).cues[0].id,'b');
  assert.equal(displayCues(episode,{time:14,rate:1},{live:true}).delayed,true);
  assert.equal(displayCues(episode,{time:8,rate:1},{live:true}).delayed,false);
  assert.equal(displayCues(episode,{time:14},{live:false}).cues.length,0);
  assert.equal(displayCues(episode,{time:14,seeking:true},{live:true}).cues.length,0);
  assert.equal(displayCues(episode,{time:14},{live:true,since:12}).cues.length,0);
  assert.equal(displayCues(episode,{time:90},{live:true}).cues.length,0);
  const imported={...episode,cues:episode.cues.map(({source,...c})=>c),offset:2};
  assert.equal(displayCues(imported,{time:10},{live:true}).cues[0].id,'b');
  assert.equal(displayCues(imported,{time:14},{live:true}).cues.length,0);
});

const p = { mode:'translate', source:'en', target:'zh', items:[{i:0,t:'Here is my lunch.'},{i:1,t:'This tastes really good.'},{i:2,t:'See you next time.'}], context:[] };
test('cached ASR source copies are repairable while imported translations and valid Chinese remain untouched', () => {
  const c = { source:'asr',text:'Here is my lunch.',tr:{zh:'Here is my lunch.'} };
  assert.equal(needsWatchTranslation(c,'zh'),true);
  assert.equal(needsWatchTranslation({...c,source:undefined},'zh'),false);
  assert.equal(needsWatchTranslation({...c,tr:{zh:'这是我的午餐。'}},'zh'),false);
  assert.equal(needsWatchTranslation({...c,text:'Yes.',tr:{zh:'Yes.'}},'zh'),false);
  assert.equal(c.tr.zh,c.text,'previous cached text is retained until a successful replacement');
});
test('translation saves valid rows and retries only missing or copied English once', async () => {
  const requests=[],progress=[];
  const result=await translateWatch(p,async task=>{requests.push(task.items.map(x=>x.i));return requests.length===1 ? {translations:[{i:0,t:'这是我的午餐。'},{i:1,t:p.items[1].t}]} : {translations:[{i:1,t:'这真的很好吃。'},{i:2,t:'下次见。'}]};},{onPartial:r=>progress.push(r.translations.map(x=>x.i))});
  assert.deepEqual(requests,[[0,1,2],[1,2]]);assert.deepEqual(progress,[[0],[1,2]]);
  assert.deepEqual(result.missing,[]);assert.deepEqual(result.translations.map(x=>x.i),[0,1,2]);
});
test('malformed translations stop after one repair, duplicates stay missing and transport errors are not retried here', async()=>{
  let calls=0;
  const result=await translateWatch(p,async()=>{calls++;return {translations:[{i:0,t:'重复一'},{i:0,t:'重复二'},{i:2,t:'下次见'}]};});
  assert.equal(calls,2);assert.deepEqual(result.missing,[0,1]);assert.deepEqual(result.translations,[{i:2,t:'下次见'}]);
  calls=0;await assert.rejects(translateWatch(p,async()=>{calls++;throw Object.assign(new Error('quota'),{code:'quota'});}),/quota/);assert.equal(calls,1);
});
test('cancellation never saves late translations and successful partial rows survive later failures',async()=>{
  const ctl=new AbortController();let writes=0;
  await assert.rejects(translateWatch(p,async()=>{ctl.abort(new Error('cancel'));return {translations:[{i:0,t:'午餐'}]};},{signal:ctl.signal,onPartial:()=>writes++}),/cancel/);assert.equal(writes,0);
  let calls=0;const saved=[];
  await assert.rejects(translateWatch(p,async()=>{if(calls++)throw new Error('offline');return {translations:[{i:0,t:'午餐'}]};},{onPartial:r=>saved.push(...r.translations)}),/offline/);assert.deepEqual(saved,[{i:0,t:'午餐'}]);
});
