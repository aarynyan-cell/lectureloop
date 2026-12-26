// Opt in with LECTURELOOP_TEST_OLLAMA_MODEL=qwen3:4b npm test.
// Uses only the installed local model and original dialogue fixtures; no cloud fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askOllama } from '../public/js/lib/ollama.js';
import { watchTask } from '../public/js/lib/watch-core.js';
import { translateWatch } from '../public/js/lib/watch-translation.js';

const model = process.env.LECTURELOOP_TEST_OLLAMA_MODEL;
test('local watch translation translates mixed English/French rather than copying source JSON', { skip: !model, timeout: 120000 }, async () => {
  const items = [
    'I would like to practice this sentence again.',
    'Nous allons au marché après le déjeuner.',
    'My accent is French, but this sentence is in English.',
    'Because I was thinking about',
  ].map((t, i) => ({ i, t }));
  const r = await translateWatch({ mode: 'translate', source: 'auto', target: 'zh', items, context: [] }, async p => (await askOllama({ model }, watchTask(p))).data);
  assert.deepEqual(r.missing, []);
  assert.equal(r.translations.length, items.length);
  for (const row of r.translations) {
    assert.match(row.t, /\p{Script=Han}/u);
    assert.notEqual(row.t, items[row.i].t);
  }
});
