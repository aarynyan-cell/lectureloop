// Adapted with the owner's permission from OoFR v2/src/ui/Cassette.tsx.
import { html } from '../h.js';
export function Cassette({ title = 'LectureLoop', side = 'A', counter = '00:00', progress = 0, color = '#E9C46A', playing = false, className = '' }) {
  const p = Math.max(0, Math.min(1, progress || 0));
  const left = Math.round(44 - 12 * p), right = Math.round(32 + 12 * p);
  return html`<div class=${'cassette-cover ' + className + (playing ? ' is-playing' : '')} style=${`--tape-color:${color}`}>
    <div class="cassette-label"><span class="cassette-side">${side}</span><b class="cassette-title">${title}</b><span class="cassette-counter">${counter}</span></div>
    <div class="cassette-window" aria-hidden="true"><span class="reel" style=${`width:${left}px;height:${left}px;border-width:${Math.round(left / 4)}px`}></span><span class="cassette-tape"></span><span class="reel" style=${`width:${right}px;height:${right}px;border-width:${Math.round(right / 4)}px`}></span></div>
    <div class="cassette-foot"><span>STEREO · NORMAL POSITION</span><span>LECTURELOOP</span></div>
  </div>`;
}
export function MiniCassette({ color = '#E9C46A' }) {
  return html`<span class="mini-cassette" style=${`background:${color}`} aria-hidden="true"><span></span><span></span></span>`;
}
