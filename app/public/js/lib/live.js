import { LiveQueue } from './live-queue.js';
// 实时听课控制器（全局单例）。
//
// 录音会话不再属于"上课"页面：切换到课程库 / Studio / 设置，甚至切到别的浏览器标签，录音和字幕都不会停。
// 页面（上课页、悬浮字幕、顶部录音条）只订阅这里的状态并调用这里的方法。
//
// 防止后台被中断的措施：
//  - 识别被浏览器自动结束时立即重启（不依赖定时器：后台标签的定时器会被降频到每秒甚至每分钟一次）
//  - 页面在后台时，翻译立即发送，不做防抖
//  - 录音期间申请屏幕常亮（Wake Lock），避免电脑合盖/休眠前屏幕熄灭导致系统睡眠
//  - 关闭/刷新页面前提示；每 30 秒写草稿，意外关闭后可恢复
import { useState, useEffect, useRef } from '../h.js';
import { LiveSession } from './asr.js';
import { translate, aiRecap, aiAvailable } from './api.js';
import { buildSeed } from './seed.js';
import { fmtTime, uid } from './util.js';
import { actions, getState, getCourse, toast } from '../store.js';
import { courseHints, liveRules, applyLiveFixes } from './glossary.js';
import { lookupGloss, isTerm } from './gloss.js';
import { recapDue, takeSegment, offlineRecap, RECAP_MIN_LINES } from './recap.js';
import { requestPersist } from './storage.js';
import { WhisperLive } from './whisper-live.js';
import { sameWords, GROQ_BASE, DEFAULT_WHISPER_MODEL } from './whisper.js';
import { byok } from './byok.js';
import { claimRecording, releaseRecording } from './recording-lock.js';

const demoCues = () => buildSeed().transcripts.find((t) => t.lessonId === 'l_seed_ml1').cues;

const INITIAL = { phase: 'idle', recordingId:null, source: 'mic', lang: 'en', courseId: '', title: '', targets: [], lines: [], notes: [], recaps: [], recapAt: 0, interim: '', marks: 0, status: '', trErr: null, flash: null, whisper: null };
let state = { ...INITIAL };
const subs = new Set();
const set = (p) => { state = { ...state, ...p }; subs.forEach((f) => f(state)); };

let ses = null;
let marks = [];
let translationQueue = null;
let flashTimer = 0;
let draftTimer = 0;
let titleTimer = 0;
let wakeLock = null;
let glossary = [];
let hints = { accent: 'none', glossary: [], fixes: [], background: '' }; // 讲者口音 / 术语 / 已知听错（交给翻译）
let fixRules = [];                                                      // 课中自动纠错规则（术语表里的"常被听成"）
let recapIdx = 0;     // 下一段讲解从第几句开始（之前的已经讲解过）
let recapBusy = false;
let recapController = null;
let liveGeneration = 0;
let recapTimer = 0;
let whisper = null;   // Whisper 校对通道（上课时可选）
let whisperWarned = false;
let lastLog = []; // 最近一次会话的识别日志（会话结束后仍可导出）
export const getLiveLog = () => ses?.log || lastLog;

export const getLive = () => state;
export const liveElapsed = () => ses?.elapsed() || 0;
export const isLive = () => state.phase !== 'idle';

