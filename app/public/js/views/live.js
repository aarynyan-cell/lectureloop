// 上课模式（展示层）：录音会话由全局控制器 lib/live.js 持有，切换页面不会中断。
import { html, useState, useEffect, useRef } from '../h.js';
import { useStore, actions, navigate, lessonUrl, toast, getCourse } from '../store.js';
import { asrSupported, micSupported } from '../lib/asr.js';
import { translateAvailable } from '../lib/api.js';
import { live, useLive, liveElapsed, getLive, whisperConfig } from '../lib/live.js';
import { byok } from '../lib/byok.js';
import { fmtTime, fmtDate } from '../lib/util.js';
import { RecapCard } from '../components/recap.js';
import { usePref, Splitter, PaneHead, Toc, useListScroll } from '../components/panes.js';
import { byTime, recapTitle, clampWidth, clampRatio, widthFromPointer, ratioFromPointer } from '../lib/panes.js';
import { rangeLabel } from '../lib/recap.js';
import { Modal, LANGS, useHotkeys } from '../components/ui.js';
import { SpeakerPanel, SpeakerBadge } from '../components/speakers.js';
import { removeRecording } from '../lib/recordings.js';
import { NewCourse } from './library.js';

export const STATUS = { listening: '● 识别中', reconnecting: '重连中…', network: '网络波动，重试中', paused: '已暂停', 'demo-end': '演示结束，可点“结束并归档”', 'no-asr': '仅录音' };

/** 录音计时（自己每 500ms 刷新，不拖累整页） */
export function RecTimer({ demo }) {
  const phase = useLive((s) => s.phase);
  const [, force] = useState(0);
  useEffect(() => { const t = setInterval(() => force((n) => n + 1), 500); return () => clearInterval(t); }, []);
  const on = phase === 'running';
  return html`<span class=${'rec' + (on ? '' : ' off')} aria-live="off"><i></i>${demo ? 'DEMO' : phase === 'paused' ? 'PAUSED' : on ? 'REC' : ''} ${fmtTime(liveElapsed())}</span>`;
}

/** 结束并归档（上课页与全局录音条共用）：归档后跳到新课时 */
export async function finishLive() {
  const lesson = await live.stop();
  if (!lesson) { toast('没有识别到任何内容，未归档'); return; }
  toast(`已归档：${lesson.stats.sentences} 句`);
  navigate(lessonUrl(lesson.id));
}

