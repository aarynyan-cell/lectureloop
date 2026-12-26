// 浏览器存储的保护与用量：持久化存储（navigator.storage.persist）+ 用量估计。
// 浏览器默认把网站数据当作"尽力而为"：磁盘紧张时可能清掉整个站点的数据（包括 IndexedDB 里的录音）。
// 申请"持久化"后，浏览器只有在用户手动清理时才会删除。Chrome 会按网站使用情况自动决定是否批准，Firefox 会弹窗询问，
// 所以只在用户的操作（开始上课、归档、点按钮）里申请，并且不保证成功——真正可靠的办法是定期做完整备份。

export const storageSupported = () => typeof navigator !== 'undefined' && !!navigator.storage;

/** @returns {Promise<{supported:boolean, persisted:boolean|null, usage:number, quota:number}>} */
export async function storageStatus() {
  if (!storageSupported()) return { supported: false, persisted: null, usage: 0, quota: 0 };
  let persisted = null, usage = 0, quota = 0;
  try { persisted = (await navigator.storage.persisted?.()) ?? null; } catch { /* 忽略 */ }
  try { const e = (await navigator.storage.estimate?.()) || {}; usage = e.usage || 0; quota = e.quota || 0; } catch { /* 忽略 */ }
  return { supported: true, persisted, usage, quota };
}

/** 申请持久化存储。返回是否已持久化；不支持或被拒绝返回 false，不抛错 */
export async function requestPersist() {
  if (!storageSupported() || !navigator.storage.persist) return false;
  try {
    if (await navigator.storage.persisted?.()) return true;
    return !!(await navigator.storage.persist());
  } catch { return false; }
}

export function fmtBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / 1024 ** i;
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}
