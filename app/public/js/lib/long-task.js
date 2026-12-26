// 长课文分段、持久检查点、句子索引映射。与 DOM/服务商无关，可用 3 小时合成课文测试。
import { ApiError } from './errors.js';
const VERSION = 2;
export function splitCues(cues, maxChars = 4500, preserveRole = false) {
  const chunks = []; let batch = [], chars = 0;
  const flush = () => { if (batch.length) chunks.push(batch); batch = []; chars = 0; };
  for (const cue of cues) {
    let rest = String(cue.t || '');
    const prefix = preserveRole ? rest.match(/^(SELF|PARTNER|UNKNOWN)\|/)?.[0] || '' : '';
    if (prefix) rest = rest.slice(prefix.length);
    if (!rest.trim()) continue;
    while (rest.length) {
      let end = Math.min(rest.length, maxChars - 30 - prefix.length);
      if (end < rest.length) { const space = rest.lastIndexOf(' ', end); if (space > end / 2) end = space + 1; if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--; }
      const t = prefix + rest.slice(0, end); rest = rest.slice(end);
      if (batch.length && (chars + t.length + 20 > maxChars || batch.length >= 100)) flush();
      batch.push({ i: cue.i, t }); chars += t.length + 20;
    }
  }
  flush(); return chunks;
}
async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
const check = (signal) => { if (signal?.aborted) throw new ApiError('abort', '已暂停，已完成的分段已保存'); };
const unique = (list, key) => { const seen = new Set(); return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
export function remapResult(kind, result, original) {
  const at = (i) => original[Math.max(0, Math.min(Number.isInteger(i) ? i : 0, original.length - 1))].i;
  if (kind === 'practice') return { ...result, report: { ...result.report, feedback: result.report.feedback.map((x) => ({ ...x, cue: at(x.cue) })) } };
  if (kind === 'notes') {
    const n = result.notes;
    return { ...result, notes: { ...n, parts: (n.parts?.length ? n.parts : [{ startCue: 0, title: '课堂片段', summary: n.overview }]).map((p) => ({ ...p, startCue: at(p.startCue) })),
      ...Object.fromEntries(['keyPoints', 'concepts', 'formulas', 'emphasized', 'questions'].map((k) => [k, (n[k] || []).map((x) => ({ ...x, cue: at(x.cue) }))])) } };
  }
  const l = result.language;
  return { ...result, language: { ...l, vocab: (l.vocab || []).map((x) => ({ ...x, cue: at(x.cue) })), patterns: (l.patterns || []).map((x) => ({ ...x, cue: at(x.cue) })), corrections: (l.corrections || []).map((x) => ({ ...x, cues: (x.cues || []).map(at) })) } };
}
export function mergeResults(kind, results) {
  const model = [...new Set(results.map((r) => r.model).filter(Boolean))].join(', ');
  if (kind === 'practice') return { model, report: { summary: results.map((r) => r.report.summary).filter(Boolean).join('\n\n'), feedback: unique(results.flatMap((r) => r.report.feedback), (x) => JSON.stringify([x.cue, x.kind, x.quote])), nextSteps: unique(results.flatMap((r) => r.report.nextSteps), (x) => x) } };
  if (kind === 'notes') {
    const fields = ['keyPoints', 'concepts', 'formulas', 'emphasized', 'questions'];
    return { model, notes: { overview: results.map((r) => r.notes.overview).filter(Boolean).join('\n\n'), parts: unique(results.flatMap((r) => r.notes.parts), (p) => p.startCue),
      ...Object.fromEntries(fields.map((k) => [k, unique(results.flatMap((r) => r.notes[k]), (x) => JSON.stringify(x))])) } };
  }
  const all = results.map((r) => r.language), corrections = new Map();
  for (const c of all.flatMap((l) => l.corrections)) { const k = c.wrong.toLowerCase(), old = corrections.get(k); const cues = [...new Set([...(old?.cues || []), ...c.cues])]; corrections.set(k, { ...c, cues, count: cues.length }); }
  return { model, language: { vocab: unique(all.flatMap((l) => l.vocab), (x) => x.term.toLowerCase()), patterns: unique(all.flatMap((l) => l.patterns), (x) => x.template.toLowerCase()), corrections: [...corrections.values()] } };
}
/** cache={get,put}，只含结果，不含密钥；同样输入/模型/提示词版本可在刷新后继续。 */
export async function runLongTask(kind, p, { identity, runChunk, cache, jobId, signal, onProgress = async () => {}, maxChars = 4500, generation = 0 } = {}) {
  const { cues, ...context } = p;
  const chunks = splitCues(cues, maxChars, kind === 'practice');
  if (!chunks.length) throw new ApiError('bad_request', '没有可处理的课文');
  let done = 0, total = chunks.length;
  const progress = (extra = {}) => onProgress({ done, total, state: 'running', ...extra });
  const part = async (chunk) => {
    check(signal);
    const id = 'ai:' + jobId + ':' + await fingerprint({ VERSION, kind, identity, context, chunk, generation });
    const saved = await cache.get(id);
    if (saved?.children) { total += saved.children.length - 1; const out = []; for (const sub of saved.children) out.push(...await part(sub)); return out; }
    if (saved?.result) { done++; await progress({ stage: 'cached', message: `已恢复 ${done}/${total} 段` }); return [saved.result]; }
    const local = chunk.map((c, i) => ({ i, t: c.t }));
    try {
      await progress({ stage: 'requesting', message: `正在处理第 ${done + 1}/${total} 段` });
      const result = await runChunk({ ...context, cues: local, segment: true }, { signal, onStatus: (s) => { progress(s).catch(() => {}); } });
      check(signal);
      const mapped = remapResult(kind, result, chunk);
      await cache.put(id, { result: mapped, at: Date.now() });
      done++; await progress({ stage: 'saved', message: `已保存 ${done}/${total} 段` });
      return [mapped];
    } catch (e) {
      if (['max_tokens', 'input_too_large'].includes(e.code) || e.status === 413) {
        const size = chunk.reduce((n, c) => n + c.t.length + 20, 0);
        if (size > 600) {
          const smaller = splitCues(chunk, Math.max(300, Math.floor(size / 2)), kind === 'practice');
          if (smaller.length > 1) { await cache.put(id, { children: smaller, at: Date.now() }); total += smaller.length - 1; const out = []; for (const sub of smaller) out.push(...await part(sub)); return out; }
        }
      }
      throw e;
    }
  };
  try {
    const results = [];
    for (const chunk of chunks) results.push(...await part(chunk));
    const merged = mergeResults(kind, results);
    await progress({ state: 'done', stage: 'done', message: `全部 ${total} 段已完成` });
    return merged;
  } catch (e) {
    await progress({ state: 'paused', stage: 'paused', message: e.message, code: e.code });
    throw e;
  }
}
