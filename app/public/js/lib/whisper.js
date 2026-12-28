// Whisper 类语音转写（Groq 等 OpenAI 兼容的 /audio/transcriptions 接口）：客户端 + 提示词 + 词→字幕句的对齐。
// 纯逻辑 + fetch，Node / 浏览器通用，可以用模拟接口测试。
//
// 为什么要这条通道：浏览器自带的 Web Speech 对法语口音英语、专业术语错得多，也没有标点；
// Whisper 的准确率高得多。做法是 Web Speech 照常先出字（延迟低），Whisper 的结果回来后"原地改写"那几句——
// 句子的序号和时间不变（讲解、笔记、卡点、标记都按序号和时间引用字幕，所以不能增删句子）。
//
// ⚠️ Groq 的真实返回格式（词时间戳是否带标点、字段名）没有用真实密钥验证过：代码对两种形式都做了兼容，
//    并在 verbose_json 缺 words 时退回用 segments 估算词时间。

export class WhisperError extends Error {
  /** code: auth | size | rate | bad | server | network | timeout | abort | parse */
  constructor(code, message, extra = {}) { super(message); this.name = 'WhisperError'; this.code = code; Object.assign(this, extra); }
  /** 重试也没用（密钥不对、文件太大、请求本身有问题） */
  get fatal() { return ['auth', 'size', 'bad', 'quota'].includes(this.code); }
}

export const WHISPER_MODELS = [
  { id: 'whisper-large-v3-turbo', label: 'whisper-large-v3-turbo（快、便宜，推荐）' },
  { id: 'whisper-large-v3', label: 'whisper-large-v3（更准一点，更慢）' },
];
export const DEFAULT_WHISPER_MODEL = 'whisper-large-v3-turbo';
export const GROQ_BASE = 'https://api.groq.com/openai/v1';
export const MAX_UPLOAD = 24 * 1024 * 1024; // Groq 免费档单个文件上限 25 MB，留一点余量

const errMsg = async (res) => { try { const j = await res.json(); return j?.error?.message || ''; } catch { return ''; } };

/**
 * 转写一段音频。返回 { text, words:[{w,s,e}], segments:[{s,e,text,nsp,lp,cr}], duration }。
 * 时间加上 offset（秒），换算成会话时间。
 * @param {{key:string, base?:string, model?:string, blob:Blob, fileName?:string, language?:string, prompt?:string, offset?:number, signal?:AbortSignal, timeoutMs?:number, fetchImpl?:Function}} o
 */
export async function transcribeAudio({ key, base = GROQ_BASE, model = DEFAULT_WHISPER_MODEL, blob, fileName, language = 'en', prompt = '', offset = 0, signal, timeoutMs = 60000, fetchImpl = globalThis.fetch }) {
  if(signal?.aborted)throw new WhisperError('abort','已取消');
  if (!key) throw new WhisperError('auth', '没有 Groq 密钥：请先在“设置 → API 密钥”里保存');
  if (blob.size > MAX_UPLOAD + 1024 * 1024) throw new WhisperError('size', `音频太大（${(blob.size / 1048576).toFixed(1)} MB），超过接口的 25 MB 上限`);
  const fd = new FormData();
  const ext = /wav/.test(blob.type) ? 'wav' : /mp4|m4a/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : /mpeg|mp3/.test(blob.type) ? 'mp3' : /webm/.test(blob.type) ? 'webm' : 'wav';
  fd.append('file', blob, fileName || `audio.${ext}`);
  fd.append('model', model);
  if (language) fd.append('language', language);
  if (prompt) fd.append('prompt', prompt.slice(0, 900));
  fd.append('response_format', 'verbose_json');
  fd.append('temperature', '0');
  fd.append('timestamp_granularities[]', 'word');
  fd.append('timestamp_granularities[]', 'segment');

  const ac = new AbortController();
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ac.abort('timeout'), timeoutMs);
  let res;
  try {
    res = await fetchImpl(`${base.replace(/\/$/, '')}/audio/transcriptions`, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd, signal: ac.signal });
  } catch (e) {
    if (signal?.aborted) throw new WhisperError('abort', '已取消');
    if (ac.signal.aborted) throw new WhisperError('timeout', '转写超时（60 秒没有返回）');
    throw new WhisperError('network', '连不上 Groq：网络断开，或浏览器的跨域限制拦截了请求');
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }

  if (!res.ok) {
    const detail = await errMsg(res);
    if (res.status === 401 || res.status === 403) throw new WhisperError('auth', `Groq 拒绝了密钥（${res.status}）${detail ? '：' + detail : ''}`, { status: res.status });
    if (res.status === 413) throw new WhisperError('size', '音频太大，超过接口上限', { status: 413 });
    if (res.status === 429) {
      if (/per.?day|daily|\bRPD\b|\bTPD\b|insufficient_quota|billing|limit\s*[:=]\s*0\b/i.test(detail)) throw new WhisperError('quota', `Groq 转写额度已耗尽，已暂停；请等待额度重置：${detail}`, {status:429});
      const ra = parseFloat(res.headers?.get?.('retry-after')); throw new WhisperError('rate', `Groq 限流（429）${detail ? '：' + detail : ''}`, { status: 429, retryAfter: Number.isFinite(ra) ? ra : 0 }); }
    if (res.status >= 500) throw new WhisperError('server', `Groq 服务暂时不可用（${res.status}）`, { status: res.status });
    throw new WhisperError('bad', `Groq 拒绝了这次请求（${res.status}）${detail ? '：' + detail : ''}`, { status: res.status });
  }
  let j;
  try { j = await res.json(); } catch { throw new WhisperError('parse', 'Groq 返回的内容无法解析'); }
  return parseTranscription(j, offset);
}

