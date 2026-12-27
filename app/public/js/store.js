import { removeRecording, resetRecordingCaches } from './lib/recordings.js';
import { recordingOwner } from './lib/recording-lock.js';
// 应用状态 + 动作。所有写入走这里：先写 IndexedDB，成功后更新内存并通知订阅者。
import { useState, useEffect, useRef } from './h.js';
import { db, openDb, exportAll, importAll, clearAll } from './db.js';
import { uid } from './lib/util.js';
import { restoreBackup } from './lib/backup.js';
import { requestPersist } from './lib/storage.js';
import { buildSeed, DEFAULT_TAGS } from './lib/seed.js';
import { newSrs, review, queue } from './lib/srs.js';
import { segmentParts, applyAnchors, cueAt, estimateTimeline } from './lib/text.js';
import { titleParts, offlineNotes, offlineVocab, detectPatterns } from './lib/heuristics.js';
import { renamePart, mergeWithPrev, splitAt } from './lib/parts.js';
import { rulesFor, scanCorrections, applyCorrection, revertCorrection, DOMAIN, courseHints, appliedFromFx, mergeGlossary, liveRules } from './lib/glossary.js';
import { transcribeLesson, applyWhisperWords, revertWhisperCues } from './lib/retranscribe.js';
import { GROQ_BASE, DEFAULT_WHISPER_MODEL } from './lib/whisper.js';
import { runLongTask } from './lib/long-task.js';
import { ApiError } from './lib/errors.js';
import { byok } from './lib/byok.js';
import { getConfig, aiNotes, aiLanguage, aiGlossary, setApiConfig, aiAvailable, aiSelection, aiIdentity } from './lib/api.js';

/** 文字变了（Whisper 改写 / 还原）之后重建纠错记录：已采纳的按句子里的 fx 重新整理，忽略过的保留，其余重新扫描成待确认 */
function rebuildCorrections(cues, course, existing = []) {
  const applied = appliedFromFx(cues);
  const ignored = (existing || []).filter((c) => c.state === 'ignored');
  return [...applied, ...ignored, ...scanCorrections(cues, rulesFor(course), [...applied, ...ignored])];
}

export const DEFAULTS = {
  srcLang: 'en', targets: ['zh'], fontSize: 30, fadeOriginal: false, hideFillers: false, showTr: true,
  noteLang: 'zh', recordingAck: false, seeded: false, trLang: 'zh', blind: false,
  ttsMode: 'auto', ttsVoices: {}, keepAwake: true, float: null,
  accent: 'fr',     // 讲者口音：fr = 法语口音英语（让 AI 知道识别错误的规律）| none
  liveFix: true,    // 课中自动应用术语表里的"常被听成"纠错
  recapMin: 7,      // 课中每隔几分钟自动总结并讲解刚才的内容（0 = 关闭）
  whisperLive: false, // 课中用 Whisper（Groq）校对字幕：课堂音频会分段发送到云端转写。默认关闭
  whisperModel: 'whisper-large-v3-turbo',
  whisperAck: false,  // 已确认“音频会发送到 Groq”
};

