import { html } from '../h.js';
import { actions } from '../store.js';
export function JobProgress({ lesson, kind, busy }) {
  const job = lesson.aiJobs?.[kind];
  if (!job) return null;
  return html`<div class="banner small" role="status" style="margin-bottom:10px;border-radius:8px">
    <div>长课堂分段整理 · 已保存 ${job.done || 0}/${job.total || '…'} 段</div>
    <div>${job.state === 'running' && !busy ? '上次进度已保存，点“继续处理”恢复。' : job.message}</div>
    ${busy ? html`<button class="btn sm" onClick=${() => actions.pauseAnalysis(lesson.id, kind)}>暂停并保存进度</button>` : ''}
    ${job.state !== 'done' ? html`<div class="tiny muted">1–3 小时课堂会分段处理；保持此页打开。刷新或关闭后，已完成分段仍可继续。</div>` : ''}
  </div>`;
}