/** verbose_json → 统一结构（兼容多种字段写法）；时间加上 offset */
export function parseTranscription(j, offset = 0) {
  const segs = (Array.isArray(j?.segments) ? j.segments : []).map((s) => ({
    s: +s.start + offset, e: +s.end + offset, text: String(s.text || '').trim(),
    nsp: s.no_speech_prob ?? 0, lp: s.avg_logprob ?? 0, cr: s.compression_ratio ?? 0,
  })).filter((s) => Number.isFinite(s.s) && Number.isFinite(s.e));
  let words = (Array.isArray(j?.words) ? j.words : []).map((w) => ({ w: String(w.word ?? w.text ?? '').trim(), s: +w.start + offset, e: +w.end + offset })).filter((w) => w.w && Number.isFinite(w.s) && Number.isFinite(w.e));
  if (!words.length && segs.length) words = wordsFromSegments(segs);
  else words = attachPunctuation(words, segs);
  const language = { english: 'en', french: 'fr', en: 'en', fr: 'fr' }[String(j?.language || '').toLowerCase()] || '';
  return { text: String(j?.text || '').trim(), words, segments: segs, duration: +j?.duration || 0, language };
}

const bare = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** 没有词时间戳时：把每个 segment 的词按字数比例摊到它的时间段上 */
export function wordsFromSegments(segs) {
  const out = [];
  for (const sg of segs) {
    const toks = sg.text.split(/\s+/).filter(Boolean);
    if (!toks.length) continue;
    const total = toks.reduce((a, t) => a + Math.max(1, t.length), 0);
    let t = sg.s;
    for (const w of toks) { const d = ((sg.e - sg.s) * Math.max(1, w.length)) / total; out.push({ w, s: t, e: t + d }); t += d; }
  }
  return out;
}

/**
 * 词时间戳里的词通常没有标点（"Hello" 而不是 "Hello,"），而 segment 文本有。
 * 逐个 segment 把 segment 文本里的带标点写法对回词上（词数一致、字母一致才替换），这样改写后的字幕有标点和大小写。
 */
export function attachPunctuation(words, segs) {
  if (!segs.length) return words;
  const out = words.map((w) => ({ ...w }));
  for (const sg of segs) {
    const toks = sg.text.split(/\s+/).filter(Boolean);
    const idx = [];
    out.forEach((w, i) => { if (w.s >= sg.s - 0.08 && w.s < sg.e + 0.08 && !w._m) idx.push(i); });
    if (toks.length !== idx.length) continue;
    if (!toks.every((t, k) => bare(t) === bare(out[idx[k]].w))) continue;
    toks.forEach((t, k) => { out[idx[k]].w = t; out[idx[k]]._m = 1; });
  }
  return out.map(({ _m, ...w }) => w);
}

// ---------- 过滤幻觉 ----------
const HALLU = /^(thank you[.!]?|thanks for watching[.!]?|thank you for watching[.!]?|please subscribe[.!]?|bye[.!]?|you|\.+|subtitles? by .*|transcribed by .*)$/i;

/**
 * 丢掉明显的幻觉：Whisper 在静音/噪声里常常编出 "Thank you." 之类。依据（和 Whisper 官方的回退阈值一致、偏保守）：
 * 无语音概率高且置信度低，或压缩比异常（重复循环），或整段只有这种固定套话。
 * 返回 { words, dropped }。
 */
export function filterHallucinations(res, { voicedSec = 99 } = {}) {
  const bad = res.segments.filter((s) => (s.nsp > 0.6 && s.lp < -0.8) || s.cr > 2.6 || (HALLU.test(s.text) && (s.nsp > 0.2 || voicedSec < 1.5)));
  if (!bad.length) return { words: res.words, dropped: 0 };
  const inBad = (w) => bad.some((s) => w.s >= s.s - 0.05 && w.s < s.e + 0.05);
  const words = res.words.filter((w) => !inBad(w));
  return { words, dropped: res.words.length - words.length };
}

