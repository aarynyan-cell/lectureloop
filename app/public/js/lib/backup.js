// 完整备份（含录音）与恢复。
//
// 之前的备份只有一个 JSON（课程、转录、卡点…），不含录音；而录音是最占空间、也最难重来的东西。
// 完整备份是一个 zip：data.json（同样的内容 + 录音清单）+ audio/<课时>.<扩展名>（原样存放，不重新编码、不压缩）。
// 密钥保存在 localStorage，从来不会进入任何备份文件。
import { db, exportAll, importAll, audioOwners } from '../db.js';
import { buildZip, openZip } from './zip.js';

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/aac': 'aac', 'audio/flac': 'flac' };
export const audioExt = (mime) => EXT[String(mime || '').split(';')[0].trim().toLowerCase()] || 'bin';
const safe = (s) => String(s).replace(/[^\w.-]/g, '_');
const stamp = (d = new Date()) => d.toISOString().slice(0, 10);

const README = `LectureLoop（课堂回环）完整备份
================================
data.json        课程、剧集、练习、转录、收藏、报告、设置，以及录音清单（audio）
audio/           课堂录音和口语录音片段（原样存放）

恢复：在 LectureLoop 的「设置 → 数据 → 导入备份」里选择这个 zip。恢复会替换当前浏览器里的全部数据。
API 密钥不在备份里（只保存在各自浏览器），换浏览器后需要重新填写。
`;

/** 打包全部数据和录音。返回 { blob, name, lessons, audio, bytes } */
export async function buildBackup({ onProgress, now = new Date() } = {}) {
  const data = await exportAll();
  const owners = audioOwners(data);
  const recs = (await db.all('audio')).filter((r) => r?.blob && r.blob.size > 0 && owners.has(r.lessonId));
  const manifest = recs.map((r) => ({ lessonId: r.lessonId, mime: r.mime || r.blob.type || '', size: r.blob.size, file: `audio/${safe(r.lessonId)}.${audioExt(r.mime || r.blob.type)}` }));
  data.version = 2;
  data.audio = manifest;
  const entries = [{ name: 'data.json', data: JSON.stringify(data) }, { name: 'README.txt', data: README }, ...recs.map((r, i) => ({ name: manifest[i].file, data: r.blob }))];
  const blob = await buildZip(entries, { onProgress, date: now });
  return { blob, name: `lectureloop-backup-${stamp(now)}.zip`, lessons: (data.lessons || []).length, audio: recs.length, bytes: blob.size };
}

/** 备份文件里有什么（不改动任何数据），用于导入前确认 */
export async function inspectBackup(file) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b)) {
    let json;
    try { json = JSON.parse(await file.text()); } catch { throw new Error('不是有效的备份文件（既不是 zip 也不是 JSON）'); }
    if (json?.app !== 'lectureloop') throw new Error('不是 LectureLoop 备份文件');
    return { kind: 'json', lessons: (json.lessons || []).length, courses: (json.courses || []).length, audio: 0, exportedAt: json.exportedAt || '' };
  }
  const z = await openZip(file);
  if (!z.has('data.json')) throw new Error('这个 zip 不是 LectureLoop 备份（缺少 data.json）');
  const json = JSON.parse(await z.text('data.json'));
  if (json?.app !== 'lectureloop') throw new Error('不是 LectureLoop 备份文件');
  return { kind: 'zip', lessons: (json.lessons || []).length, courses: (json.courses || []).length, audio: (json.audio || []).length, exportedAt: json.exportedAt || '' };
}

/**
 * 恢复备份（.zip 完整备份或旧的 .json）。会替换当前全部数据。
 * 先校验（data.json 的校验和、每个录音是否在 zip 里、大小是否一致），通过之后才开始改数据。
 * 返回 { kind, lessons, audio, missing[] }。
 */
export async function restoreBackup(file, { onProgress } = {}) {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b)) {
    const json = JSON.parse(await file.text());
    await importAll(json, { audio: 'keep' });
    return { kind: 'json', lessons: (json.lessons || []).length, audio: 0, missing: [] };
  }
  const z = await openZip(file);
  if (!z.has('data.json')) throw new Error('这个 zip 不是 LectureLoop 备份（缺少 data.json）');
  if (!(await z.verify('data.json'))) throw new Error('备份里的 data.json 校验失败，文件可能已损坏');
  const json = JSON.parse(await z.text('data.json'));
  if (json?.app !== 'lectureloop') throw new Error('不是 LectureLoop 备份文件');
  const have = audioOwners(json);
  const plan = [], missing = [];
  for (const a of json.audio || []) {
    const lessonId = String(a?.lessonId || '');
    if (!have.has(lessonId)) continue;
    const e = z.entries.find((x) => x.name === a.file);
    if (!e || !/^audio\/[\w.-]+$/.test(a.file)) { missing.push(lessonId); continue; }
    if (a.size && e.size !== a.size) throw new Error(`录音 ${a.file} 的大小和清单不一致，备份文件可能不完整`);
    if (!(await z.verify(a.file))) throw new Error(`录音 ${a.file} 校验失败，尚未修改现有数据`);
    plan.push({ lessonId, file: a.file, mime: String(a.mime || '') });
  }
  await importAll(json, { audio: 'drop' });
  let done = 0;
  for (const p of plan) {
    await db.put('audio', { lessonId: p.lessonId, blob: await z.blob(p.file, p.mime), mime: p.mime });
    onProgress?.(++done, plan.length);
  }
  return { kind: 'zip', lessons: (json.lessons || []).length, audio: plan.length, missing };
}

// ---------- 备份提醒 ----------
const LAST = 'll.lastBackup', SNOOZE = 'll.backupSnooze';
const ls = { get: (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 隐私模式等 */ } } };
export const getLastBackup = () => ls.get(LAST);                                           // { at, lessons, audio, bytes } | null
export const markBackup = (info) => ls.set(LAST, { at: Date.now(), ...info });
export const snoozeBackup = (days = 3) => ls.set(SNOOZE, Date.now() + days * 86400000);
export const getSnooze = () => +ls.get(SNOOZE) || 0;

/**
 * 要不要提醒备份：有"自上次备份以来新增的带录音的课时"（从没备份过则看全部带录音的课时），
 * 并且距离上次备份至少 minDays 天（从没备份过则立刻），并且没被"稍后再说"。纯函数，方便测试。
 */
export function backupDue({ lessons = [], last = null, now = Date.now(), snoozeUntil = 0, minDays = 3 } = {}) {
  const since = last?.at || 0;
  const fresh = lessons.filter((l) => l.hasAudio && (l.createdAt || 0) > since);
  if (!fresh.length) return { due: false, fresh: 0, never: !last };
  if (now < snoozeUntil) return { due: false, fresh: fresh.length, never: !last };
  if (last && now - last.at < minDays * 86400000) return { due: false, fresh: fresh.length, never: false };
  return { due: true, fresh: fresh.length, never: !last, days: last ? Math.floor((now - last.at) / 86400000) : null };
}