/** 已提交的字幕历史：只在 lines 变化时重绘（不随每次临时字幕更新重绘），保证长时间上课也流畅 */
/** 把一句话切成 [文字, 是不是单词]，单词可以点（点一下就记进课堂笔记）。正则切分，比 Intl.Segmenter 快，长课也不卡 */
const WORD = /(\p{L}[\p{L}\p{M}'’-]*)/u;
const words = (text) => text.split(WORD).map((t, i) => (i % 2 ? html`<span class="w" data-w=${t}>${t}</span>` : t));

function Lines({ targets }) {
  const lines = useLive((s) => s.lines);
  const recordingId=useLive(s=>s.recordingId);
  const n = lines.length;
  return html`${lines.map((l, k) => html`<div class=${'ln' + (k < n - 2 ? ' old' : '') + (l.ws ? ' ws' : '')} key=${l.id} data-k=${k}>
    <span class="ts mono" title=${l.ws ? 'Whisper 已校对这句' : ''}>${fmtTime(l.start)}${l.ws ? ' ✓' : ''}</span>
    <div class="o"><${SpeakerBadge} recordingId=${recordingId} cue=${l} editable=${false}/> ${words(l.text)}</div>
    ${targets.map((t, i) => (l.tr?.[t] ? html`<div class=${'tr' + (i ? ' tr2' : '')} style="font-size:.62em">${l.tr[t]}</div>` : ''))}
  </div>`)}`;
}
function Interim() {
  const interim = useLive((s) => s.interim);
  return interim ? html`<div class="ln interim"><div class="o">${interim}</div></div>` : null;
}

/** 窗口布局的默认值：存在这台浏览器里（拖动调整、折叠都会记住） */
export const LIVE_LAYOUT = { sideW: 380, ratio: 0.5, stage: true, side: true, notes: true, recaps: true, tocN: true, tocR: true };
const TOC_MIN_RECAPS = 2, TOC_MIN_NOTES = 3;   // 太少的时候不需要目录

/** 上课页右侧：两个可折叠、可拖动调整高度的窗口——课堂笔记（上）和课堂讲解（下），都按时间正序 */
function LiveSide({ lay, setLay, resetLay, onJump, unread, style }) {
  const sideRef = useRef();
  const nNotes = useLive((s) => s.notes.length);
  const done = useLive((s) => s.recaps.filter((r) => r.summary).length);

  const both = lay.notes && lay.recaps;
  const grow = (open, r) => (open ? (both ? `flex:${r} 1 0` : 'flex:1 1 0') : 'flex:none');
  const onDrag = (x, y) => {
    const rect = sideRef.current?.getBoundingClientRect();
    if (rect) setLay({ ratio: clampRatio(ratioFromPointer(y, rect), rect.height) }, false);
  };
  const onNudge = (d) => { const rect = sideRef.current?.getBoundingClientRect(); if (rect) setLay((c) => ({ ratio: clampRatio(c.ratio + d / rect.height, rect.height) }), false); };
  const toggle = (k, other) => setLay((c) => (c[k] && !c[other] ? { [k]: false, [other]: true } : { [k]: !c[k] }));

  return html`<aside id="live-side" class=${'live-side live-notes' + (lay.side ? '' : ' folded')} style=${style} ref=${sideRef} aria-label="课堂笔记与讲解">
    <section class=${'lpane' + (lay.notes ? '' : ' folded')} style=${grow(lay.notes, lay.ratio)} aria-label="课堂笔记">
      <${PaneHead} id="pane-notes" icon="📝" title="笔记" count=${nNotes} open=${lay.notes} onToggle=${() => toggle('notes', 'recaps')} />
      ${lay.notes ? html`<${LiveNotes} lay=${lay} setLay=${setLay} />` : ''}
    </section>
    ${both ? html`<${Splitter} id="split-side" dir="h" label="笔记窗与讲解窗之间的分隔条（上下拖动，或用上下方向键）" value=${Math.round(lay.ratio * 100)} onDrag=${onDrag} onEnd=${() => setLay({})} onNudge=${onNudge} onReset=${() => resetLay(['ratio'])} />` : ''}
    <section class=${'lpane' + (lay.recaps ? '' : ' folded')} style=${grow(lay.recaps, 1 - lay.ratio)} aria-label="课堂讲解">
      <${PaneHead} id="pane-recaps" icon="🧠" title="讲解" count=${done} open=${lay.recaps} onToggle=${() => toggle('recaps', 'notes')} dot=${unread && lay.side} />
      ${lay.recaps ? html`<${LiveRecaps} lay=${lay} setLay=${setLay} onJump=${onJump} />` : ''}
    </section>
  </aside>`;
}

/** 有没有没看过的新讲解：讲解窗开着（看得见）就算看过；没开着时提醒一下（不抢焦点、不打断听课） */
function useUnread(recaps, watching) {
  const done = recaps.filter((r) => r.summary).length;
  const [seen, setSeen] = useState(0);
  useEffect(() => { if (watching || done < seen) setSeen(done); }, [watching, done]);
  const prev = useRef(done);
  useEffect(() => { if (done > prev.current && !watching) toast('新的段落讲解已生成（右侧“讲解”）', { ms: 2500 }); prev.current = done; }, [done]);
  return !watching && done > seen;
}

/** 列表窗口里“有 N 条新的 / 回到最新”小按钮 */
const Latest = ({ away, onClick, what }) => (away > 0 ? html`<button class="to-latest-s" onClick=${onClick}>↓ ${away} 条新${what}，回到最新</button>` : null);

/** 课堂讲解：每隔几分钟自动总结并讲解刚才的内容（中文总结 + 要点 + 难点讲解 + 英语词汇/表达/易听错）。按时间正序，最新的在最下面。也可以随时点“现在总结” */
function LiveRecaps({ lay, setLay, onJump }) {
  const recaps = useLive((s) => s.recaps);
  const settings = useStore((s) => s.settings);
  const list = byTime(recaps, 't0');
  const sc = useListScroll(list.map((r) => r.id));
  const [fold, setFold] = useState(() => new Set());
  const flip = (id) => setFold((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allFolded = list.length > 0 && list.every((r) => fold.has(r.id));
  const note = (phrase, meaning, cue) => { if (live.addNote(phrase, { gloss: meaning, ctx: getLive().lines[cue]?.text || '', cue })) toast(`已记下：${phrase}`, { ms: 1400 }); };
  const opts = [0, 5, 7, 10];
  if (!opts.includes(+settings.recapMin)) opts.push(+settings.recapMin);
  const items = list.map((r, k) => ({ id: r.id, n: k + 1, label: r.summary ? recapTitle(r) || '（未命名）' : r.loading ? '生成中…' : '生成失败', sub: rangeLabel(r.t0, r.t1), title: r.summary || '' }));
  const pick = (id) => { setFold((c) => { if (!c.has(id)) return c; const n = new Set(c); n.delete(id); return n; }); setTimeout(() => sc.goto(id), 0); };
  return html`<div class="lp-body rc-wrap" id="pane-recaps-body">
    <div class="rc-tools">
      <label class="row small">自动讲解 <select id="recap-interval" value=${settings.recapMin} onChange=${(e) => actions.setSetting('recapMin', +e.target.value)} aria-label="自动讲解间隔">${opts.map((m) => html`<option value=${m}>${m === 0 ? '关闭' : `每 ${m} 分钟`}</option>`)}</select></label>
      <span class="row">
        ${list.length > 1 ? html`<button class="btn sm ghost" id="recap-fold-all" onClick=${() => setFold(allFolded ? new Set() : new Set(list.map((r) => r.id)))}>${allFolded ? '全部展开' : '全部折叠'}</button>` : ''}
        <button class="btn sm primary" id="recap-now" onClick=${() => live.recapNow()}>现在总结</button>
      </span>
    </div>
    <div class="tiny muted rc-hint">${+settings.recapMin > 0 ? `每 ${settings.recapMin} 分钟（按讲课时间）自动总结并讲解刚讲过的这一段；` : '自动讲解已关闭；'}听不懂的时候随时点“现在总结”。</div>
    ${list.length >= TOC_MIN_RECAPS ? html`<${Toc} id="toc-recaps" title="目录" items=${items} activeId=${sc.active} onPick=${pick} open=${lay.tocR} onToggle=${() => setLay({ tocR: !lay.tocR })} />` : ''}
    <div class="lp-scroll">
      <div class="rc-list" ref=${sc.ref}>${list.length ? list.map((r, k) => html`<${RecapCard} key=${r.id} r=${r} n=${k + 1} open=${!fold.has(r.id)} onToggle=${() => flip(r.id)} onJump=${onJump} onNote=${note} onRetry=${() => live.retryRecap(r.id)} extra=${html`<button class="x" aria-label="删除这张讲解" title="删除" onClick=${() => live.removeRecap(r.id)}>✕</button>`} />`) : html`<div class="muted small" style="padding:8px 2px">上课后每隔几分钟，这里会出现一张讲解卡：<b>总结</b>刚才讲了什么、<b>讲解</b>难点、列出值得学的<b>英语词汇和表达</b>（含容易听错的）。</div>`}</div>
      <${Latest} away=${sc.away} onClick=${sc.toLatest} what="讲解" />
    </div>
  </div>`;
}

/** 课堂笔记：记下英语词 / 短语 / 一句话，自动给中文释义（课程术语表 → 内置词典 → AI / 翻译）。按时间正序，新的在最下面。下课随课时一起保存 */
function LiveNotes({ lay, setLay }) {
  const notes = useLive((s) => s.notes);
  const list = byTime(notes, 't');
  const sc = useListScroll(list.map((n) => n.id));
  const [text, setText] = useState('');
  const [sel, setSel] = useState('');
  useEffect(() => {
    const f = () => setSel((window.getSelection()?.toString() || '').trim().replace(/\s+/g, ' ').slice(0, 80));
    document.addEventListener('selectionchange', f);
    return () => document.removeEventListener('selectionchange', f);
  }, []);
  const add = () => { if (!text.trim()) return; if (live.addNote(text)) { setText(''); sc.toLatest(); } };
  const items = list.map((n) => ({ id: n.id, label: n.text.length > 22 ? n.text.slice(0, 21) + '…' : n.text, sub: fmtTime(n.t), title: n.gloss || '' }));
  return html`<div class="lp-body nt-pane" id="pane-notes-body">
    <div class="nt-add">
      <input id="note-input" value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} placeholder="记下英语词或一句话，回车添加" aria-label="记笔记" autocomplete="off" />
      <button class="btn sm primary" disabled=${!text.trim()} onClick=${add}>记下</button>
    </div>
    <div class="nt-tools">
      <button class="btn sm" id="note-sel" disabled=${!sel} title=${sel ? `记下选中的文字：${sel}` : '先在字幕里选中一段文字'} onMouseDown=${(e) => e.preventDefault()} onClick=${() => { if (live.addNote(sel)) window.getSelection()?.removeAllRanges(); }}>＋ 记下选中的字幕</button>
      <span class="tiny muted">也可以直接点字幕里的单词</span>
    </div>
    ${list.length >= TOC_MIN_NOTES ? html`<${Toc} id="toc-notes" title="目录" variant="chips" items=${items} activeId=${sc.active} onPick=${sc.goto} open=${lay.tocN} onToggle=${() => setLay({ tocN: !lay.tocN })} />` : ''}
    <div class="lp-scroll">
      <div class="nt-list" ref=${sc.ref}>${list.length ? list.map((n) => html`<div class="note" key=${n.id} data-id=${n.id} title=${n.ctx ? `出处：${n.ctx}` : ''}>
          <div class="nt-top"><b class="nt-text">${n.text}</b><span class="tiny mono muted">${fmtTime(n.t)}</span>
            <button class="x" aria-label="删除这条笔记" title="删除" onClick=${() => live.removeNote(n.id)}>✕</button></div>
          <div class=${'nt-gloss' + (n.gloss ? '' : ' none')}>${n.loading ? html`<span class="spin"></span> 查询中…` : n.gloss ? html`<span onDblClick=${() => { const g = prompt('修改中文释义', n.gloss); if (g != null) live.editNote(n.id, { gloss: g.trim() }); }}>${n.gloss}</span>` : html`<span class="muted">${n.err || '（暂无释义）'}</span> <button class="btn sm ghost" onClick=${() => live.refreshNote(n.id)}>重试</button>`}</div>
        </div>`) : html`<div class="muted small" style="padding:8px 2px">听到不熟悉的词，点字幕里的单词，或在上面输入。中文释义会自动出现，下课后保存在这节课里。</div>`}</div>
      <${Latest} away=${sc.away} onClick=${sc.toLatest} what="笔记" />
    </div>
  </div>`;
}

export function Live({ route }) {
  const courses = useStore((s) => s.courses);
  const settings = useStore((s) => s.settings);
  const config = useStore((s) => s.config);
  const L = useLive();

  const [courseId, setCourseId] = useState(() => route.query.course || (courses.some((c) => c.id === settings.lastCourse) ? settings.lastCourse : courses[0]?.id) || '');
  const course = courses.find((c) => c.id === courseId);
  const [lang, setLang] = useState(course?.srcLang || settings.srcLang);
  const [title, setTitle] = useState(`实时课堂 ${fmtDate(Date.now())}`);
  const [ack, setAck] = useState(false);
  const [newCourse, setNewCourse] = useState(false);
  const [peek, setPeek] = useState(false);
  const [draft, setDraft] = useState(null);
  const stage = useRef();
  const [lay, setLay, resetLay] = usePref('ll.layout.live', LIVE_LAYOUT);
  const mainRef = useRef();
  const unread = useUnread(L.recaps, lay.side && lay.recaps);

  const running = L.phase !== 'idle';
  const showLang = running ? L.lang : lang;
  const targets = (running ? L.targets : settings.targets.filter((t) => t !== (lang)).slice(0, 2));
  const canMic = asrSupported() && micSupported();
  const hasGroq = !!byok.get('groq')?.key;
  const wOn = !!whisperConfig(settings);

  useEffect(() => { actions.getLiveDraft().then((d) => (d?.lines?.length || d?.recordingId) && setDraft(d)); }, []);
  // 回到上课页时，显示正在进行的会话的课程/标题
  useEffect(() => { if (running) { setCourseId(L.courseId); setTitle(L.title); } }, []);
  // 自动跟随：只有用户本来就在底部时才跟随新字幕；上滑查看前文时不打扰，并提示有多少条新内容
  const stick = useRef(true);
  const [away, setAway] = useState(0);          // 离开底部后新增的字幕条数
  const leftAt = useRef(0);
  const onScroll = () => {
    const el = stage.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (atBottom && !stick.current) setAway(0);
    if (!atBottom && stick.current) leftAt.current = L.lines.length;
    stick.current = atBottom;
  };
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
    else setAway(Math.max(0, L.lines.length - leftAt.current));
  }, [L.lines.length, L.interim]);
  // 点字幕里的单词 → 记进课堂笔记（带上这句话作为出处）
  const onWordClick = (e) => {
    const w = e.target?.closest?.('.w');
    if (!w || window.getSelection()?.toString()) return;
    const ln = w.closest('.ln');
    const k = +ln?.dataset.k;
    const n = live.addNote(w.dataset.w, { ctx: L.lines[k]?.text || '', cue: Number.isInteger(k) ? k : undefined });
    if (n) toast(`已记下：${w.dataset.w}`, { ms: 1400 });
  };
  // 窗口：字幕 | 右侧（笔记 + 讲解）之间的分隔条；最多折叠一边（折叠另一边时，这边自动展开，不会出现空白）
  const MAIN = { min: 260, minOther: 312 };   // 字幕窗至少留 300px（再加分隔条 12px）
  const onMainDrag = (x) => { const r = mainRef.current?.getBoundingClientRect(); if (r) setLay({ sideW: clampWidth(widthFromPointer(x, r), r.width, MAIN) }, false); };
  const onMainNudge = (d) => { const r = mainRef.current?.getBoundingClientRect(); if (r) setLay((c) => ({ sideW: clampWidth(c.sideW - d, r.width, MAIN) }), false); };
  const toggleMain = (k, other) => setLay((c) => (c[k] && !c[other] ? { [k]: false, [other]: true } : { [k]: !c[k] }));
  // 点讲解里的要点 / 词：滚到字幕里的那一句（字幕窗折叠着就先展开）
  const jump = (cue) => {
    if (!lay.stage) setLay({ stage: true });
    setTimeout(() => document.querySelector(`.stage .ln[data-k="${cue}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), lay.stage ? 0 : 120);
  };
  const toLatest = () => { const el = stage.current; if (el) { el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }); stick.current = true; setAway(0); } };
  useEffect(() => { const up = (e) => (e.key === 'h' || e.key === 'H') && setPeek(false); window.addEventListener('keyup', up); return () => window.removeEventListener('keyup', up); }, []);

  // acked：刚在确认框里点了“我已获得许可”。不能依赖 settings.recordingAck——这个闭包里它还是旧值，会再次弹出确认框
  async function start(src, acked = false) {
    if (!courseId) { toast('请先选择或新建一门课程', { kind: 'warn' }); return; }
    if (src === 'mic' && !acked && (!settings.recordingAck || (wOn && !settings.whisperAck))) { setAck(true); return; }   // 开了 Whisper 校对要单独确认一次：音频会发到云端
    try {
      document.activeElement?.blur?.();
      await live.start({ courseId, lang, title, source: src, targets: settings.targets, demoSpeed: +route.query.demoSpeed || 2.2 });
      actions.setSetting('lastCourse', courseId);
    } catch (e) {
      toast(`无法开始录音：${e.message}。可改用“演示课堂”体验。`, { kind: 'warn', ms: 9000 });
    }
  }
  async function recoverDraft() {
    const d = draft;
    if (!getCourse(d.courseId)) { toast('草稿所属课程已不存在', { kind: 'warn' }); return; }
    const lesson = await actions.saveLive({ recordingId:d.recordingId, courseId: d.courseId, title: d.title, srcLang: d.lang, cues: d.lines, marks: d.marks || [], notes: d.notes || [], recaps: d.recaps || [], blob: null, duration: d.duration || d.lines.at(-1)?.end || 0 });
    await actions.clearLiveDraft();
    setDraft(null);
    navigate(lessonUrl(lesson.id));
  }

  useHotkeys((e) => {
    if ((e.key === ' ' || e.key === 'm' || e.key === 'M') && L.phase === 'running') {
      // 上课时空格永远是"没听懂"：阻止它激活当前聚焦的按钮（否则可能误触"暂停/结束并归档"）
      e.preventDefault();
      if (e.target?.tagName === 'BUTTON') e.target.blur();
      if (!e.repeat) live.mark();
    }
    if (e.key === 'h' || e.key === 'H') setPeek(true);
  });

  const toggleTarget = (l) => {
    const cur = settings.targets;
    actions.setSetting('targets', cur.includes(l) ? cur.filter((x) => x !== l) : [...cur, l].slice(-2));
  };
  const f = settings.float || {};

  return html`<div class="live session-shell">
    <div class="session-heading"><div class="eyebrow">LISTEN · RECORD · REVIEW</div><h1>上课工作台</h1><p class="small muted">录音与字幕一起保存，结束后直接回听。</p></div>
    <div class="live-bar">
      <label class="row small">课程
        <select value=${running ? L.courseId : courseId} disabled=${running} onChange=${(e) => { if (e.target.value === '__new') { setNewCourse(true); return; } setCourseId(e.target.value); const c = getCourse(e.target.value); if (c) setLang(c.srcLang); }}>
          ${!courses.length ? html`<option value="">（还没有课程）</option>` : ''}
          ${courses.map((c) => html`<option value=${c.id}>${c.name}</option>`)}
          <option value="__new">＋ 新建课程…</option>
        </select></label>
      <label class="row small">讲课语言
        <select value=${showLang} disabled=${running} onChange=${(e) => setLang(e.target.value)}>${Object.entries(LANGS).map(([k, v]) => html`<option value=${k}>${v}</option>`)}</select></label>
      <span class="row small">译文 ${Object.entries(LANGS).filter(([k]) => k !== showLang).map(([k, v]) => html`<span class=${'chip ' + (settings.targets.includes(k) ? 'on' : '')} onClick=${() => toggleTarget(k)}>${v}</span>`)}</span>
      <label class="row small">字号 <input type="range" min="18" max="52" value=${settings.fontSize} onInput=${(e) => actions.setSetting('fontSize', +e.target.value)} aria-label="字幕字号" /></label>
      <label class="row small" title="原文模糊，悬停或按住 H 才显示：逼自己先听再看"><input type="checkbox" checked=${settings.fadeOriginal} onChange=${(e) => actions.setSetting('fadeOriginal', e.target.checked)} /> 淡出原文</label>
      <input class="grow" value=${running ? L.title : title} onInput=${(e) => { setTitle(e.target.value); if (running) live.setTitle(e.target.value); }} aria-label="课时标题" placeholder="课时标题" style="min-width:140px" />
    </div>

    <div class="live-ctl">
      ${running ? html`<${RecTimer} demo=${L.source === 'demo'} />` : ''}
      ${!running ? html`
        <button key="start-mic" class="btn primary" disabled=${!canMic} title=${canMic ? '' : '当前浏览器不支持语音识别或录音'} onClick=${() => start('mic')}>🎙 开始上课</button>
        <button key="start-demo" class="btn" onClick=${() => start('demo')}>▶ 演示课堂（无需麦克风）</button>
        <label key="ws-toggle" class="row small" id="whisper-toggle" title=${hasGroq ? '课堂音频会分段发送到 Groq 云端转写，用来校对字幕（对法语口音和专业术语更准）。关闭时音频不会离开本机。' : '需要先在“设置 → API 密钥”里保存 Groq 密钥'}><input type="checkbox" id="whisper-on" disabled=${!hasGroq} checked=${hasGroq && !!settings.whisperLive} onChange=${(e) => actions.setSetting('whisperLive', e.target.checked)} /> 🎧 Whisper 校对${hasGroq ? '（音频发送到 Groq）' : '（需要 Groq 密钥）'}</label>`
      : html`
        <button key="pause" class="btn" disabled=${L.phase === 'saving' || L.phase === 'starting'} onKeyDown=${(e) => e.key === ' ' && e.preventDefault()} onClick=${() => (L.phase === 'paused' ? live.resume() : live.pause())}>${L.phase === 'paused' ? '▶ 继续' : '⏸ 暂停'}</button>
        <button key="stop" class="btn primary" disabled=${L.phase === 'saving' || L.phase === 'starting'} onKeyDown=${(e) => e.key === ' ' && e.preventDefault()} onClick=${finishLive}>${L.phase === 'saving' ? html`<span class="spin"></span> 归档中…` : '■ 结束并归档'}</button>`}
      <button class=${'btn' + (f.on ? ' primary' : '')} title="把字幕做成可拖动的悬浮块（切换页面也会一直显示）；还可以弹出到桌面" onClick=${() => actions.setSetting('float', { ...f, on: !f.on })}>🪟 悬浮字幕${f.on ? '：开' : ''}</button>
      ${L.status && running ? html`<span class=${'badge ' + (L.status === 'listening' ? 'ok' : 'warn')}>${STATUS[L.status] || L.status}</span>` : ''}
      ${L.trErr && running ? html`<div class="small"><span>${L.trErr} · 原文和录音继续保留</span> <button class="btn sm" onClick=${() => live.retryTranslation()}>继续翻译</button></div>` : ''}
      ${L.trPending ? html`<span class="small muted">${L.trPending} 句待译${L.trStatus ? ' · ' + L.trStatus : ''}</span>` : ''}
      ${L.whisper && running ? html`<span id="whisper-badge" class=${'badge ' + (L.whisper.dead ? 'warn' : L.whisper.err ? 'warn' : 'ok')} title=${L.whisper.err || '用 Whisper（Groq 云端）校对字幕：Web Speech 先出字，Whisper 的结果回来后改写，译文随之更新'}>${L.whisper.dead ? 'Whisper 已停止' : `Whisper：已校对 ${L.whisper.refined} 句${L.whisper.pending ? ` · ${L.whisper.pending} 段处理中` : ''}${L.whisper.err ? ' · 重试中' : ''}`}</span>` : ''}
      <span class="right small muted">${running ? `${L.lines.length} 句 · ${L.marks} 个卡点 · 切换页面不会中断录音` : ''}</span>
    </div>

    <${SpeakerPanel} recordingId=${L.recordingId}/>
    ${draft && !running ? html`<div class="banner warn">发现上次未归档的课堂草稿（${draft.lines.length} 句${draft.recordingId ? ' · 含本地录音' : ''}，${new Date(draft.ts).toLocaleString()}）。
      <button class="btn sm" onClick=${recoverDraft}>恢复已保存的课时</button><button class="btn sm ghost" onClick=${async () => { await removeRecording(draft.recordingId); await actions.clearLiveDraft(); setDraft(null); }}>丢弃</button></div>` : ''}

    ${!running ? html`<div class="stage"><div class="card" style="max-width:640px;margin:auto;font-size:15px">
        <h2>课中：听懂当下，标记卡点</h2>
        <ol class="small" style="line-height:1.9">
          <li>选择课程与讲课语言，勾选需要的译文（最多 2 种）。</li>
          <li>点 <b>开始上课</b>：实时字幕 + 同步录音（首次需确认录音许可）。<b>可以切换到其他页面或其他标签页，录音不会中断</b>（请保持这个浏览器标签页打开）。</li>
          <li>没听懂就按 <span class="kbd">Space</span> 或点下方大按钮——自动标记最近约 15 秒，不打断听课。</li>
          <li>想把字幕放在别的软件旁边？点 <b>悬浮字幕</b>，再点“弹出到桌面”，字幕会浮在所有窗口之上。</li>
          <li>下课点 <b>结束并归档</b>：进入 Studio，把卡点变成精听练习。</li>
        </ol>
        ${!canMic ? html`<div class="banner warn" style="border-radius:8px">此浏览器不支持实时语音识别或录音（建议使用桌面版 Chrome / Edge，并通过 localhost 或 https 访问）。可以先用“演示课堂”体验完整流程，或在课程库导入转录。</div>` : ''}
        <div class="tiny muted" style="margin-top:8px">提示：浏览器的语音识别可能由浏览器厂商的云服务处理；录音只保存在本机（开启 Whisper 校对时，音频会分段发送到 Groq 转写）。${config && !translateAvailable() ? ' 当前没有可用的翻译服务，实时译文不可用（演示课堂自带参考译文；可在“设置”里填入 API 密钥）。' : ''}</div>
      </div></div>`
    : html`<div class="live-main" ref=${mainRef}><div class=${'stage-wrap' + (lay.stage ? '' : ' folded')} id="stage-wrap">
      <div class=${'stage' + (settings.fadeOriginal ? ' fade' : '') + (peek ? ' peek' : '')} ref=${stage} onScroll=${onScroll} onClick=${onWordClick} style=${`font-size:${settings.fontSize}px`} aria-live="off" tabindex="0" aria-label="字幕记录（可上下滚动查看前文）">
        <${Lines} targets=${targets} />
        <${Interim} />
        ${!L.lines.length && !L.interim ? html`<div class="muted center" style="font-size:16px">${L.phase === 'paused' ? '已暂停' : '正在聆听…'}</div>` : ''}
      </div>
      ${away > 0 || !stick.current && L.lines.length > 3 ? html`<button class="to-latest" onClick=${toLatest}>↓ 回到最新${away > 0 ? `（${away} 条新字幕）` : ''}</button>` : ''}
      </div>
      <${Splitter} id="split-main" dir="v" label="字幕窗与笔记讲解窗之间的分隔条（左右拖动，或用左右方向键）" value=${Math.round(lay.sideW)}
        a=${{ open: lay.stage, label: '字幕窗', onToggle: () => toggleMain('stage', 'side') }} b=${{ open: lay.side, label: '笔记与讲解窗', onToggle: () => toggleMain('side', 'stage'), dot: unread && !lay.side }}
        onDrag=${onMainDrag} onEnd=${() => setLay({})} onNudge=${onMainNudge} onReset=${() => resetLay(['sideW'])} />
      <${LiveSide} lay=${lay} setLay=${setLay} resetLay=${resetLay} onJump=${jump} unread=${unread} style=${lay.stage ? `width:min(${lay.sideW}px,72%)` : 'flex:1 1 0'} /></div>
      <div class="stuck-dock">
        <button class="btn stuck" disabled=${L.phase !== 'running'} onMouseDown=${(e) => e.preventDefault()} onClick=${() => live.mark()}>🚩 没听懂 <span class="kbd" style="color:var(--ink)">Space</span></button>
        <span class="small" aria-live="polite">${L.flash || (L.marks ? `已标记 ${L.marks} 处` : '标记最近约 15 秒')}</span>
      </div>`}

    ${ack && html`<${Modal} title="课堂录音提醒" onClose=${() => setAck(false)}
      foot=${html`<button class="btn" onClick=${() => setAck(false)}>取消</button><button class="btn primary" onClick=${async () => { setAck(false); actions.setSetting('recordingAck', true); if (wOn) actions.setSetting('whisperAck', true); start('mic', true); }}>我已获得许可，开始</button>`}>
      <p>请确认你已获得<b>授课教师 / 学校</b>对课堂录音的许可。</p>
      <p class="small muted">录音只保存在本机浏览器（IndexedDB）。实时字幕使用浏览器自带的语音识别，可能由浏览器厂商的云服务处理语音。</p>
      ${wOn ? html`<p class="small" id="whisper-ack" style="background:var(--warn-bg,#fff4e0);padding:8px 10px;border-radius:8px">🎧 你开启了 <b>Whisper 校对</b>：课堂音频会<b>分段发送到 Groq（api.groq.com）</b>做转写，用于校对字幕。请确认授课教师 / 学校允许把课堂音频发送给第三方云服务；不想发送就在开始前关掉“Whisper 校对”。</p>` : html`<p class="small muted">录音不会上传到任何服务器。</p>`}
    <//>`}
    ${newCourse && html`<${NewCourse} onClose=${() => setNewCourse(false)} onCreated=${(c) => { setCourseId(c.id); setLang(c.srcLang); }} />`}
  </div>`;
}