// ---------- 提示词 ----------
// 用真实 Groq 接口试出来的：没有 prompt 时，语速平的讲话会被转成"全小写、没有标点"的一长串；
// 只要 prompt 里有一句正常的句子（哪怕没有术语），输出就有大小写和标点，而且 prompt 的内容不会混进转写结果。
// 所以始终放一句"风格句"，再放课程术语和前文。
const STYLE = {
  en: 'Okay, so today we continue with the lecture. Let me explain this carefully, step by step.',
  fr: "Alors, aujourd'hui nous continuons le cours. Je vais l'expliquer calmement, étape par étape.",
  zh: '好的，今天我们继续上课。我来一步一步地解释。',
};
/**
 * Whisper 的 prompt 会影响用词和风格（上限约 224 个 token）：风格句 + 课程术语（专业词识别率能提高很多）+ 前面刚转写好的最后一两句（保持连贯）。
 */
export function buildPrompt({ terms = [], prev = '', max = 600, lang = 'en' } = {}) {
  const style = STYLE[lang] || STYLE.en;
  const seen = new Set();
  const list = terms.map((t) => String(t || '').trim()).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
  let head = '';
  for (const t of list) { const next = head ? `${head}, ${t}` : t; if (next.length > max * 0.5) break; head = next; }
  const lead = [style, head ? `Lecture vocabulary: ${head}.` : ''].filter(Boolean).join(' ');
  const room = Math.max(0, max - lead.length - 1);
  const tail = String(prev || '').trim();
  const cut = tail.length > room ? tail.slice(tail.length - room).replace(/^\S*\s/, '') : tail;
  return [lead, room > 40 ? cut : ''].filter(Boolean).join(' ').slice(0, max);
}

// ---------- 词 → 字幕句 ----------
const unitsOf = (s) => (String(s).match(/[\p{L}\p{N}']+/gu) || []).length;
export const normText = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * 把一串带时间的词分给连续的几句字幕（句子顺序固定，只决定"每句从第几个词到第几个词"）。
 * Web Speech 给的句子起止时间只有 ±1 秒左右的精度，所以综合三个信号选分界点：
 *   1. 分界处（前一个词结束 ~ 后一个词开始）要和“这一句结束 ~ 下一句开始”的区间吻合；
 *   2. 分界处最好有一段停顿（说话人换气的地方）；
 *   3. 这一句分到的词数要和原来的词数接近。
 * @param words [{w,s,e}] 按时间排序
 * @param lines [{start,end,text}] 连续的几句（按时间顺序）
 * @param opts.nextStart 这几句后面一句的开始时间（不知道就不填：最后一句只取到 end+slack）
 * @returns {{ ws: object[], next: number }[]} 每句对应的词（可能为空）；next = 用到了第几个词（后面的词留给下一批）
 */
export function alignWords(words, lines, { nextStart = null, slack = 2.5 } = {}) {
  const W = words;
  const n = W.length;
  const out = [];
  let cur = 0;
  for (let k = 0; k < lines.length; k++) {
    const L = lines[k];
    const nxt = k + 1 < lines.length ? lines[k + 1].start : nextStart;
    // 跳过这句开始之前就已经结束的词（属于前面没有字幕的部分）
    let lo = cur;
    while (lo < n && W[lo].e <= L.start - slack) lo++;
    // 这句最多能取到哪里
    const limit = (nxt ?? L.end) + slack;
    let hi = lo;
    while (hi < n && W[hi].s < limit) hi++;
    let cut;
    if (nxt == null) {
      // 最后一句且后面没有字幕：取到 end + 一小段；句子结束时间偏早时，不停顿地接着说的词也算这一句（遇到 0.7 秒以上的停顿就停）
      cut = lo; while (cut < n && W[cut].s < L.end + 0.8) cut++;
      while (cut < n && cut > lo && W[cut].s < L.end + slack && W[cut].s - W[cut - 1].e < 0.7) cut++;
    } else {
      const want = Math.max(1, unitsOf(L.text));
      const e0 = Math.min(L.end, nxt), e1 = Math.max(L.end, nxt);       // 期望的分界区间：这一句结束 ~ 下一句开始
      let best = lo, bs = Infinity;
      for (let c = lo; c <= hi; c++) {
        // 实际的分界区间：前一个词结束 ~ 后一个词开始。两个区间重叠就说明时间上没有矛盾
        const gs = c > 0 ? W[c - 1].e : -Infinity, ge = c < n ? W[c].s : Infinity;
        const dist = Math.max(0, Math.max(gs, e0) - Math.min(ge, e1));
        const gap = c > lo && c < n ? Math.min(1.2, Math.max(0, W[c].s - W[c - 1].e)) : 0;
        const sc = 2 * dist - 1.5 * gap + (1.2 * Math.abs((c - lo) - want)) / Math.max(want, 3);
        if (sc < bs) { bs = sc; best = c; }
      }
      cut = best;
    }
    out.push({ ws: W.slice(lo, cut), next: cut });
    cur = cut;
  }
  return out;
}

export const joinWords = (ws) => ws.map((w) => w.w).join(' ').replace(/\s+([,.;:!?])/g, '$1');

/** 句子的原文和改写结果几乎一样（只差标点/大小写）：不需要重新翻译 */
export const sameWords = (a, b) => normText(a) === normText(b);
