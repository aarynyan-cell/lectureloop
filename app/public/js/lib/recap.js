// 课堂讲解（每隔几分钟总结并讲解刚才的内容）的纯逻辑：什么时候该触发、取哪一段、没有 AI 时的离线粗略版。
import { offlineVocab, topKeywords } from './heuristics.js';
import { fmtTime } from './util.js';

export const RECAP_MIN_LINES = 8;     // 自动触发至少要有这么多新句子（太短的一段没有讲解价值）
export const RECAP_MAX_WORDS = 2200;  // 一次最多给 AI 这么多词（用户关掉自动讲解很久再手动触发时，取最近的）

/** 该不该自动触发一次讲解：开启、没有在生成、新句子够多、距离上次满一个间隔 */
export function recapDue({ lines, lastIdx, elapsed, lastAt, intervalMin, busy = false, minLines = RECAP_MIN_LINES }) {
  if (!(intervalMin > 0) || busy) return false;
  return lines - lastIdx >= minLines && elapsed - lastAt >= intervalMin * 60;
}

/** 取 from 之后的所有句子；太长时只取最近的。返回 { from, to, cues: [{ i, t }] }（i 是整堂课的句子序号） */
export function takeSegment(lines, from, maxWords = RECAP_MAX_WORDS) {
  let start = Math.max(0, from);
  let words = 0;
  for (let k = lines.length - 1; k >= start; k--) { words += lines[k].text.split(/\s+/).length; if (words > maxWords) { start = k + 1; break; } }
  if (start >= lines.length) return null;
  return { from: start, to: lines.length - 1, cues: lines.slice(start).map((l, k) => ({ i: start + k, t: l.text })) };
}

export const rangeLabel = (t0, t1) => `${fmtTime(t0)}–${fmtTime(t1)}`;

const EMPH = /\b(keep in mind|remember|important|note that|make sure|the key|in other words|basically|what matters|don't forget)\b/i;
/** 挑出最能代表这一段的几句：含高频主题词、带强调语的优先，太短的不要，相邻的不要 */
function pickKeySentences(seg, k = 4) {
  const kws = new Set(topKeywords(seg, 8));
  const scored = seg.map((c, i) => {
    const toks = c.text.toLowerCase().match(/[a-z']+/g) || [];
    const hit = toks.filter((w) => kws.has(w)).length;
    return { i, s: hit * 2 + (EMPH.test(c.text) ? 3 : 0) + (toks.length >= 7 && toks.length <= 30 ? 1 : 0) - (toks.length < 5 ? 3 : 0) };
  }).sort((a, b) => b.s - a.s || a.i - b.i);
  const chosen = [];
  for (const x of scored) { if (x.s <= 0) break; if (chosen.every((c) => Math.abs(c - x.i) >= 2)) chosen.push(x.i); if (chosen.length >= k) break; }
  return chosen.sort((a, b) => a - b);
}

/**
 * 没有 AI 时的离线粗略版：按高频主题词与强调语挑出几句原话作要点，再用内置领域词典 / 课程术语表列出这一段里出现的术语和中文释义。
 * 不会"讲解"，只是帮你抓住这一段说了什么、有哪些词。
 */
export function offlineRecap(lines, from, to, glossary = []) {
  const seg = lines.slice(from, to + 1).map((l, k) => ({ ...l, i: k }));
  if (!seg.length) return null;
  const kws = topKeywords(seg, 6);
  const mins = Math.max(1, Math.round((seg.at(-1).end - seg[0].start) / 60));
  const vocab = offlineVocab(seg, glossary, 6);
  const g = (k) => from + Math.min(Math.max(k, 0), seg.length - 1);
  return {
    title: kws.slice(0, 3).join('、'),
    summary: `这一段约 ${mins} 分钟，共 ${seg.length} 句，高频主题：${kws.join('、') || '—'}。（离线粗略版：只挑出了几句原话和术语，没有讲解。填入 API 密钥后会有 AI 总结与讲解。）`,
    keyPoints: pickKeySentences(seg).map((i) => ({ text: seg[i].text.replace(/\s+/g, ' ').trim(), cue: g(i) })),
    explain: [],
    language: vocab.map((v) => ({ phrase: v.term, meaning: v.def?.zh || v.def?.en || '', note: v.pos || '', kind: 'term', cue: g(v.cue) })).filter((v) => v.meaning),
  };
}