// ---------- 状态 ----------
let state = {
  ready: false, dbMode: 'idb', courses: [], lessons: [], clips: [], tags: [], settings: { ...DEFAULTS },
  config: null, toasts: [], busy: {}, cuesRev: {}, route: parseRoute(), ui: { importOpen: false, shortcuts: false },
};
const subs = new Set();
export const getState = () => state;
export function setState(p) {
  state = { ...state, ...(typeof p === 'function' ? p(state) : p) };
  subs.forEach((f) => f(state));
}
export function useStore(sel = (s) => s) {
  const [, force] = useState(0);
  const selRef = useRef(sel);
  selRef.current = sel;
  const last = useRef();
  last.current = sel(state);
  useEffect(() => {
    const f = (s) => { if (!Object.is(selRef.current(s), last.current)) force((n) => n + 1); };
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return last.current;
}

// ---------- 路由 ----------
export function parseRoute(hash = location.hash) {
  const [path, qs = ''] = hash.replace(/^#\/?/, '').split('?');
  const seg = path.split('/').filter(Boolean);
  return { name: seg[0] || 'home', params: { id: seg[1] }, query: Object.fromEntries(new URLSearchParams(qs)), path: '/' + seg.join('/') };
}
export const navigate = (p) => { location.hash = '#' + p; };
export const lessonUrl = (id, q = {}) => `/lesson/${id}${Object.keys(q).length ? '?' + new URLSearchParams(q) : ''}`;

// ---------- 小工具 ----------
const replaceBy = (arr, item) => (arr.some((x) => x.id === item.id) ? arr.map((x) => (x.id === item.id ? item : x)) : [...arr, item]);
export const getLesson = (id) => state.lessons.find((l) => l.id === id);
export const getCourse = (id) => state.courses.find((c) => c.id === id);
/** 朗读偏好（传给 player.load） */
export const ttsPrefsFor = (lang, s = state.settings) => ({ mode: s.ttsMode || 'auto', voice: s.ttsVoices?.[lang] || '' });
export const dueClips = (clips = state.clips, now = Date.now()) => queue(clips, now);

export function toast(msg, { undo, kind = 'info', ms = 4500 } = {}) {
  const id = uid('t_');
  setState((s) => ({ toasts: [...s.toasts, { id, msg, undo, kind }] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ms);
}
export const dismissToast = (id) => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
const busy = (k, v) => setState((s) => ({ busy: { ...s.busy, [k]: v } }));

const tcache = new Map();
export async function getCues(lessonId) {
  if (tcache.has(lessonId)) return tcache.get(lessonId);
  const t = await db.get('transcripts', lessonId);
  const cues = t?.cues || [];
  tcache.set(lessonId, cues);
  return cues;
}

async function putLesson(l) {
  await db.put('lessons', l);
  setState((s) => ({ lessons: replaceBy(s.lessons, l) }));
  return l;
}
export async function saveCues(lessonId, cues) {
  await db.put('transcripts', { lessonId, cues });
  tcache.set(lessonId, cues);
  setState((s) => ({ cuesRev: { ...s.cuesRev, [lessonId]: (s.cuesRev[lessonId] || 0) + 1 } })); // 通知 Studio 刷新
  return cues;
}

/** 片段（按句索引）→ 时间区间 */
export function clipTimes(clip, cues) {
  const a = cues[Math.min(clip.startCue, cues.length - 1)], b = cues[Math.min(clip.endCue, cues.length - 1)];
  return a && b ? { start: a.start, end: b.end } : { start: 0, end: 0 };
}

// ---------- 启动 ----------
export async function boot() {
  const mode = await openDb();
  const [courses, lessons, clips, tags, kv] = await Promise.all(['courses', 'lessons', 'clips', 'tags', 'kv'].map((s) => db.all(s)));
  const saved = kv.find((k) => k.key === 'settings')?.value || {};
  const settings = { ...DEFAULTS, ...saved };
  setState({ dbMode: mode, courses, lessons, clips, tags, settings });
  if (!settings.seeded && !courses.length && !lessons.length) await loadSeed();
  getConfig().then((config) => { setApiConfig(config); setState({ config }); });
  window.addEventListener('hashchange', () => setState({ route: parseRoute() }));
  setState({ ready: true });
  if (mode === 'memory') toast('浏览器禁用了本地数据库（隐私模式？）：本次的修改在刷新后会丢失', { kind: 'warn', ms: 12000 });
}

export async function loadSeed() {
  const seed = buildSeed();
  for (const c of seed.courses) await db.put('courses', c);
  for (const l of seed.lessons) await db.put('lessons', l);
  for (const t of seed.transcripts) { await db.put('transcripts', t); tcache.set(t.lessonId, t.cues); }
  for (const c of seed.clips) await db.put('clips', c);
  for (const t of seed.tags) if (!state.tags.some((x) => x.id === t.id)) await db.put('tags', t);
  setState((s) => ({
    courses: [...s.courses, ...seed.courses], lessons: [...s.lessons, ...seed.lessons], clips: [...s.clips, ...seed.clips],
    tags: s.tags.length ? s.tags : seed.tags,
  }));
  await actions.setSetting('seeded', true);
}

// ---------- 动作 ----------
/** 数据被整体替换（导入备份）后，从 IndexedDB 重新读入内存状态 */
async function reloadAll() {
  tcache.clear();
  resetRecordingCaches();
  const [courses, lessons, clips, tags, kv] = await Promise.all(['courses', 'lessons', 'clips', 'tags', 'kv'].map((s) => db.all(s)));
  const saved = kv.find((k) => k.key === 'settings')?.value;
  setState({ courses, lessons, clips, tags, ...(saved ? { settings: { ...getState().settings, ...saved } } : {}) });
  await Promise.all([
    import('./lib/watch.js').then((m) => m.watch.reload()).catch(() => {}),
    import('./lib/practice.js').then((m) => m.practice.reload()).catch(() => {}),
  ]);
}

async function guardDataReplacement() {
  const {watchState} = await import('./lib/watch.js');
  const w = watchState();
  if (recordingOwner() || w.capture || w.disconnecting) throw new Error('请先结束并保存当前录制，再恢复备份或清空数据');
}

export const actions = {
  async setSetting(k, v) {
    const settings = { ...state.settings, [k]: v };
    setState({ settings });
    await db.put('kv', { key: 'settings', value: settings });
  },

  // ----- 课程 -----
  async createCourse({ name, term = '', srcLang = 'en', color }) {
    const c = { id: uid('c_'), name: name.trim() || '未命名课程', term, srcLang, color: color || ['#3b5bdb', '#0ca678', '#7048e8', '#e8590c', '#d6336c'][state.courses.length % 5], glossary: [], createdAt: Date.now() };
    await db.put('courses', c);
    setState((s) => ({ courses: [...s.courses, c] }));
    return c;
  },
  async updateCourse(id, patch) {
    const c = { ...getCourse(id), ...patch };
    await db.put('courses', c);
    setState((s) => ({ courses: replaceBy(s.courses, c) }));
    return c;
  },
  async deleteCourse(id) {
    for (const l of state.lessons.filter((x) => x.courseId === id)) await actions.deleteLesson(l.id, { silent: true });
    await db.del('courses', id);
    setState((s) => ({ courses: s.courses.filter((c) => c.id !== id) }));
  },
  async findOrCreateCourse(name, srcLang) {
    const n = (name || '').trim();
    return state.courses.find((c) => c.name.toLowerCase() === n.toLowerCase()) || actions.createCourse({ name: n || '未分类', srcLang });
  },

  // ----- 课时 -----
  /** 从导入草稿创建课时。audio 为可选 File。 */
  async importLesson({ draft, courseId, title, date, audio, sourceName }) {
    const id = uid('l_');
    const course = getCourse(courseId);
    const lesson = {
      id, courseId, title: title || draft.title, date: date || draft.date || new Date().toISOString().slice(0, 10), srcLang: draft.srcLang,
      duration: draft.duration, timeline: draft.timeline, hasAudio: !!audio, audioMime: audio?.type || '', parts: draft.parts, anchors: [],
      sourceName: sourceName || '', createdAt: Date.now(), stats: { sentences: draft.cues.length, words: draft.stats.words },
      corrections: scanCorrections(draft.cues, rulesFor(course)),
    };
    await saveCues(id, draft.cues);
    if (audio) await db.put('audio', { lessonId: id, blob: audio, mime: audio.type });
    await putLesson(lesson);
    return lesson;
  },

  /** 实时课堂归档 */
  async saveLive({ recordingId = null, courseId, title, srcLang, cues, marks, notes = [], recaps = [], blob, mime, duration, whisper = null }) {
    const id = uid('l_');
    const course = getCourse(courseId);
    const list = cues.map((c, i) => ({ ...c, i }));
    if (list.length) list[list.length - 1].end = Math.max(list.at(-1).end, duration);
    const parts = titleParts(list, segmentParts(list, { target: 500, min: 300, max: 900, tail: 80 }));
    const lesson = {
      id, courseId, title: title || '实时课堂', date: new Date().toISOString().slice(0, 10), srcLang, duration: Math.max(duration, list.at(-1)?.end || 0),
      timeline: 'real', recordingId, hasAudio: !!(blob || recordingId), audioMime: mime || '', parts, anchors: [], sourceName: 'live', createdAt: Date.now(),
      ...(whisper ? { whisper } : {}),            // { model, refined, at }：这节课的字幕有一部分是 Whisper 校对过的
      stats: { sentences: list.length, words: list.reduce((s, c) => s + c.text.split(/\s+/).length, 0) },
      // 课中已经自动改过的（fx）= 已采纳的纠错；其余照常扫描成待确认建议
      corrections: [...appliedFromFx(list), ...scanCorrections(list, rulesFor(course), appliedFromFx(list))],
      recaps: recaps.filter((r) => r.summary).map((r) => ({ id: r.id || uid('rc_'), t0: r.t0 || 0, t1: r.t1 || 0, from: Math.max(0, Math.min(r.from ?? 0, list.length - 1)), to: Math.max(0, Math.min(r.to ?? 0, list.length - 1)), title: r.title || '', summary: r.summary, keyPoints: r.keyPoints || [], explain: r.explain || [], language: r.language || [], source: r.source || 'ai', model: r.model || null })).sort((a, b) => a.t0 - b.t0),
      liveNotes: notes.map((n) => ({ id: n.id || uid('n_'), t: n.t || 0, text: n.text, kind: n.kind || 'word', gloss: n.gloss || '', ctx: n.ctx || '', cue: Math.max(0, Math.min(n.cue ?? 0, Math.max(0, list.length - 1))), status: 'new' })).sort((a, b) => a.t - b.t),
    };
    await saveCues(id, list);
    if (blob) await db.put('audio', { lessonId: id, blob, mime });
    if (blob) requestPersist();
    await putLesson(lesson);
    // 课中标记：按标记时刻映射到句子范围（约最近 15 秒）
    for (const m of marks) {
      if (!list.length) break;
      const end = cueAt(list, m.t);
      let start = end;
      while (start > 0 && list[start - 1].end >= m.t - 15) start--;
      await actions.addClip({ lessonId: id, kind: 'stuck', startCue: Math.max(0, Math.min(start, end)), endCue: end, source: 'live' });
    }
    return lesson;
  },

  async updateLesson(id, patch) { return putLesson({ ...getLesson(id), ...patch }); },
  /** 把课时移动到另一门课程：转录、录音、笔记、卡点、词汇都跟着课时走（它们都按课时 id 关联） */
  async moveLessons(ids, courseId) {
    for (const id of ids) await putLesson({ ...getLesson(id), courseId });
  },
  // ----- 片段（Part）编辑：只改 lesson.parts，句子与时间不变 -----
  async renamePart(lessonId, partId, title) { const l = getLesson(lessonId); const parts = renamePart(l.parts, partId, title); if (parts) await putLesson({ ...l, parts, partsEdited: true }); return !!parts; },
  async mergePart(lessonId, partId) { const l = getLesson(lessonId); const parts = mergeWithPrev(l.parts, partId); if (parts) await putLesson({ ...l, parts, partsEdited: true }); return !!parts; },
  async splitPart(lessonId, cueIdx) { const l = getLesson(lessonId); const parts = splitAt(l.parts, cueIdx); if (!parts) return null; await putLesson({ ...l, parts, partsEdited: true }); return parts.find((p) => p.startCue === cueIdx).id; }, // 返回新片段的 id
  async deleteLesson(id, { silent } = {}) {
    await removeRecording(getLesson(id)?.recordingId);
    await db.del('lessons', id); await db.del('transcripts', id); await db.del('audio', id);
    tcache.delete(id);
    const mine = state.clips.filter((c) => c.lessonId === id);
    for (const c of mine) await db.del('clips', c.id);
    setState((s) => ({ lessons: s.lessons.filter((l) => l.id !== id), clips: s.clips.filter((c) => c.lessonId !== id) }));
    if (!silent) toast('课时已删除');
  },
  async getAudio(lessonId) { return db.get('audio', lessonId); },
  /** 给已有课时绑定录音：按录音时长重标定估算时间轴 */
  async attachAudio(lessonId, file, duration) {
    const lesson = getLesson(lessonId);
    const cues = [...(await getCues(lessonId))].map((c) => ({ ...c }));
    await db.put('audio', { lessonId, blob: file, mime: file.type });
    if (lesson.timeline !== 'real' && duration > 0) {
      const anchors = lesson.anchors || [];
      if (anchors.length) applyAnchors(cues, anchors, duration);
      else estimateTimeline(cues, { duration });
      await saveCues(lessonId, cues);
    }
    if (lesson.recordingId) await removeRecording(lesson.recordingId).catch(() => {});
    await putLesson({ ...lesson, recordingId:null, hasAudio: true, audioMime: file.type, duration: duration || lesson.duration });
    requestPersist();
  },

  // ----- 时间轴校准 -----
  async addAnchor(lessonId, cueIdx, t) {
    const lesson = getLesson(lessonId);
    const anchors = [...(lesson.anchors || []).filter((a) => a.i !== cueIdx), { i: cueIdx, t }].sort((a, b) => a.i - b.i);
    const cues = (await getCues(lessonId)).map((c) => ({ ...c, anchor: anchors.some((a) => a.i === c.i) || undefined }));
    const total = applyAnchors(cues, anchors, lesson.duration);
    await saveCues(lessonId, cues);
    await putLesson({ ...lesson, anchors, timeline: 'calibrated', duration: Math.max(lesson.duration, total) });
    return cues;
  },
  async clearAnchors(lessonId) {
    const lesson = getLesson(lessonId);
    const cues = (await getCues(lessonId)).map((c) => { const { anchor, ...r } = c; return r; });
    const total = estimateTimeline(cues, { duration: lesson.hasAudio ? lesson.duration : 0 });
    await saveCues(lessonId, cues);
    await putLesson({ ...lesson, anchors: [], timeline: 'estimated', duration: lesson.hasAudio ? lesson.duration : total });
    return cues;
  },

  // ----- Whisper 重新转写（课后）-----
  /** 用 Groq 的 Whisper 重新转写这节课的录音，按句子改写文字（序号和时间不变；手动编辑过的句子不动；原识别文字保留，可还原） */
  async whisperLesson(lessonId, { onProgress, signal, maxDirect } = {}) {
    const lesson = getLesson(lessonId);
    if (!lesson?.hasAudio) throw new Error('这节课没有录音');
    if (lesson.timeline !== 'real') throw new Error('这节课的时间轴是估算或手动校准的，句子和录音对不上，不能自动改写（只有实时录制的课可以）');
    const e = byok.get('groq');
    if (!e?.key) throw new Error('需要先在“设置 → API 密钥”里保存 Groq 密钥');
    const rec = await db.get('audio', lessonId);
    if (!rec?.blob) throw new Error('找不到这节课的录音');
    const course = getCourse(lesson.courseId);
    const s = state.settings;
    const model = s.whisperModel || DEFAULT_WHISPER_MODEL;
    const r = await transcribeLesson({ blob: rec.blob, duration: lesson.duration, key: e.key, base: byok.baseOverride('groq') || GROQ_BASE, model, language: lesson.srcLang, terms: (course?.glossary || []).map((g) => g.term), onProgress, signal, maxDirect });
    if (!r.words.length) throw new Error('Whisper 没有从这段录音里听出文字（可能录音是静音，或者声音太小）');
    const cues = (await getCues(lessonId)).map((c) => ({ ...c }));
    const rules = lesson.srcLang === 'en' && s.liveFix !== false ? liveRules(course) : [];
    const a = applyWhisperWords(cues, r.words, { rules });
    await saveCues(lessonId, a.cues);
    await putLesson({ ...lesson, whisper: { model, refined: a.refined, changed: a.changed, at: Date.now(), mode: r.mode }, corrections: rebuildCorrections(a.cues, course, lesson.corrections) });
    return { refined: a.refined, changed: a.changed, kept: a.kept, total: cues.length, words: r.words.length, mode: r.mode, requests: r.requests, dropped: r.dropped };
  },
  /** 还原为 Whisper 之前的识别文字 */
  async revertWhisper(lessonId) {
    const lesson = getLesson(lessonId);
    const course = getCourse(lesson.courseId);
    const a = revertWhisperCues((await getCues(lessonId)).map((c) => ({ ...c })));
    await saveCues(lessonId, a.cues);
    const { whisper, ...rest } = lesson;
    await putLesson({ ...rest, corrections: rebuildCorrections(a.cues, course, lesson.corrections) });
    return a.reverted;
  },

  // ----- 句子编辑 -----
  async editCue(lessonId, idx, text) {
    const cues = (await getCues(lessonId)).map((c) => (c.i === idx ? { ...c, text, raw: c.raw ?? c.text, edited: true } : c));
    await saveCues(lessonId, cues);
    return cues;
  },
  async setCueTranslations(lessonId, patches) {
    const m = new Map(patches.map((p) => [p.i, p.tr]));
    const cues = (await getCues(lessonId)).map((c) => (m.has(c.i) ? { ...c, tr: { ...c.tr, ...m.get(c.i) } } : c));
    await saveCues(lessonId, cues);
    return cues;
  },

  // ----- 片段 / 卡点 -----
  async addClip(p) {
    const clip = {
      id: uid('cl_'), kind: 'stuck', reason: '', note: '', tags: [], status: 'open', source: 'manual', createdAt: Date.now(),
      ...p, practice: p.practice ?? (p.kind ?? 'stuck') === 'stuck', srs: newSrs(),
    };
    await db.put('clips', clip);
    setState((s) => ({ clips: [...s.clips, clip] }));
    return clip;
  },
  async updateClip(id, patch) {
    const clip = { ...state.clips.find((c) => c.id === id), ...patch };
    await db.put('clips', clip);
    setState((s) => ({ clips: replaceBy(s.clips, clip) }));
    return clip;
  },
  async deleteClip(id) {
    await db.del('clips', id);
    setState((s) => ({ clips: s.clips.filter((c) => c.id !== id) }));
  },
  async rateClip(id, rating, extra) {
    const clip = state.clips.find((c) => c.id === id);
    const { srs, status } = review(clip.srs, rating, extra);
    return actions.updateClip(id, { srs, status });
  },

  // ----- 标签 -----
  async addTag(name, color) {
    const t = { id: uid('tag_'), name: name.trim(), color };
    await db.put('tags', t);
    setState((s) => ({ tags: [...s.tags, t] }));
    return t;
  },
  async deleteTag(id) {
    await db.del('tags', id);
    setState((s) => ({ tags: s.tags.filter((t) => t.id !== id) }));
    for (const c of state.clips.filter((c) => c.tags?.includes(id))) await actions.updateClip(c.id, { tags: c.tags.filter((t) => t !== id) });
  },

  // ----- 笔记 -----
  async runNotes(lessonId, options = {}) { return runAnalysis('notes', lessonId, options); },
  pauseAnalysis(lessonId, kind) { activeAnalyses.get(`${kind}:${lessonId}`)?.abort(); },
  async setUserNotes(lessonId, text) {
    const l = getLesson(lessonId);
    await putLesson({ ...l, notes: { ...(l.notes || { source: 'none', keyPoints: [], concepts: [], formulas: [], emphasized: [], questions: [], overview: '' }), userNotes: text } });
  },
  async setPartSummary(lessonId, partId, summary) {
    const l = getLesson(lessonId);
    await putLesson({ ...l, parts: l.parts.map((p) => (p.id === partId ? { ...p, summary } : p)) });
  },

  // ----- 语言拆解 -----
  async runLanguage(lessonId, options = {}) { return runAnalysis('language', lessonId, options); },
  async setVocabStatus(lessonId, term, status) {
    const l = getLesson(lessonId);
    if (l.language?.vocab?.some((v) => v.term === term)) { await putLesson({ ...l, language: { ...l.language, vocab: l.language.vocab.map((v) => (v.term === term ? { ...v, status } : v)) } }); return; }
    await putLesson({ ...l, liveNotes: (l.liveNotes || []).map((n) => (n.text === term ? { ...n, status } : n)) });
  },
  // ----- 课堂笔记（课后在 Studio 里查看/修改）-----
  async editLiveNote(lessonId, noteId, patch) { const l = getLesson(lessonId); await putLesson({ ...l, liveNotes: (l.liveNotes || []).map((n) => (n.id === noteId ? { ...n, ...patch } : n)) }); },
  async removeRecap(lessonId, recapId) { const l = getLesson(lessonId); await putLesson({ ...l, recaps: (l.recaps || []).filter((r) => r.id !== recapId) }); },
  async removeLiveNote(lessonId, noteId) { const l = getLesson(lessonId); await putLesson({ ...l, liveNotes: (l.liveNotes || []).filter((n) => n.id !== noteId) }); },
  // ----- 课程术语表：根据课程背景（题目 / 目录 / 大纲）用 AI 生成 -----
  async generateGlossary(courseId) {
    const course = getCourse(courseId);
    const key = `glossary:${courseId}`;
    busy(key, true);
    try {
      const h = courseHints(course, state.settings);
      const r = await aiGlossary({ course: course.name, background: course.background || '', existing: h.glossary, accent: h.accent });
      const m = mergeGlossary(course.glossary || [], r.terms);
      await actions.updateCourse(courseId, { glossary: m.glossary });
      return m;
    } finally { busy(key, false); }
  },
  /** 重新扫描纠错建议（术语表变化后） */
  async rescanCorrections(lessonId) {
    const l = getLesson(lessonId), course = getCourse(l.courseId), cues = await getCues(lessonId);
    const fresh = scanCorrections(cues, rulesFor(course), l.corrections || []);
    await putLesson({ ...l, corrections: [...(l.corrections || []), ...fresh] });
    return fresh.length;
  },
  /** 设置某条纠错的状态：pending / applied / ignored。applied 会改写全文并保留 raw。 */
  async setCorrection(lessonId, wrong, next) {
    const l = getLesson(lessonId);
    let cues = (await getCues(lessonId)).map((c) => ({ ...c, fx: c.fx ? [...c.fx] : undefined }));
    const corr = l.corrections.find((c) => c.wrong === wrong);
    if (!corr || corr.state === next) return;
    if (next === 'applied') applyCorrection(cues, corr);
    else if (corr.state === 'applied') revertCorrection(cues, corr);
    cues.forEach((c) => { if (c.fx === undefined) delete c.fx; });
    await saveCues(lessonId, cues);
    await putLesson({ ...l, corrections: l.corrections.map((c) => (c.wrong === wrong ? { ...c, state: next } : c)) });
  },
  async applyAllCorrections(lessonId) {
    const l = getLesson(lessonId);
    for (const c of l.corrections.filter((c) => c.state === 'pending')) await actions.setCorrection(lessonId, c.wrong, 'applied');
  },

  // ----- 搜索 -----
  async search(q, limit = 120) {
    q = q.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    for (const l of state.lessons) {
      const cues = await getCues(l.id);
      for (const c of cues) {
        if (c.text.toLowerCase().includes(q) || c.tr?.zh?.toLowerCase().includes(q) || c.tr?.fr?.toLowerCase().includes(q)) {
          out.push({ lessonId: l.id, courseId: l.courseId, i: c.i, start: c.start, text: c.text, tr: c.tr });
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  },

  // ----- 数据 -----
  async exportData() { return exportAll(); },
  async importData(json) {
    await guardDataReplacement();
    await importAll(json);
    await reloadAll();
  },
  /** 从备份文件恢复（.zip 完整备份含录音；.json 只有文字，不会动现有录音）。会替换当前全部数据 */
  async restoreBackup(file, opts) {
    await guardDataReplacement();
    const r = await restoreBackup(file, opts);
    await reloadAll();
    return r;
  },
  async resetAll() {
    await guardDataReplacement();
    await clearAll();
    tcache.clear();
    resetRecordingCaches();
    setState({ courses: [], lessons: [], clips: [], tags: [], settings: { ...DEFAULTS, seeded: true } });
    await db.put('kv', { key: 'settings', value: { ...DEFAULTS, seeded: true } });
    for (const t of DEFAULT_TAGS) await db.put('tags', t);
    setState({ tags: DEFAULT_TAGS });
    await Promise.all([
      import('./lib/watch.js').then((m) => m.watch.reload()).catch(() => {}),
      import('./lib/practice.js').then((m) => m.practice.reload()).catch(() => {}),
    ]);
  },
  async removeSamples() {
    for (const l of state.lessons.filter((x) => x.sample)) await actions.deleteLesson(l.id, { silent: true });
    for (const c of state.courses.filter((x) => x.sample)) { await db.del('courses', c.id); }
    setState((s) => ({ courses: s.courses.filter((c) => !c.sample) }));
    toast('示例数据已删除');
  },
  setUi(patch) { setState((s) => ({ ui: { ...s.ui, ...patch } })); },
  /** 浏览器密钥变化后让依赖 AI 可用性的界面重新渲染 */
  touchConfig() { setState((s) => ({ config: { ...(s.config || {}) } })); },
};

// 笔记字段更新（概览等）
actions.updateNotes = async (lessonId, patch) => {
  const l = getLesson(lessonId);
  await putLesson({ ...l, notes: { ...(l.notes || { source: 'none', keyPoints: [], concepts: [], formulas: [], emphasized: [], questions: [], overview: '', userNotes: '' }), ...patch } });
};

// 手动把一个词加入课时词汇（例如听写时漏听的词）；离线词典里有则带上释义
actions.addVocabTerm = async (lessonId, term, cue, { gloss = '', context = '' } = {}) => {
  const l = getLesson(lessonId);
  const t = term.trim();
  if (!t) return false;
  const lang = l.language || { source: 'manual', generatedAt: Date.now(), vocab: [], patterns: [] };
  const found = lang.vocab.find(v => v.term.toLowerCase() === t.toLowerCase());
  if (found) { if (gloss && gloss !== found.def?.zh) await putLesson({ ...l, language: { ...lang, vocab: lang.vocab.map(v => v === found ? { ...v, def: { ...v.def, zh: gloss } } : v) } }); return false; }
  const d = DOMAIN.find((x) => x.term === t.toLowerCase() || x.aliases.includes(t.toLowerCase()));
  const item = { term: d?.term || t, pos: d?.pos || '', kind: 'term', def: { ...(d?.def || { zh: '', en: '', fr: '' }), ...(gloss ? { zh: gloss } : {}) }, context, cue, count: 1, heardAs: [], status: 'new', manual: true };
  await putLesson({ ...l, language: { ...lang, vocab: [item, ...lang.vocab] } });
  return true;
};

// 实时课堂草稿（每 30 秒落盘，意外关闭后可恢复为课时）
actions.saveLiveDraft = (draft) => db.put('kv', { key: 'liveDraft', value: draft });
actions.getLiveDraft = async () => (await db.get('kv', 'liveDraft'))?.value || null;
actions.clearLiveDraft = () => db.del('kv', 'liveDraft');

// 分段任务只在完成后替换结果；暂停/失败保留旧笔记与检查点。用最新课时对象合并，保护用户编辑。
const activeAnalyses = new Map();
async function runAnalysis(kind, lessonId, { force = false } = {}) {
  const jobKey = `${kind}:${lessonId}`, busyKey = `${kind === 'notes' ? 'notes' : 'lang'}:${lessonId}`;
  if (activeAnalyses.has(jobKey)) return;
  if (state.busy[`notes:${lessonId}`] || state.busy[`lang:${lessonId}`]) return toast('请先完成或暂停本课的另一个整理任务');
  const ctl = new AbortController(); activeAnalyses.set(jobKey, ctl); busy(busyKey, true);
  const execute = async () => {
    const lesson = getLesson(lessonId), course = getCourse(lesson.courseId), cues = await getCues(lessonId);
    const input = cues.map((c) => ({ i: c.i, t: c.text }));
    const selection = aiSelection(), identity = aiIdentity(selection);
    const generation = (lesson.aiJobs?.[kind]?.generation || 0) + (force ? 1 : 0);
    let writes = Promise.resolve();
    const update = (progress) => {
      writes = writes.catch(() => {}).then(async () => {
        const l = getLesson(lessonId); if (!l) return;
        await putLesson({ ...l, aiJobs: { ...l.aiJobs, [kind]: { ...progress, generation, identity, updatedAt: Date.now() } } });
      }); return writes;
    };
    let result;
    if (aiAvailable()) {
      result = await runLongTask(kind, { course: course?.name, title: lesson.title, noteLang: state.settings.noteLang, explainLang: state.settings.noteLang, cues: input, ...courseHints(course, state.settings) }, {
        identity, jobId: `${lessonId}:${kind}`, generation, signal: ctl.signal, onProgress: update,
        cache: { get: async (key) => (await db.get('kv', key))?.value, put: (key, value) => db.put('kv', { key, value }) },
        runChunk: (p, opts) => (kind === 'notes' ? aiNotes : aiLanguage)(p, { ...opts, selection }),
      });
    } else {
      if (kind === 'notes') { const off = offlineNotes(cues, lesson.parts); result = { notes: { ...off, parts: lesson.parts.map((p) => ({ ...p, summary: p.summary || off.partSummaries[p.id] || '' })) } }; }
      else result = { language: { vocab: offlineVocab(cues, course?.glossary || []), patterns: detectPatterns(cues), corrections: [] } };
    }
    if (ctl.signal.aborted) throw new ApiError('abort', '已暂停，进度已保存');
    if (JSON.stringify(input) !== JSON.stringify((await getCues(lessonId)).map((c) => ({ i: c.i, t: c.text })))) throw new ApiError('changed', '处理期间课文已修改。旧检查点已保留，请重新生成以使用最新课文。');
    const current = getLesson(lessonId); if (!current) return;
    const source = result.model ? 'claude' : 'offline';
    if (kind === 'notes') {
      const n = result.notes;
      const parts = n.parts?.length && !current.partsEdited ? n.parts.map((part, k) => ({ id: `p${k + 1}`, title: part.title || `Part ${k + 1}`, startCue: part.startCue, endCue: (n.parts[k + 1]?.startCue ?? cues.length) - 1, summary: part.summary })) : current.parts;
      await putLesson({ ...current, parts, notes: { ...n, source, model: result.model, generatedAt: Date.now(), userNotes: current.notes?.userNotes || '' } });
    } else {
      const prevVocab = current.language?.vocab || [];
      const previous = new Map(prevVocab.map((v) => [v.term.toLowerCase(), v]));
      const l = result.language;
      const mergedVocab = l.vocab.map((v) => {
        const old = previous.get(v.term.toLowerCase());
        return { ...v, status: old?.status || v.status || 'new', ...(old?.manual ? { manual: true } : {}), ...(old?.context && !v.context ? { context: old.context } : {}) };
      });
      const haveTerms = new Set(mergedVocab.map((v) => v.term.toLowerCase()));
      for (const old of prevVocab) if (old.manual && !haveTerms.has(old.term.toLowerCase())) mergedVocab.push(old);
      const corrections = [...(current.corrections || [])], seen = new Set(corrections.map((c) => c.wrong.toLowerCase()));
      for (const c of [...scanCorrections(cues, rulesFor(course), corrections), ...l.corrections]) { if (!seen.has(c.wrong.toLowerCase())) { seen.add(c.wrong.toLowerCase()); corrections.push({ ...c, src: source }); } }
      await putLesson({ ...current, corrections, language: { ...l, vocab: mergedVocab, source, model: result.model, generatedAt: Date.now() } });
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request(`lectureloop.job.${lessonId}`, { ifAvailable: true }, (lock) => { if (!lock) throw new ApiError('busy', '另一个标签页正在整理这节课，请在那里查看进度'); return execute(); });
    else await execute();
  } catch (e) {
    const l = getLesson(lessonId);
    if (l && e.code !== 'busy') await putLesson({ ...l, aiJobs: { ...l.aiJobs, [kind]: { ...l.aiJobs?.[kind], state: 'paused', message: e.message, updatedAt: Date.now() } } });
    toast(e.code === 'abort' ? '已暂停；已完成的分段会在下次继续时复用。' : `整理已暂停：${e.message}。已完成分段与原有笔记均已保留。`, { kind: 'warn', ms: 10000 });
  } finally { activeAnalyses.delete(jobKey); busy(busyKey, false); }
}
