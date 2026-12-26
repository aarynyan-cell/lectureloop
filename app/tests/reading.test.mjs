import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, groupWords, lookupText, wordFavorite, upsertWord, previousSeenCue } from '../public/js/lib/reading.js';
import { glossTask } from '../public/js/lib/ai-tasks.js';
import { mediaStart } from '../public/js/lib/watch-core.js';

test('MulTape words preserve punctuation, elisions, French inversion and repeated occurrences', () => {
  const text = "Comment allez-vous ? Va-t-il lire aujourd’hui, peut-être ?\nWe read, then read again.";
  const tokens = tokenize(text);
  assert.equal(tokens.map(t=>t.text).join(''), text);
  assert.equal(groupWords(tokens).flat().map(t=>t.text).join(''), text);
  assert.ok(tokens.some(t=>t.text==='-vous' && lookupText(t)==='vous'));
  assert.ok(tokens.some(t=>t.text==='-t-il' && lookupText(t)==='il'));
  assert.ok(tokens.some(t=>t.text==='aujourd’hui' && t.word));
  assert.ok(tokens.some(t=>t.text==='peut-être' && t.word));
  assert.deepEqual(tokens.filter(t=>t.text==='read').map(t=>t.occurrence), [0,1]);
});
test('word updates preserve the saved source and do not toggle or overwrite sentence favorites', () => {
  const cue={id:'s4',text:'We take turns asking questions.',start:45};
  const word=wordFavorite('turns',cue,'轮次'), sentence={id:'turn:s4',text:cue.text};
  const saved=upsertWord([sentence],word);
  const updated=upsertWord(saved,wordFavorite('TURNS',{...cue,id:'s5',text:'Later line'},'轮流'));
  assert.equal(updated.length,2); assert.deepEqual(updated[0],sentence);
  assert.equal(updated[1].cueId,'s4'); assert.equal(updated[1].quote,cue.text);assert.equal(updated[1].gloss,'轮流');
});
test('pinned review keeps the last seen line during gaps, respects offsets and never previews skipped or future lines', () => {
  const cues=[{id:'one',start:1,end:3},{id:'skipped',start:5,end:7},{id:'future',start:12,end:14}];
  const e={cues,offset:2,seen:{one:true,future:true}};
  assert.equal(previousSeenCue(e,2,mediaStart),undefined);
  assert.equal(previousSeenCue(e,11,mediaStart).id,'one');
  assert.equal(previousSeenCue(e,14,mediaStart).id,'future');
  assert.equal(previousSeenCue(e,4,mediaStart).id,'one');
});
test('contextual word definitions support French and explicitly exclude plot knowledge', () => {
  const task=glossTask({source:'fr',items:[{i:0,t:'tour'}],context:['À ton tour de parler.']});
  assert.match(task.system,/Source language: fr/);assert.match(task.system,/Never use outside story knowledge/);
  assert.match(task.user,/À ton tour/);assert.ok(!task.system.includes('given in English'));
});
