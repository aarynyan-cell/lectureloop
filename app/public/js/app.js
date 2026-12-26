// 应用外壳：侧栏导航 + 路由出口 + 全局组件（Toast / 导入对话框 / 快捷键面板）
import { html, useState, useEffect } from './h.js';
import { useStore, dueClips, navigate } from './store.js';
import { Toasts, Shortcuts, useHotkeys } from './components/ui.js';
import { Importer } from './components/importer.js';
import { Home } from './views/home.js';
import { Live, RecTimer, finishLive } from './views/live.js';
import { FloatingCaptions } from './components/floating.js';
import { live, useLive } from './lib/live.js';
import { Tapes } from './views/tapes.js';
import { Library } from './views/library.js';
import { Course } from './views/course.js';
import { Lesson } from './views/lesson.js';
import { Drill } from './views/drill.js';
import { Vocab } from './views/vocab.js';
import { Practice } from './views/practice.js';
import { Materials, Collection, Progress } from './views/workspace.js';
import { usePractice, practice } from './lib/practice.js';
import { useWatch, watch } from './lib/watch.js';
import { MiniCassette } from './components/cassette.js';
import { Watch } from './views/watch.js';
import { Settings } from './views/settings.js';
import { actions, toast } from './store.js';

const VIEWS = { home: Home, live: Live, library: Tapes, course: Course, lesson: Lesson, drill: Drill, vocab: Vocab, settings: Settings, watch: Watch, practice: Practice, materials: Tapes, collection: Collection, progress: Progress };
const MODE_PATH = { classroom: '/live', watch: '/watch', practice: '/practice' };
const NAV = [['work', '', '◉', '工作台'], ['materials','/materials','▤','素材库'], ['collection','/collection','☆','词句收藏'], ['progress','/progress','▥','学习记录'], ['settings','/settings','⚙','设置']];

export function App() {
  const ready = useStore((s) => s.ready);
  const settings = useStore((s) => s.settings);
  const speaking = usePractice();
  const watching = useWatch();
  const route = useStore((s) => s.route);
  const clips = useStore((s) => s.clips);
  const ui = useStore((s) => s.ui);
  const due = ready ? dueClips(clips).length : 0;

  const phase = useLive((s) => s.phase);
  const lines = useLive((s) => s.lines.length);
  const marks = useLive((s) => s.marks);
  const demo = useLive((s) => s.source === 'demo');
  const flash = useLive((s) => s.flash);
  const [slow, setSlow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 5000); return () => clearTimeout(t); }, []);
  useHotkeys((e) => { if (e.key === '?') actions.setUi({ shortcuts: true }); });

  const inferred = route.name === 'watch' ? 'watch' : route.name === 'practice' ? 'practice' : ['live','library','lesson','course','drill','vocab'].includes(route.name) ? 'classroom' : null;
  const mode = inferred || (MODE_PATH[settings.workspaceMode] ? settings.workspaceMode : 'classroom');
  useEffect(() => { if (ready && inferred && settings.workspaceMode !== inferred) actions.setSetting('workspaceMode', inferred); }, [ready, inferred]);
  const active = ['home','live','watch','practice'].includes(route.name) ? 'work' : ['library','course','lesson'].includes(route.name) ? 'materials' : ['drill','vocab'].includes(route.name) ? 'collection' : route.name;
  const View = route.name === 'home' ? ({classroom: Home,watch: Watch,practice: Practice})[mode] : VIEWS[route.name] || Home;

  return html`<div class="app">
    <aside class="side">
      <div class="brand"><${MiniCassette} /><span>LectureLoop</span></div>
      <nav class="nav" aria-label="主导航">
        ${NAV.map(([k, path, ic, label]) => html`<a key=${k} href=${'#' + (k === 'work' ? MODE_PATH[mode] : path)} aria-label=${label} class=${active === k ? 'on' : ''}>
          <span class="ic">${ic}</span><span>${label}</span>${k === 'work' && phase !== 'idle' ? html`<span class="pill" title="正在录音">●</span>` : ''}${k === 'collection' && mode === 'classroom' && due > 0 ? html`<span class="pill" aria-label=${due + ' 张待练'}>${due}</span>` : ''}
        </a>`)}
      </nav>
      <div class="foot tiny muted">LISTEN. LOOP. LEARN.<br /><a href="#" onClick=${(e) => { e.preventDefault(); actions.setUi({ shortcuts: true }); }}>快捷键 <span class="kbd">?</span></a></div>
    </aside>
    <main class="main">
      <header class="workspace-bar"><span class="mono tiny">SIDE ${mode === 'classroom' ? 'A' : mode === 'watch' ? 'B' : 'C'} <span class="muted"> / LECTURELOOP</span></span><label class="mode-switch">学习模式<select aria-label="学习模式" value=${mode} onChange=${async (ev) => { const next = ev.target.value; await actions.setSetting('workspaceMode', next); if(route.name==='library') navigate('/materials'); else if (!['materials','collection','progress','settings'].includes(route.name)) navigate(MODE_PATH[next]); }}><option value="classroom">上课</option><option value="watch">看剧</option><option value="practice">口语练习</option></select></label></header>
      ${watching.microphone && route.name !== 'watch' ? html`<div class="recbar" role="status"><span class="grow">● 看剧外部设备正在录制 · ${Math.floor(watching.player?.time || 0)} 秒</span><a class="btn sm" href="#/watch">回到看剧</a><button class="btn sm" onClick=${() => watch.stopCapture().catch(e => toast(e.message, { kind: 'warn' }))}>结束并保存</button></div>` : ''}
      ${['recording','paused','saving','starting'].includes(speaking.phase) && route.name !== 'practice' ? html`<div class="recbar" role="status"><span class="grow">● 口语练习正在${speaking.phase === 'paused' ? '暂停' : '录制'} · ${Math.floor(speaking.elapsed)} 秒</span><a class="btn sm" href="#/practice">回到对话</a><button class="btn sm" disabled=${speaking.phase === 'saving' || speaking.phase === 'starting'} onClick=${() => practice.stop().catch(e => toast(e.message, { kind: 'warn' }))}>结束并保存</button></div>` : ''}
      ${phase !== 'idle' && route.name !== 'live' ? html`<div class="recbar" role="status">
        <${RecTimer} demo=${demo} /><span class="grow">${lines} 句 · ${marks} 个卡点 · 录音在后台继续${flash ? ' · ' + flash : ''}</span>
        <button class="btn sm stuck" disabled=${phase !== 'running'} onClick=${() => live.mark()}>🚩 没听懂</button>
        <a class="btn sm" href="#/live">回到字幕</a>
        <button class="btn sm primary" disabled=${phase === 'saving'} onClick=${finishLive}>■ 结束并归档</button>
      </div>` : ''}
      ${ready ? html`<${View} route=${route} mode=${mode} key=${route.name + (route.params.id || '') + (['materials','collection','progress'].includes(route.name) ? mode : '')} />` : html`<div class="page"><div class="row muted"><span class="spin"></span> 加载中…</div>${slow ? html`<p class="small muted">如果一直停在这里：请关闭其它打开 LectureLoop 的标签页后刷新页面。</p>` : ''}</div>`}
    </main>
    <${Toasts} />
    ${ready ? html`<${FloatingCaptions} />` : ''}
    ${ui.importOpen && html`<${Importer} />`}
    ${ui.shortcuts && html`<${Shortcuts} onClose=${() => actions.setUi({ shortcuts: false })} />`}
  </div>`;
}
