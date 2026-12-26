import test from 'node:test';
import assert from 'node:assert/strict';
import { parseConversation, practiceMetrics, practicePacket, sanitizePractice, practiceProgress } from '../public/js/lib/practice-core.js';
import { splitCues, runLongTask } from '../public/js/lib/long-task.js';
import { claimRecording, releaseRecording } from '../public/js/lib/recording-lock.js';

test('conversation imports preserve roles, Unicode, timestamps and long turns without truncation', () => {
  const turns=parseConversation('[01:12] **我**: Ça marche.\n続けて説明します。\nAI: Could you explain why?\n我: It makes sense.');
  assert.deepEqual(turns.map(t=>t.role),['self','partner','self']);
  assert.equal(turns[0].start,72);assert.match(turns[0].text,/続けて/);
  assert.equal(parseConversation('unlabelled words')[0].role,'unknown');
  assert.equal(parseConversation('{"messages":[{"role":"user","content":"Bonjour"},{"role":"assistant","content":"Salut"}]}')[0].role,'self');
  const text='long sentence '.repeat(1300), large=parseConversation(JSON.stringify([{role:'user',text}]));
  assert.equal(large.map(t=>t.text).join('').replace(/\s/g,''),text.replace(/\s/g,''));
  assert.ok(large.every(t=>t.text.length<=4000));
  assert.throws(()=>parseConversation('x'.repeat(2*1024*1024+1)),/2 MB/);
  assert.throws(()=>parseConversation(Array.from({length:6001},()=> '我: hi').join('\n')),/6,000/);
});
test('only learner speech contributes to target reuse; no substring, partner or unknown credit',()=>{
  const turns=parseConversation('我: It makes sense. Could we break it down?\nAI: We can work out a plan.\nunknown: work out\n我: I went to a theatre.');
  const m=practiceMetrics({turns,targets:['make','makes sense','work out','the','']});
  assert.equal(m.selfTurns,2);assert.equal(m.partnerTurns,1);assert.equal(m.unknownTurns,1);
  assert.equal(m.questionTurns,1);assert.equal(m.usedTargets,1);assert.equal(m.targets[1].turns[0],'t0');
});
test('short and detailed external AI packets are explicit, bounded to selected materials and role labelled',()=>{
 const material={cues:Array.from({length:12},(_,i)=>({text:'original line '+i}))};
 const short=practicePacket({material,targets:['break it down'],language:'en'}),full=practicePacket({material,detail:true});
 assert.ok(short.includes('8/12'));assert.ok(!short.includes('original line 11'));assert.ok(full.includes('original line 11'));
 assert.match(short,/一次只问一个问题/);assert.match(full,/不评价发音/);assert.match(short,/英语/);
});
test('report evidence rejects invented quotes and partner attribution',()=>{
 const cues=[{i:0,t:'PARTNER|I love it.'},{i:1,t:'SELF|Could you give me a hand?'}];
 const r=sanitizePractice({summary:'观察',feedback:[{cue:0,quote:'I love it.',kind:'strength'},{cue:1,quote:'I hates it',kind:'grammar'},{cue:99,quote:'x'},{cue:1,quote:'give me a hand',kind:'strength',revision:'give me a hand',reason:'自然的请求'}],nextSteps:['再提一个问题']},cues);
 assert.equal(r.feedback.length,1);assert.equal(r.feedback[0].cue,1);
});
test('3-hour practice text splits, preserves speaker labels under recursive provider limits and resumes checkpoints',async()=>{
 const cues=Array.from({length:540},(_,i)=>({i,t:(i%2?'SELF|':'PARTNER|')+'Could we break it down? '.repeat(35)}));
 const chunks=splitCues(cues,3500,true);assert.ok(chunks.length>100);
 assert.ok(chunks.flat().every(c=>/^(SELF|PARTNER)\|/.test(c.t)));
 const storage=new Map(),cache={get:async k=>storage.get(k),put:async(k,v)=>storage.set(k,v)};
 let calls=0;const ac=new AbortController();
 const runChunk=async p=>{calls++;assert.ok(p.cues.every(c=>/^(SELF|PARTNER)\|/.test(c.t)));if(p.cues.reduce((n,c)=>n+c.t.length,0)>700)throw Object.assign(new Error('limited'),{code:'input_too_large'});const c=p.cues.find(c=>c.t.startsWith('SELF|'));return {model:'test',report:{summary:'segment',feedback:c?[{cue:c.i,kind:'strength',quote:c.t.slice(5,25),revision:'',reason:'evidence'}]:[],nextSteps:[]}};};
 const options={cache,identity:'test',jobId:'three-hours',maxChars:3500,runChunk};
 await assert.rejects(runLongTask('practice',{cues},{...options,signal:ac.signal,onProgress:async p=>{if(p.done>=3)ac.abort();}}),/暂停/);
 const firstCalls=calls;const r=await runLongTask('practice',{cues},options);assert.ok(calls>firstCalls);assert.ok(r.report.feedback.length>200);assert.ok(r.report.feedback.every(f=>f.cue%2===1&&cues[f.cue].t.includes(f.quote)));
 const done=calls;await runLongTask('practice',{cues},options);assert.equal(calls,done,'completed segments are not billed again');
});
test('progress reflects activity evidence; empty/partner-only sessions cannot unlock achievements',()=>{
 const now=Date.now(),base={createdAt:now,material:{id:'watch:one'},targets:['hello'],duration:600};
 const empty=practiceProgress([{...base,turns:parseConversation('AI: hello?')}],now);assert.equal(empty.totals.sessions,0);
 const one={...base,turns:parseConversation('我: hello?')};const p=practiceProgress([one,{...one,createdAt:now-86400000}],now);
 assert.equal(p.totals.days,2);assert.equal(p.totals.expressions,1);assert.equal(p.totals.repeated,1);assert.equal(p.totals.minutes,20);assert.equal(p.achievements.filter(a=>a.earned).length,2);
});
test('classroom and practice cannot simultaneously own microphone capture',()=>{
 claimRecording('classroom');assert.throws(()=>claimRecording('practice'),/先结束/);releaseRecording('practice');assert.throws(()=>claimRecording('practice'),/先结束/);releaseRecording('classroom');claimRecording('practice');releaseRecording('practice');
});
