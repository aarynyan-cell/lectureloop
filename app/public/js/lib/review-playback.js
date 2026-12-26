import { mediaStart, mediaEnd } from './watch-core.js';

// A source player reports its time every ~150 ms. Preserve the requested line
// and settle inside its boundary after its native replay pauses.
export function replayTarget(cue, episode) {
  const start = Math.max(0, mediaStart(cue, episode)), end = mediaEnd(cue, episode);
  const next = episode.cues.find(c => mediaStart(c, episode) > start);
  const edge = Math.min(end, next ? mediaStart(next, episode) : end);
  return { cueId: cue.id, start, end, settle: Math.max(start, edge - .03), held: false, started: false };
}
export function replayTick(target, player) {
  if (!target) return { player };
  if ((target.held && !player.paused) || (player.seeking && (player.time < target.start - .5 || player.time > target.end + 1))) return { player, clear: true };
  if ((!player.paused || player.seeking) && player.time >= target.start - .1 && player.time < target.end - .04) target.started = true;
  if (target.started && !target.held && player.paused && player.time >= target.end - .04 && player.time <= target.end + Math.max(1, player.rate || 1)) {
    target.held = true;
    return { player: { ...player, time: target.settle }, seek: target.settle };
  }
  return { player };
}
