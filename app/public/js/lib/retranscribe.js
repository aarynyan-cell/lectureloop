// 课后用 Whisper 重新转写整节课的录音，并把结果按句子改写回去（句子的序号、时间不变）。
//
// 做法：
//  - 录音不大（≤ 24 MB）：整个文件一次上传，让接口自己处理长音频，词时间戳就是录音时间。
//  - 录音较大（超过接口单文件上限）：在浏览器里解码成 16 kHz 单声道，按静音切成 3～24 秒的小段，逐段上传（并发 2，失败重试）。
//    解码要把整段录音放进内存（1 小时 ≈ 230 MB），所以限制在 70 分钟以内；再长的请先分段保存。
//  - 词 → 句子：alignWords（停顿 + 句子时间 + 词数）；用户手动编辑过的句子保持不变；没有对到词的句子保持原样。
//  - 原来的识别文字保存在每句的 asr 里，可以一键还原。
import { Chunker, encodeWav } from './pcm.js';
import { transcribeAudio, buildPrompt, filterHallucinations, alignWords, joinWords, sameWords, MAX_UPLOAD, WhisperError } from './whisper.js';
import { applyLiveFixes } from './glossary.js';

const sleep = (ms, signal) => new Promise((r) => {
  if (signal?.aborted) return r();
  const done = () => { clearTimeout(t); r(); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', done); r(); }, ms);
  signal?.addEventListener('abort', done, { once: true });
});
export const MAX_MINUTES = 70;

/** 把录音解码成 16 kHz 单声道 Float32（浏览器环境） */
export async function decodeTo16k(blob) {
  const AC = self.OfflineAudioContext || self.webkitOfflineAudioContext;
  if (!AC) throw new Error('这个浏览器不能在本地解码音频');
  const ctx = new AC(1, 16000, 16000);
  let buf;
  try { buf = await ctx.decodeAudioData(await blob.arrayBuffer()); } catch { throw new Error('浏览器无法解码这段录音（格式不支持或文件已损坏）'); }
  if (buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] / buf.numberOfChannels; }
  return out;
}

/** 失败重试：限流按 retry-after 等待；断网/服务端错误短退避；密钥/大小/请求错误不重试 */
async function retrying(fn, { tries = 3, backoff = 1, signal } = {}) {
  for (let k = 1; ; k++) {
    try { return await fn(); } catch (e) {
      if (!(e instanceof WhisperError) || e.fatal || e.code === 'abort' || k >= tries) throw e;
      await sleep(backoff * (e.code === 'rate' ? Math.min(60, Math.max(e.retryAfter || 0, 2 ** k)) : 1.5 * k) * 1000, signal);
      if (signal?.aborted) throw new WhisperError('abort', '已取消');
    }
  }
}

/**
 * 转写整节课的录音，返回 { words, mode, requests, dropped }。
 * @param {{blob:Blob, duration:number, key:string, base?:string, model?:string, language?:string, terms?:string[], maxDirect?:number,
 *   onProgress?:(p:{phase:string,done:number,total:number})=>void, signal?:AbortSignal, fetchImpl?:Function, decode?:Function, concurrency?:number, backoff?:number}} o
 */
export async function transcribeLesson({ blob, duration = 0, key, base, model, language = 'en', terms = [], maxDirect = MAX_UPLOAD, onProgress, signal, fetchImpl, decode = decodeTo16k, concurrency = 2, backoff = 1 }) {
  const common = { key, base, model, language, signal, fetchImpl };
  if (blob.size <= maxDirect) {
    onProgress?.({ phase: 'upload', done: 0, total: 1 });
    const res = await retrying(() => transcribeAudio({ ...common, blob, prompt: buildPrompt({ terms, lang: language }), timeoutMs: 240000 }), { signal, backoff });
    onProgress?.({ phase: 'upload', done: 1, total: 1 });
    const f = filterHallucinations(res);
    return { words: f.words, mode: 'direct', requests: 1, dropped: f.dropped };
  }
  if (duration > MAX_MINUTES * 60) throw new Error(`这段录音有 ${Math.round(duration / 60)} 分钟，超过浏览器内重新转写的上限（${MAX_MINUTES} 分钟，需要把整段录音解码进内存）。`);
  onProgress?.({ phase: 'decode', done: 0, total: 1 });
  const pcm = await decode(blob);
  if (signal?.aborted) throw new WhisperError('abort', '已取消');
  const segs = [];
  const ch = new Chunker({ onSegment: (s) => segs.push(s) });
  ch.reset(0); ch.feed(pcm); ch.flush();
  if (!segs.length) return { words: [], mode: 'chunked', requests: 0, dropped: 0 };
  const results = new Array(segs.length);
  let next = 0, done = 0, dropped = 0;
  onProgress?.({ phase: 'upload', done: 0, total: segs.length });
  const worker = async () => {
    while (next < segs.length) {
      const k = next++, seg = segs[k];
      const res = await retrying(() => transcribeAudio({ ...common, blob: encodeWav(seg.samples), offset: seg.t0, prompt: buildPrompt({ terms, lang: language }) }), { signal, backoff });
      const f = filterHallucinations(res, { voicedSec: seg.voiced });
      results[k] = f.words; dropped += f.dropped;
      onProgress?.({ phase: 'upload', done: ++done, total: segs.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, segs.length) }, worker));
  return { words: results.flat(), mode: 'chunked', requests: segs.length, dropped };
}

/**
 * 把词分给句子并改写（纯函数，不改传入的数组）。
 * 手动编辑过（edited）的句子保持不变；没有对到词的句子保持不变；只差标点/大小写的句子保留原来的译文。
 * 返回 { cues, refined, changed, kept }：refined = 改写了几句（含只改标点），changed = 文字实质变化几句，kept = 因手动编辑而保留几句。
 */
export function applyWhisperWords(cues, words, { rules = [] } = {}) {
  const res = alignWords(words, cues.map((c) => ({ start: c.start, end: c.end, text: c.text })), { nextStart: null });
  let refined = 0, changed = 0, kept = 0;
  const out = cues.map((c, k) => {
    if (c.edited) { kept++; return c; }
    const ws = res[k]?.ws || [];
    const text = joinWords(ws);
    if (!text) return c;
    const fixed = rules.length ? applyLiveFixes(text, rules) : { text };
    const n = { ...c, text: fixed.text, asr: c.asr ?? c.raw ?? c.text, ws: 1 };
    if (fixed.fx) { n.raw = fixed.raw; n.fx = fixed.fx; } else { delete n.raw; delete n.fx; }
    refined++;
    if (!sameWords(c.text, fixed.text)) { changed++; delete n.tr; }
    return n;
  });
  return { cues: out, refined, changed, kept };
}

/** 还原为 Whisper 之前的识别文字（手动编辑过的句子不动）。译文清掉（文字变了） */
export function revertWhisperCues(cues) {
  let n = 0;
  const out = cues.map((c) => {
    if (!c.ws || c.edited || c.asr == null) return c;
    n++;
    const { asr, ws, raw, fx, tr, ...rest } = c;
    return { ...rest, text: asr, ...(tr && sameWords(c.text, asr) ? { tr } : {}) };      // 只差标点：译文仍然有效
  });
  return { cues: out, reverted: n };
}
