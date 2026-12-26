// 课堂笔记里的英语词 → 中文释义。顺序：课程术语表（自己写的最可信）→ 内置的领域词典（离线、立刻）→ AI / 翻译服务（结合课堂上下文）。
import { validChineseGloss } from './gloss-result.js';
import { DOMAIN } from './glossary.js';
import { translate, translateAvailable } from './api.js';
import { courseHints } from './glossary.js';

const norm = (s) => String(s || '').toLowerCase().replace(/[’']s\b/g, '').replace(/[^\p{L}\p{N}\s-]/gu, ' ').replace(/\s+/g, ' ').trim();
const stem = (w) => w.replace(/(ies)$/, 'y').replace(/(ing|ed|es|s)$/, '');

/** 一句话还是一个词/短语：≤ 4 个词、没有句末标点 → 当作词条 */
export const isTerm = (text) => { const t = String(text).trim(); return t.split(/\s+/).length <= 4 && !/[.!?。！？]$/.test(t) && t.length <= 60; };

/** 离线释义：课程术语表（含"常被听成"）→ 领域词典。命中返回 { gloss, src }，否则 null */
export function offlineGloss(text, course) {
  const k = norm(text);
  if (!k) return null;
  const eq = (a) => { const b = norm(a); return b === k || stem(b) === stem(k); };
  for (const g of course?.glossary || []) {
    const hit = eq(g.term) ? 'term' : (g.heardAs || []).some(eq) ? 'heard' : '';
    if (hit && g.note) return { gloss: `${hit === 'heard' ? `→ ${g.term}：` : ''}${g.note}`, src: 'glossary', term: g.term };
  }
  for (const d of DOMAIN) {
    const hit = eq(d.term) || (d.aliases || []).some(eq) ? 'term' : (d.heardAs || []).some(eq) ? 'heard' : '';
    if (hit) return { gloss: `${hit === 'heard' ? `→ ${d.term}：` : `${d.pos} `}${d.def.zh}`, src: 'domain', term: d.term };
  }
  return null;
}

const cache = new Map();
/**
 * @param text     记下的词/短语/句子
 * @param opts     { context: string[]（最近几句字幕）, course, settings }
 * @returns {Promise<{ gloss: string, src: 'glossary'|'domain'|'ai'|'none', err?: string }>}
 */
export async function lookupGloss(text, { context = [], course = null, settings = {}, source = 'en', signal, wordCard = false, bypassCache = false } = {}) {
  const useDomain = !wordCard || !!course;
  const off = useDomain && source === 'en' && isTerm(text) ? offlineGloss(text, course) : null;
  if (off) return off;
  const key = JSON.stringify([course?.id || '', source, norm(text), context.slice(-4), wordCard, course?.glossary, course ? settings.accent : '']);
  if (!bypassCache && cache.has(key)) return cache.get(key);
  if (!translateAvailable()) return { gloss: '', src: 'none', err: '没有翻译服务（请在“设置 → AI 与模型”配置模型或 API 密钥）' };
  try {
    const h = course ? courseHints(course, settings, { maxFixes: 20 }) : { glossary: [], accent: 'none', fixes: [], background: '' };
    const r = await translate({ source, targets: ['zh'], items: [{ i: 0, t: text }], context, glossary: h.glossary.slice(0, 80), accent: h.accent, fixes: h.fixes, background: h.background.slice(0, 600), mode: wordCard || isTerm(text) ? 'gloss' : 'translate' }, { signal });
    const gloss = r.results?.zh?.[0]?.t || '';
    if (!validChineseGloss(gloss)) return {gloss:'',src:'none',err:'模型未返回有效中文释义，请重试或手动填写'};
    const out = { gloss, src: gloss ? 'ai' : 'none', ...(gloss ? {} : { err: '没有查到释义' }) };
    if (gloss) { if (cache.size >= 300) cache.delete(cache.keys().next().value); cache.set(key, out); }
    return out;
  } catch (e) { return { gloss: '', src: 'none', err: e.message || '释义查询失败' }; }
}