/** 订阅直播状态；selector 返回值变化时才重新渲染（避免逐词刷新整个页面） */
export function useLive(sel = (s) => s) {
  const [, force] = useState(0);
  const selRef = useRef(sel); selRef.current = sel;
  const last = useRef(); last.current = sel(state);
  useEffect(() => {
    const f = (s) => { if (!Object.is(selRef.current(s), last.current)) force((n) => n + 1); };
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return last.current;
}

const stripIds = () => state.lines.map(({ id, ...c }) => c);
const stripNote = ({ loading, ...n }) => n;
const doneRecaps = () => state.recaps.filter((r) => !r.loading && !r.error).map(stripNote);
const saveDraft = () => (state.lines.length || state.notes.length || state.recordingId) && actions.saveLiveDraft({ recordingId:state.recordingId, duration:liveElapsed(), courseId: state.courseId, title: state.title, lang: state.lang, lines: stripIds(), marks, notes: state.notes.map(stripNote), recaps: doneRecaps(), ts: Date.now() });

// ---------- 翻译队列 ----------
// 每句提交后立即翻译；同时只有一个请求在途（保证顺序），在途期间新来的句子合并成下一批。
// 之前是"攒 700 毫秒或 4 条再发"，大段连续讲课时译文要晚很久。
function makeTranslationQueue() {
  return new LiveQueue({
    text: (i) => state.lines[i]?.text || '',
    onChange: (count) => set({ trPending: count }),
    onError: (e) => set({ trErr: e.message || '翻译已暂停；未翻译字幕已保留', trStatus: '' }),
    process: async (idxs, signal) => {
      if (!state.targets.length) return;
      const items = idxs.map((i) => ({ i, t: state.lines[i].text }));
      const sentText = new Map(items.map((it) => [it.i, it.t]));
      const context = state.lines.slice(Math.max(0, idxs[0] - 3), idxs[0]).map((l) => l.text);
      const r = await translate({ source: state.lang, targets: state.targets, items, context, glossary, accent: hints.accent, fixes: hints.fixes.slice(0, 20) }, { signal, onStatus: (s) => { if (!signal.aborted) set({ trStatus: s.message }); } });
      if (signal.aborted) return;
      const next = [...state.lines];
      for (const [tl, arr] of Object.entries(r.results || {})) for (const { i, t } of arr) if (next[i] && t && next[i].text === sentText.get(i)) next[i] = { ...next[i], tr: { ...next[i].tr, [tl]: t } };
      set({ lines: next, trErr: null, trStatus: '' });
    },
  });
}

function onFinal(c) {
  // 课中自动纠错：术语表里"常被听成"的写法直接改成正确术语（原文保留在 raw，课后可在“语言”页撤销）
  if (fixRules.length && c.text) { const f = applyLiveFixes(c.text, fixRules); if (f.fx) c = { ...c, ...f }; }
  let idx;
  if (c.replace && state.lines.length) {
    // 引擎迟到的定稿与刚保存的"临时句"高度相似：用定稿替换它（清掉旧译文，重新翻译），而不是重复一句
    idx = state.lines.length - 1;
    if (state.lines[idx].ws) return;              // 这句已经被 Whisper 校对过：保留 Whisper 的文字
    const next = [...state.lines];
    next[idx] = { ...c, id: next[idx].id };
    delete next[idx].replace;
    set({ lines: next });
  } else {
    set({ lines: [...state.lines, { ...c, id: uid('ln_') }] });
    idx = state.lines.length - 1;
  }
  maybeRecap();
  whisper?.poke();
  if (!state.targets.filter((t) => !c.tr?.[t]).length) return; // 演示课堂自带参考译文
  translationQueue?.add(idx);
}

// ---------- Whisper 校对 ----------
/** 开着 Whisper 且有 Groq 密钥时返回连接信息；否则 null */
export function whisperConfig(settings = getState().settings) {
  if (!settings.whisperLive) return null;
  const e = byok.get('groq');
  if (!e?.key) return null;
  return { key: e.key, base: byok.baseOverride('groq') || GROQ_BASE, model: settings.whisperModel || DEFAULT_WHISPER_MODEL };
}

/** Whisper 的文字回来了：原地改写第 i 句（序号、时间不变）。原来的识别文字留在 asr 里，课后可以还原 */
function refineLine(i, text) {
  const l = state.lines[i];
  if (!l || !text) return;
  const fixed = fixRules.length ? applyLiveFixes(text, fixRules) : { text };
  const next = { ...l, text: fixed.text, asr: l.asr ?? l.raw ?? l.text, ws: 1 };
  if (fixed.fx) { next.raw = fixed.raw; next.fx = fixed.fx; } else { delete next.raw; delete next.fx; }
  const same = sameWords(l.text, fixed.text);                    // 只差标点/大小写：译文还有效
  if (!same) delete next.tr;
  const lines = [...state.lines]; lines[i] = next;
  set({ lines });
  if (!same && state.targets.length) { translationQueue?.add(i); }
}

// ---------- 保持运行 ----------
async function holdWakeLock() {
  try {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible' || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* 不支持或被拒绝：忽略 */ }
}
const onVisibility = () => { if (isLive() && getState().settings.keepAwake !== false) holdWakeLock(); };
const onBeforeUnload = (e) => { saveDraft(); e.preventDefault(); e.returnValue = ''; };

function attach() {
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('beforeunload', onBeforeUnload);
  if (getState().settings.keepAwake !== false) holdWakeLock();
  draftTimer = setInterval(saveDraft, 30_000);
  recapTimer = setInterval(maybeRecap, 15_000); // 句子到达时也会检查；这个定时器兜底（比如很久没有新句子，但已经过了间隔）
  const base = document.title.replace(/^● .*? · /, '');
  titleTimer = setInterval(() => { document.title = `● ${fmtTime(liveElapsed())} · ${base}`; }, 1000);
  attach.base = base;
}
function detach() {
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('beforeunload', onBeforeUnload);
  clearInterval(draftTimer); clearInterval(titleTimer); clearInterval(recapTimer);
  if (attach.base) document.title = attach.base;
  wakeLock?.release?.().catch(() => {}); wakeLock = null;
}

// ---------- 课堂讲解：每隔几分钟总结并讲解刚才这一段 ----------
/** 句子到达 / 定时器：到点了就生成一张讲解卡（同一时间只生成一张；上课中才触发） */
function maybeRecap() {
  if (state.phase !== 'running' || !ses) return;
  const intervalMin = +getState().settings.recapMin;
  if (recapDue({ lines: state.lines.length, lastIdx: recapIdx, elapsed: ses.elapsed(), lastAt: state.recapAt, intervalMin, busy: recapBusy })) runRecap(false);
}

/** 生成讲解卡。manual：用户点了"现在总结"（句子少一点也行）。AI 失败时卡片显示错误并可重试，不会反复自动重试 */
async function runRecap(manual) {
  if (recapBusy) return false;
  const min = manual ? 3 : RECAP_MIN_LINES;
  if (state.lines.length - recapIdx < min) { if (manual) toast('这一段还太短，再讲几句再总结', { kind: 'warn' }); return false; }
  const seg = takeSegment(state.lines, recapIdx);
  if (!seg) return false;
  recapBusy = true;
  const generation = liveGeneration;
  const ctl = new AbortController(); recapController = ctl;
  const id = uid('rc_');
  const card = { id, t0: state.lines[seg.from].start, t1: state.lines[seg.to].end, from: seg.from, to: seg.to, loading: true };
  const at = ses ? ses.elapsed() : state.recapAt;
  set({ recaps: [...state.recaps, card], recapAt: at }); // recapAt 先记下：失败时也要再等一个间隔，不要连续重试
  const patch = (p) => generation === liveGeneration && !ctl.signal.aborted && set({ recaps: state.recaps.map((r) => (r.id === id ? { ...r, ...p } : r)) });
  try {
    const course = getCourse(state.courseId);
    const settings = getState().settings;
    let res;
    if (aiAvailable()) {
      const prior = state.recaps.filter((r) => r.summary && r.id !== id).map((r) => r.summary);
      const r = await aiRecap({ course: course?.name, title: state.title, explainLang: settings.noteLang, lang: state.lang, cues: seg.cues, prior, ...hints }, { signal: ctl.signal });
      res = { ...r.recap, source: 'ai', model: r.model };
    } else {
      res = { ...offlineRecap(state.lines, seg.from, seg.to, course?.glossary || []), source: 'offline' };
    }
    if (generation !== liveGeneration || ctl.signal.aborted) return false;
    recapIdx = seg.to + 1;
    patch({ ...res, loading: false, error: '' });
    saveDraft();
    return true;
  } catch (e) {
    patch({ loading: false, error: e.message || '讲解生成失败' });
    return false;
  } finally { if (generation === liveGeneration) { recapBusy = false; recapController = null; } }
}

// ---------- 对外方法 ----------
export const live = {
  /** @param {{courseId:string, lang:string, title:string, source:'mic'|'demo', targets:string[], demoSpeed?:number}} o */
  async start(o) {
    if (isLive()) return false;
    claimRecording('classroom');
    liveGeneration++; recapController?.abort();
    marks = []; translationQueue?.close(); translationQueue = makeTranslationQueue(); recapIdx = 0; recapBusy = false;
    if (o.source !== 'demo') requestPersist(); // 录音要存在浏览器里：申请持久存储（不等待结果，也不保证成功）
    const lang = o.source === 'demo' ? 'en' : o.lang;
    const course = getCourse(o.courseId);
    glossary = (course?.glossary || []).map((g) => g.term);
    hints = courseHints(course, getState().settings);
    fixRules = getState().settings.liveFix === false || lang !== 'en' ? [] : liveRules(course);
    const recordingId=o.source==='demo'?null:uid('r_');
    set({ ...INITIAL, recordingId, phase: 'starting', source: o.source, lang, courseId: o.courseId, title: o.title, targets: o.targets.filter((t) => t !== lang).slice(0, 2) });
    const s = new LiveSession({
      recordingId, lang, source: o.source, demoCues: o.source === 'demo' ? demoCues() : null, demoSpeed: o.demoSpeed || 2.2,
      onInterim: (t) => set({ interim: t }), onFinal, onStatus: (st) => set({ status: st }),
      onError: (code, kind) => {
        if (kind === 'archive') {
          whisper?.pause();
          set({ phase: 'paused', status: 'paused' });
          toast(`录音保存已暂停：${code}`, { kind: 'warn', ms: 10000 });
          return;
        }
        set({ status: 'error' });
        toast(`语音识别出错（${code}）。可改用“演示课堂”或导入转录。`, { kind: 'warn', ms: 9000 });
      },
    });
    try {
      await s.start();
    } catch (e) {
      releaseRecording('classroom');
      set({ ...INITIAL });
      throw e;
    }
    ses = s;
    whisper = null; whisperWarned = false;
    const wc = o.source === 'demo' ? null : whisperConfig();
    if (wc) {
      try {
        whisper = new WhisperLive({
          ...wc, stream: s.stream, language: lang, terms: glossary, elapsed: () => s.elapsed(), getLines: () => state.lines, refine: refineLine,
          onStatus: (w) => {
            set({ whisper: w });
            if (w.dead && !whisperWarned) { whisperWarned = true; toast(`Whisper 校对已停止，字幕继续使用浏览器识别：${w.err}`, { kind: 'warn', ms: 10000 }); }
          },
        });
        await whisper.start();
      } catch (e) { whisper = null; toast(`Whisper 校对没能启动（${e.message}），字幕继续使用浏览器识别`, { kind: 'warn', ms: 8000 }); }
    }
    set({ phase: 'running' });
    saveDraft();
    attach();
    return true;
  },
  retryTranslation() { translationQueue?.resume(); set({ trErr: null }); },
  pause() { if (state.phase !== 'running') return; ses.pause(); whisper?.pause(); set({ phase: 'paused' }); },
  resume() { if (state.phase !== 'paused') return; ses.resume(); whisper?.resume(); set({ phase: 'running' }); },
  mark() {
    if (state.phase !== 'running' || !ses) return;
    const t = ses.elapsed();
    marks.push({ t });
    set({ marks: marks.length, flash: `✓ 已标记 ${fmtTime(t)}` });
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => set({ flash: null }), 1600);
  },
  /** 结束并归档，返回新课时；没有识别到内容时返回 null */
  async stop() {
    if (!ses || state.phase === 'saving') return null;
    set({ phase: 'saving' });
    recapController?.abort();
    let wsum = null;
    if (whisper) { const w = whisper; whisper = null; const st = await w.finish(20000); if (st.refined) wsum = { model: getState().settings.whisperModel || DEFAULT_WHISPER_MODEL, refined: st.refined, at: Date.now() }; }
    await translationQueue?.drain();
    translationQueue?.close(); // 最后一批译文：尽力而为，不阻塞归档
    const s = ses;
    ses = null;
    detach();
    const { blob, mime, duration, recordingId } = await s.stop();
    releaseRecording('classroom');
    lastLog = s.log;
    const { lines, courseId, title, lang, source, notes } = state;
    const m = marks;
    marks = [];
    let lesson = null;
    if (lines.length || recordingId) {
      lesson = await actions.saveLive({ recordingId, courseId, title: title.trim() || '实时课堂', srcLang: lang, cues: lines.map(({ id, ...c }) => c), marks: m, notes: notes.map(stripNote), blob: source === 'demo' ? null : blob, mime, duration, recaps: doneRecaps(), whisper: wsum });
    }
    liveGeneration++;
    await actions.clearLiveDraft();
    set({ ...INITIAL });
    return lesson;
  },
  /** 放弃当前会话（不归档，草稿仍保留） */
  async abort() {
    if (!ses) return;
    saveDraft();
    recapController?.abort(); liveGeneration++;
    translationQueue?.close();
    detach();
    whisper?.abort(); whisper = null;
    const s = ses; ses = null;
    await s.stop();
    releaseRecording('classroom');
    lastLog = s.log;
    set({ ...INITIAL });
  },
  setTitle(title) { set({ title }); },

  // ---------- 课堂讲解 ----------
  recapNow() { return runRecap(true); },
  /** 失败的讲解卡重试：这一段重新来过 */
  retryRecap(id) {
    const r = state.recaps.find((x) => x.id === id);
    if (!r || recapBusy) return;
    recapIdx = Math.min(recapIdx, r.from);
    set({ recaps: state.recaps.filter((x) => x.id !== id) });
    return runRecap(true);
  },
  removeRecap(id) { set({ recaps: state.recaps.filter((x) => x.id !== id) }); saveDraft(); },

  // ---------- 课堂笔记：记下英语词/短语/一句话，自动给中文释义 ----------
  /** 记一条笔记。opts: { ctx: 这个词所在的字幕句, cue: 那句的序号 }。返回笔记；已经记过的词返回 null */
  addNote(text, opts = {}) {
    text = String(text || '').trim().replace(/\s+/g, ' ');
    if (!text || state.phase === 'idle') return null;
    const word = isTerm(text);
    if (word && state.notes.some((n) => n.text.toLowerCase() === text.toLowerCase())) { toast(`“${text}”已经记过了`); return null; }
    const n = { id: uid('n_'), t: ses ? ses.elapsed() : 0, text, kind: word ? 'word' : 'note', gloss: opts.gloss || '', src: opts.gloss ? 'recap' : '', ctx: opts.ctx || '', cue: opts.cue ?? state.lines.length - 1, loading: !opts.gloss };
    set({ notes: [...state.notes, n] }); // 按时间正序：新的在最后
    if (!opts.gloss) this._gloss(n.id); else saveDraft();
    return n;
  },
  async _gloss(id) {
    const n = state.notes.find((x) => x.id === id);
    if (!n) return;
    set({ notes: state.notes.map((x) => (x.id === id ? { ...x, loading: true } : x)) });
    const context = state.lines.slice(-4).map((l) => l.text);
    const generation = liveGeneration;
    const r = await lookupGloss(n.text, { context: n.ctx ? [...context.filter((c) => c !== n.ctx), n.ctx] : context, course: getCourse(state.courseId), settings: getState().settings });
    if (generation !== liveGeneration) return;
    set({ notes: state.notes.map((x) => (x.id === id ? { ...x, gloss: r.gloss || x.gloss, src: r.src, err: r.err || '', loading: false } : x)) });
    saveDraft();
  },
  refreshNote(id) { return this._gloss(id); },
  editNote(id, patch) { set({ notes: state.notes.map((x) => (x.id === id ? { ...x, ...patch } : x)) }); saveDraft(); },
  removeNote(id) { set({ notes: state.notes.filter((x) => x.id !== id) }); saveDraft(); },
};
