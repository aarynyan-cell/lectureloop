// 窗口布局与目录的纯函数（不碰 DOM，方便单元测试）：宽度 / 比例换算与限制、按时间排序、目录标题、滚动时的“当前章节”。

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * 右侧（或第二个）窗口的宽度（像素）：不小于 min；也要给另一边至少留 minOther（含分隔条），
 * 并且不超过容器宽度的 maxFrac（页面 CSS 里同样用 min(宽度, 72%) 兜底）。
 * 容器太窄、几个限制互相冲突时，以 min 为准（至少保证这个窗口可用）。
 */
export function clampWidth(w, total, { min = 240, minOther = 320, maxFrac = 0.72 } = {}) {
  const hi = Math.max(min, Math.min(total - minOther, total * maxFrac));
  return clamp(Math.round(Number.isFinite(w) ? w : min), min, Math.floor(hi));
}

/** 上下两个窗口的分配比例（上面占多少，0~1）：两边至少各留 minPx 高。高度太小放不下时取 0.5 */
export function clampRatio(r, total, { minPx = 110 } = {}) {
  if (!(total > 0)) return 0.5;
  const lo = minPx / total;
  if (lo >= 0.5) return 0.5;
  return clamp(Number.isFinite(r) ? r : 0.5, lo, 1 - lo);
}

/** 指针位置 → 右侧窗口宽度：右侧窗口紧贴容器右边，宽度 = 容器右边 − 指针 x（再减去分隔条一半） */
export const widthFromPointer = (x, rect, bar = 8) => rect.right - x - bar / 2;
/** 指针位置 → 上方窗口占比 */
export const ratioFromPointer = (y, rect) => (rect.height > 0 ? (y - rect.top) / rect.height : 0.5);

/** 按时间升序（不改原数组；时间相同时保持原有先后）。字段名默认 t，讲解卡用 t0 */
export function byTime(list, key = 't') {
  return (list || []).map((x, i) => [x, i]).sort((a, b) => (a[0][key] ?? 0) - (b[0][key] ?? 0) || a[1] - b[1]).map((p) => p[0]);
}

const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

/** 讲解卡在目录里的标题：AI 给的短标题 → 离线版的高频主题 → 总结的第一句；都没有就留空（目录里只显示“第 N 段 时间”） */
export function recapTitle(r, max = 24) {
  if (!r) return '';
  if (r.title && String(r.title).trim()) return clip(r.title, max);
  const sum = String(r.summary || '');
  const topic = /高频主题：([^。（(]+)/.exec(sum)?.[1];
  if (topic && topic.trim() !== '—') return clip(topic.trim(), max);
  const first = sum.split(/(?<=[。！？.!?])\s*/)[0];
  return clip(first, max);
}

/**
 * 滚动联动：tops 是各章节顶部相对滚动容器的位置（升序），返回“当前章节”的序号——
 * 最后一个顶部已经滚到（或快到）视口顶端的章节。offset 是提前量（像素）。
 * 滚到最底部时直接算最后一章（否则最后一章太短永远亮不起来）。
 */
export function activeIndex(tops, scrollTop, { offset = 12, atBottom = false } = {}) {
  if (!tops.length) return -1;
  if (atBottom) return tops.length - 1;
  let a = 0;
  for (let i = 0; i < tops.length; i++) if (tops[i] <= scrollTop + offset) a = i;
  return a;
}
