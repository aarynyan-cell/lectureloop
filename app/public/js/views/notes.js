import { JobProgress } from '../components/job-progress.js';
// 笔记面板：摘要笔记 / 原文对照 / 我的笔记。摘要层与原文层数据与视觉均分离；每条都能回听。
import { html, useState, useEffect, useRef } from '../h.js';
import { actions, getCourse } from '../store.js';
import { fmtTime, debounce, download } from '../lib/util.js';
import { Tabs, Empty } from '../components/ui.js';
import { RecapCard } from '../components/recap.js';
import { Toc, useListScroll, usePref } from '../components/panes.js';
import { byTime, recapTitle } from '../lib/panes.js';
import { rangeLabel } from '../lib/recap.js';

export function Play({ cue, cues, player }) {
  const c = cues[cue];
  if (!c) return null;
  return html`<button class="play" title="从这句开始听" onClick=${() => player.seekCue(cue, true)}>▶ ${fmtTime(c.start)}</button>`;
}

function Editable({ value, onSave, rows = 4, empty = '（空）' }) {
  const [on, setOn] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  if (!on) return html`<div style="white-space:pre-wrap">${value || html`<span class="muted">${empty}</span>`} <button class="btn sm ghost" aria-label="编辑" onClick=${() => setOn(true)}>✎</button></div>`;
  return html`<div><textarea rows=${rows} value=${v} onInput=${(e) => setV(e.target.value)}></textarea>
    <div class="row" style="margin-top:4px"><button class="btn sm primary" onClick=${() => { onSave(v); setOn(false); }}>保存</button><button class="btn sm" onClick=${() => { setV(value); setOn(false); }}>取消</button></div></div>`;
}

const List = ({ title, icon, items, cues, player, render }) => items?.length
  ? html`<div class="nsec"><h3>${icon} ${title}</h3>${items.map((it, k) => html`<div class="nitem" key=${k}><${Play} cue=${it.cue} cues=${cues} player=${player} /><div class="grow">${render(it)}</div></div>`)}</div>` : null;

export function exportMarkdown(lesson, cues, course) {
  const n = lesson.notes;
  const L = [`# ${course?.name || ''} · ${lesson.title}`, `> ${lesson.date || ''} · ${n?.source === 'claude' ? 'AI 生成（请对照原文）' : '离线粗略版'}`, ''];
  if (n) {
    if (n.overview) L.push('## 概览', n.overview, '');
    const sect = (t, arr, f) => arr?.length && L.push(`## ${t}`, ...arr.map((x) => `- [${fmtTime(cues[x.cue]?.start || 0)}] ${f(x)}`), '');
    L.push('## Part 摘要', ...lesson.parts.map((p) => `- **${p.title}** [${fmtTime(cues[p.startCue]?.start || 0)}] ${p.summary || ''}`), '');
    sect('要点', n.keyPoints, (x) => x.text);
    sect('概念', n.concepts, (x) => `**${x.term}** — ${x.definition}`);
    sect('公式', n.formulas, (x) => [x.expression && `\`${x.expression}\``, x.spoken && `口述：${x.spoken}`, x.explanation].filter(Boolean).join(' ｜ '));
    sect('老师强调', n.emphasized, (x) => x.text);
    sect('待问问题', n.questions, (x) => x.text);
    if (n.userNotes) L.push('## 我的笔记', n.userNotes, '');
  }
  if (lesson.recaps?.length) L.push('## 课堂讲解', ...byTime(lesson.recaps, 't0').flatMap((r, k) => [`### 第 ${k + 1} 段 [${fmtTime(r.t0)}–${fmtTime(r.t1)}]`, r.summary, ...(r.keyPoints?.length ? ['', '**要点**', ...r.keyPoints.map((x) => `- ${x.text}`)] : []), ...(r.explain?.length ? ['', '**讲解**', ...r.explain.map((x) => `- **${x.term}**：${x.explanation}`)] : []), ...(r.language?.length ? ['', '**英语**', ...r.language.map((x) => `- **${x.phrase}**（${x.kind === 'listening' ? '易听错' : x.kind === 'phrase' ? '表达' : '术语'}）${x.meaning}${x.note ? ' — ' + x.note : ''}`)] : []), '']));
  if (lesson.liveNotes?.length) L.push('## 课堂记下的词与笔记', ...byTime(lesson.liveNotes, 't').map((x) => `- [${fmtTime(x.t)}] **${x.text}**${x.gloss ? ' — ' + x.gloss : ''}`), '');
  L.push('## 原文', ...cues.map((c) => `[${fmtTime(c.start)}] ${c.text}`));
  download(`${lesson.title}.md`, L.join('\n'), 'text/markdown');
}

const TOC_MIN = 2;    // 条目太少不需要目录

