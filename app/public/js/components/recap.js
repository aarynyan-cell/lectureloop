// 课堂讲解卡：这一段的总结、要点、讲解、英语（词汇/表达/易听错）。上课页右侧与课时页"课堂讲解"共用。
import { html } from '../h.js';
import { rangeLabel } from '../lib/recap.js';
import { recapTitle } from '../lib/panes.js';

const KIND = { term: '术语', phrase: '表达', listening: '易听错' };

/**
 * @param r        讲解卡数据
 * @param n        第几段（显示用）
 * @param onJump   (cue) => void   点时间范围 / 要点 / 讲解：跳到这一句（上课页滚动字幕，课时页播放录音）
 * @param onNote   (phrase, meaning, cue) => void  可选：把某条英语记进课堂笔记
 * @param onRetry  () => void  失败时的重试
 * @param extra    头部右侧的额外按钮（例如删除）
 * @param open     是否展开（默认展开）；onToggle 给了就在头部显示折叠按钮
 */
export function RecapCard({ r, n, onJump, onNote, onRetry, extra, open = true, onToggle }) {
  const jump = (cue) => onJump && (() => onJump(cue));
  const title = r.summary ? recapTitle(r, 40) : '';
  return html`<article class=${'recap' + (r.loading ? ' loading' : '') + (open ? '' : ' folded')} data-id=${r.id}>
    <header class="rc-head">
      ${onToggle ? html`<button class="x rc-fold" aria-expanded=${open} aria-label=${open ? '折叠这张讲解' : '展开这张讲解'} title=${open ? '折叠' : '展开'} onClick=${onToggle}>${open ? '▾' : '▸'}</button>` : ''}
      <b>第 ${n} 段</b>
      <button class="rc-range" title="跳到这一段开头" onClick=${jump(r.from)}>${rangeLabel(r.t0, r.t1)}</button>
      ${r.summary ? html`<span class=${'badge ' + (r.source === 'offline' ? 'warn' : 'acc')} title=${r.model || ''}>${r.source === 'offline' ? '离线粗略版' : 'AI'}</span>` : ''}
      <span class="grow"></span>${extra || ''}
    </header>
    ${!open && r.summary ? html`<div class="rc-folded" onClick=${onToggle}>${title ? html`<b>${title}</b> · ` : ''}<span class="muted">${String(r.summary).slice(0, 60)}…</span></div>` : ''}
    ${!open ? '' : r.summary && r.title ? html`<h3 class="rc-title">${r.title}</h3>` : ''}
    ${!open ? '' : r.loading ? html`<div class="rc-load"><span class="spin"></span> 正在总结并讲解这一段…</div>`
      : r.error ? html`<div class="rc-err">⚠ ${r.error} ${onRetry ? html`<button class="btn sm" onClick=${onRetry}>重试</button>` : ''}</div>`
      : html`
        <p class="rc-sum">${r.summary}</p>
        ${r.keyPoints?.length ? html`<h4>要点</h4><ul class="rc-kp">${r.keyPoints.map((x, k) => html`<li key=${k}><span class="rc-link" onClick=${jump(x.cue)}>${x.text}</span></li>`)}</ul>` : ''}
        ${r.explain?.length ? html`<h4>讲解</h4>${r.explain.map((x, k) => html`<div class="rc-ex" key=${k}><b class="rc-link" onClick=${jump(x.cue)}>${x.term}</b><div>${x.explanation}</div></div>`)}` : ''}
        ${r.language?.length ? html`<h4>英语</h4>${r.language.map((x, k) => html`<div class="rc-lang" key=${k}>
            <div class="rc-lang-top"><b class="rc-link" onClick=${jump(x.cue)}>${x.phrase}</b><span class=${'rc-kind ' + x.kind}>${KIND[x.kind] || x.kind}</span>
              ${onNote ? html`<button class="x add" title="记进课堂笔记" aria-label=${'记下 ' + x.phrase} onClick=${() => onNote(x.phrase, x.meaning, x.cue)}>＋ 记下</button>` : ''}</div>
            <div class="rc-mean">${x.meaning}</div>${x.note ? html`<div class="rc-note">${x.note}</div>` : ''}</div>`)}` : ''}
      `}
  </article>`;
}
