import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location={hash:'#/materials'};
const {searchMaterials}=await import('../public/js/lib/series.js');
test('library search matches accents and translations, returning exact timed cues without watch spoilers',()=>{
 const materials=[{id:'fr',mode:'classroom',title:'Conversation',record:{},cues:[{id:'c',start:95,end:100,text:'Un café très agréable',tr:{zh:'一次愉快的聊天'}}]},{id:'watch',mode:'watch',title:'Vidéo',record:{seen:{seen:true}},cues:[{id:'seen',start:5,text:'Le café est prêt'},{id:'future',start:100,text:'café secret'}]}];
 assert.equal(searchMaterials(materials,'cafe').length,2);assert.equal(searchMaterials(materials,'愉快')[0].cue.start,95);assert.equal(searchMaterials(materials,'secret').length,0);assert.equal(searchMaterials(materials,'video')[0].title,true);assert.equal(searchMaterials(materials,'cafe',{limit:1}).length,1);
});
