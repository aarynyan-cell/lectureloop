import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location={hash:'#/practice'};
const {db,openDb,exportAll}=await import('../public/js/db.js');
const {practice,practiceState}=await import('../public/js/lib/practice.js');
await openDb();
test('watch-to-practice exports only watched material and preserves sessions, role edits and explicit favorites',async()=>{
 await db.put('kv',{key:'watch:episode:w_original',value:{id:'w_original',title:'Original scene',language:'en',cues:[{id:'a',text:'Seen line'},{id:'b',text:'Unwatched future'}],seen:{a:true}}});
 const material=await practice.source('watch','w_original');assert.deepEqual(material.cues.map(c=>c.text),['Seen line']);
 const s=await practice.create({material,targets:['seen']});await practice.import('AI: Seen line\n我: I have seen it.');
 await practice.favorite({id:'turn:t1',text:'I have seen it.'});assert.equal(practiceState().session.favorites.length,1);
 await practice.update({report:{summary:'old'},job:{state:'done'}});await practice.update({turns:practiceState().session.turns.map(t=>({...t,text:t.text+' Again.'}))});assert.equal(practiceState().session.report,null);
 const restored=await import('../public/js/lib/practice.js?restored');await restored.practice.load();assert.equal(restored.practiceState().session.id,s.id);assert.equal(restored.practiceState().session.favorites[0].text,'I have seen it.');
 const backup=await exportAll();assert.ok(backup.kv.some(x=>x.key==='practice:session:'+s.id));assert.equal((await db.get('kv','watch:episode:w_original')).value.cues.length,2);
});
