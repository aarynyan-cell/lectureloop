// AI 任务（服务端）：提示词、Schema 与校验在共享模块 public/js/lib/ai-tasks.js，这里只负责用服务端密钥调用 Claude。
// 浏览器只能调用这几个固定任务，不能透传任意 prompt。
import { askJson, MODEL, FAST_MODEL, AiError } from './claude.js';
import { watchTask, sanitizeWatch } from '../public/js/lib/watch-core.js';
import { translateWatch } from '../public/js/lib/watch-translation.js';
import { practiceTask, sanitizePractice } from '../public/js/lib/practice-core.js';

export async function generatePractice(p) {
  const { data, model } = await askJson({ model: MODEL(), ...practiceTask(p) });
  return { model, report: sanitizePractice(data, p.cues) };
}

export async function generateWatch(p) {
  if (p.mode === 'translate') return translateWatch(p, async task => (await askJson({ model: FAST_MODEL(), ...watchTask(task) })).data);
  const { data } = await askJson({ model: MODEL(), ...watchTask(p) });
  return sanitizeWatch(data, p.mode, p.items);
}
import { notesTask, sanitizeNotes, languageTask, sanitizeLanguage, glossaryTask, sanitizeGlossary, recapTask, sanitizeRecap } from '../public/js/lib/ai-tasks.js';

export async function generateNotes(p) {
  const { data, model, usage } = await askJson({ model: MODEL(), ...notesTask(p) });
  return { model, usage, notes: sanitizeNotes(data, p.cues.length) };
}

export async function generateLanguage(p) {
  const { data, model, usage } = await askJson({ model: MODEL(), ...languageTask(p) });
  return { model, usage, language: sanitizeLanguage(data, p.cues) };
}

export async function generateGlossary(p) {
  const { data, model } = await askJson({ model: MODEL(), ...glossaryTask(p) });
  return { model, terms: sanitizeGlossary(data, p.existing || []) };
}

export async function generateRecap(p) {
  const { data, model } = await askJson({ model: MODEL(), ...recapTask(p) });
  const recap = sanitizeRecap(data, p.cues[0].i, p.cues.at(-1).i);
  if (!recap) throw new AiError('bad_json', '模型没有返回有效的讲解', 502);
  return { model, recap };
}

export { sanitizeNotes, sanitizeLanguage };