/** 课时里的“课堂讲解”：按时间正序，带目录（点一下滚到那一段，滚动时高亮当前读到的一段），每张卡可折叠 */
function LessonRecaps({ lesson, player }) {
  const list = byTime(lesson.recaps, 't0');
  const [pref, setPref] = usePref('ll.layout.lesson', { tocR: true, tocN: true });
  const tocRef = useRef();
  const sc = useListScroll(list.map((r) => r.id), { follow: false, scroller: (el) => el.closest('.pane'), offset: () => (tocRef.current?.offsetHeight || 0) + 8 });
  const [fold, setFold] = useState(() => new Set());
  const flip = (id) => setFold((c) => { const n = new Set(c); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allFolded = list.every((r) => fold.has(r.id));
  const items = list.map((r, k) => ({ id: r.id, n: k + 1, label: recapTitle(r) || '（未命名）', sub: rangeLabel(r.t0, r.t1), title: r.summary || '' }));
  const pick = (id) => { setFold((c) => { if (!c.has(id)) return c; const n = new Set(c); n.delete(id); return n; }); setTimeout(() => sc.goto(id), 0); };
  return html`<div id="lesson-recaps" class="col" style="gap:12px">
    ${list.length >= TOC_MIN ? html`<div class="toc-stick" ref=${tocRef}><${Toc} id="toc-lesson-recaps" items=${items} activeId=${sc.active} onPick=${pick} open=${pref.tocR} onToggle=${() => setPref({ tocR: !pref.tocR })} /></div>` : ''}
    ${list.length >= TOC_MIN ? html`<div class="row"><button class="btn sm ghost" id="recap-fold-all" onClick=${() => setFold(allFolded ? new Set() : new Set(list.map((r) => r.id)))}>${allFolded ? '全部展开' : '全部折叠'}</button></div>` : ''}
    <div class="col" style="gap:12px" ref=${sc.ref}>${list.map((r, k) => html`<${RecapCard} key=${r.id} r=${r} n=${k + 1} open=${!fold.has(r.id)} onToggle=${() => flip(r.id)} onJump=${(cue) => player.seekCue(cue, true)} extra=${html`<button class="x" aria-label="删除这张讲解" title="删除" onClick=${() => actions.removeRecap(lesson.id, r.id)}>✕</button>`} />`)}</div>
    <div class="tiny muted">上课时每隔几分钟自动生成；按时间正序排列。点时间、要点或讲解里的词可以回听那一句。</div>
  </div>`;
}

/** 课时里“课堂上记下的词与笔记”：按时间正序，带词语目录 */
function LessonLiveNotes({ lesson, cues, player }) {
  const list = byTime(lesson.liveNotes, 't');
  const [pref, setPref] = usePref('ll.layout.lesson', { tocR: true, tocN: true });
  const tocRef = useRef();
  const sc = useListScroll(list.map((x) => x.id), { follow: false, scroller: (el) => el.closest('.pane'), offset: () => (tocRef.current?.offsetHeight || 0) + 8 });
  const items = list.map((x) => ({ id: x.id, label: x.text.length > 22 ? x.text.slice(0, 21) + '…' : x.text, sub: fmtTime(x.t), title: x.gloss || '' }));
  return html`<div class="nsec" id="live-notes">
    <h3>📝 课堂上记下的词与笔记 <span class="muted small">${list.length} 条 · 按时间正序</span></h3>
    ${list.length >= 3 ? html`<div class="toc-stick" ref=${tocRef}><${Toc} id="toc-lesson-notes" variant="chips" items=${items} activeId=${sc.active} onPick=${sc.goto} open=${pref.tocN} onToggle=${() => setPref({ tocN: !pref.tocN })} /></div>` : ''}
    <div ref=${sc.ref}>${list.map((x) => html`<div class="nitem" key=${x.id} data-id=${x.id}><${Play} cue=${x.cue} cues=${cues} player=${player} /><div class="grow"><b>${x.text}</b>${x.gloss ? html` — <span style="color:var(--accent)">${x.gloss}</span>` : html` <span class="muted small">（没有释义）</span>`}
      <button class="btn sm ghost" aria-label="修改释义" onClick=${() => { const g = prompt('修改中文释义', x.gloss || ''); if (g != null) actions.editLiveNote(lesson.id, x.id, { gloss: g.trim() }); }}>✎</button>
      <button class="btn sm ghost" aria-label="删除这条笔记" onClick=${() => actions.removeLiveNote(lesson.id, x.id)}>✕</button></div></div>`)}</div>
  </div>`;
}

export function NotesPanel({ lesson, cues, player, busy }) {
  const [view, setView] = useState('summary');
  const n = lesson.notes;
  const course = getCourse(lesson.courseId);
  const [mine, setMine] = useState(n?.userNotes || '');
  const save = useRef(debounce((t) => actions.setUserNotes(lesson.id, t), 600)).current;

  const header = html`<div class="row wrap" style="margin-bottom:8px">
    ${n ? html`<span class=${'badge ' + (n.source === 'claude' ? 'acc' : 'warn')} title=${n.fallbackReason || ''}>${n.source === 'claude' ? `AI · ${n.model || 'Claude'}` : n.source === 'offline' ? '离线粗略版' : '仅我的笔记'}</span>` : ''}
    <button class="btn sm right" disabled=${busy} onClick=${() => actions.runNotes(lesson.id, { force: lesson.aiJobs?.notes?.state === 'done' })}>${busy ? html`<span class="spin"></span> 生成中…` : lesson.aiJobs?.notes && lesson.aiJobs.notes.state !== 'done' ? '继续处理' : n && n.source !== 'none' ? '↻ 重新生成' : '✨ 生成笔记'}</button>
    <button class="btn sm" onClick=${() => exportMarkdown(lesson, cues, course)}>导出 MD</button></div>`;

  return html`<div>
    ${header}
    <${JobProgress} lesson=${lesson} kind="notes" busy=${busy} />
    <${Tabs} value=${view} onChange=${setView} options=${[['summary', '摘要笔记'], ['compare', '原文对照'], ...(lesson.recaps?.length ? [['recaps', `课堂讲解 ${lesson.recaps.length}`]] : []), ['mine', '我的笔记']]} />
    ${view === 'recaps' ? html`<${LessonRecaps} lesson=${lesson} player=${player} />`
      : view === 'mine' ? html`<div>
        ${lesson.liveNotes?.length ? html`<${LessonLiveNotes} lesson=${lesson} cues=${cues} player=${player} />` : ''}
        <textarea rows="14" placeholder="写下你自己的随堂笔记……（自动保存，重新生成摘要不会覆盖这里）" value=${mine} onInput=${(e) => { setMine(e.target.value); save(e.target.value); }}></textarea></div>`
      : !n || n.source === 'none' ? html`<${Empty} icon="📝" title="还没有摘要笔记">点右上“生成笔记”：已配置云服务或本地模型时由 AI 归纳（并重新划分主题片段），否则生成离线粗略版。<//>`
      : view === 'summary' ? html`<div>
        <div class="nsec"><h3>概览</h3><${Editable} value=${n.overview} onSave=${(v) => actions.updateNotes(lesson.id, { overview: v })} /></div>
        <div class="nsec"><h3>📚 Part 摘要</h3>${lesson.parts.map((p) => html`<div class="nitem" key=${p.id}><${Play} cue=${p.startCue} cues=${cues} player=${player} /><div class="grow"><b>${p.title}</b><${Editable} rows="3" value=${p.summary} onSave=${(v) => actions.setPartSummary(lesson.id, p.id, v)} empty="（暂无摘要）" /></div></div>`)}</div>
        <${List} title="要点" icon="📌" items=${n.keyPoints} cues=${cues} player=${player} render=${(x) => x.text} />
        <${List} title="概念" icon="💡" items=${n.concepts} cues=${cues} player=${player} render=${(x) => html`<b>${x.term}</b> — ${x.definition}`} />
        <${List} title="公式 / 口述" icon="∑" items=${n.formulas} cues=${cues} player=${player} render=${(x) => html`${x.expression ? html`<div class="mono">${x.expression}</div>` : ''}${x.spoken ? html`<div class="small muted">口述：“${x.spoken}”</div>` : ''}${x.explanation ? html`<div>${x.explanation}</div>` : ''}`} />
        <${List} title="老师强调" icon="★" items=${n.emphasized} cues=${cues} player=${player} render=${(x) => x.text} />
        <${List} title="待问 / 待回顾" icon="❓" items=${n.questions} cues=${cues} player=${player} render=${(x) => x.text} />
        <div class="tiny muted">${n.source === 'claude' ? 'AI 生成的摘要可能有误，请点 ▶ 对照原话。' : n.fallbackReason ? `离线粗略版（${n.fallbackReason}）：只是按词频与话语标记抽取的原句。` : ''}</div>
      </div>`
      : html`<div>${lesson.parts.map((p) => html`<div class="pair nsec" key=${p.id}>
          <div class="l"><b>${p.title}</b><div class="small" style="margin-top:4px;white-space:pre-wrap">${p.summary || html`<span class="muted">（暂无摘要）</span>`}</div></div>
          <div style="max-height:230px;overflow:auto" class="small">${cues.slice(p.startCue, p.endCue + 1).map((c) => html`<div key=${c.i} style="padding:2px 0;cursor:pointer" onClick=${() => player.seekCue(c.i, true)}><span class="mono muted tiny">${fmtTime(c.start)}</span> ${c.text}</div>`)}</div>
        </div>`)}</div>`}
  </div>`;
}
