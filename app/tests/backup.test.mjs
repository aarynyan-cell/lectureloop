// 持久存储 / 完整备份（zip，含录音）/ 恢复 / 备份提醒 的测试。Node 里没有 IndexedDB，db.js 会退化为内存存储，正好用来测。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/js/');
const Z = await import(ROOT + 'lib/zip.js');
const B = await import(ROOT + 'lib/backup.js');
const S = await import(ROOT + 'lib/storage.js');
const D = await import(ROOT + 'db.js');
await D.openDb();

const bytes = (n, seed = 1) => { const u = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; u[i] = x >> 16; } return u; };
const same = async (blob, u8) => { const a = new Uint8Array(await blob.arrayBuffer()); return a.length === u8.length && a.every((v, i) => v === u8[i]); };

test('crc32：标准测试向量；Blob 与 Uint8Array 结果一致', async () => {
  assert.equal(await Z.crc32('123456789'), 0xcbf43926);
  assert.equal(await Z.crc32(new Uint8Array()), 0);
  const u = bytes(200_000);
  assert.equal(await Z.crc32(new Blob([u])), await Z.crc32(u));
});

test('zip：打包后能按名字读回；内容、大小、校验和一致；中文文件名可用；校验能发现损坏', async () => {
  const a = bytes(150_000, 7), b = bytes(10, 9);
  const zip = await Z.buildZip([{ name: 'data.json', data: '{"课":"中文"}' }, { name: 'audio/一.webm', data: new Blob([a]) }, { name: 'audio/b.bin', data: b }, { name: 'empty.txt', data: '' }]);
  const z = await Z.openZip(zip);
  assert.deepEqual(z.entries.map((e) => e.name), ['data.json', 'audio/一.webm', 'audio/b.bin', 'empty.txt']);
  assert.equal(await z.text('data.json'), '{"课":"中文"}');
  assert.ok(await same(await z.blob('audio/一.webm'), a));
  assert.ok(await same(await z.blob('audio/b.bin'), b));
  assert.equal(z.entries.find((e) => e.name === 'empty.txt').size, 0);
  for (const e of z.entries) assert.equal(await z.verify(e.name), true, e.name);
  assert.equal(z.has('nope'), false);
  await assert.rejects(() => z.blob('nope'), /没有/);
  // 改坏一个字节：目录还在，但校验不通过
  const raw = new Uint8Array(await zip.arrayBuffer());
  const off = 30 + 'data.json'.length + 3;      // 落在 data.json 的内容里
  raw[off] ^= 0xff;
  const z2 = await Z.openZip(new Blob([raw]));
  assert.equal(await z2.verify('data.json'), false);
});

test('zip：旧的 unzipEntry（docx 读取用）也能读我们打的 zip；不是 zip / 截断的文件会报错', async () => {
  const zip = await Z.buildZip([{ name: 'word/document.xml', data: '<x/>' }]);
  const u = await Z.unzipEntry(new Uint8Array(await zip.arrayBuffer()), 'word/document.xml');
  assert.equal(new TextDecoder().decode(u), '<x/>');
  await assert.rejects(() => Z.openZip(new Blob(['hello world, definitely not a zip file!!'])), /zip/);
  await assert.rejects(() => Z.openZip(new Blob([new Uint8Array(10)])), /zip/);
  const raw = new Uint8Array(await zip.arrayBuffer());
  await assert.rejects(() => Z.openZip(new Blob([raw.subarray(0, raw.length - 30)])), /zip|目录|完整/);
});

async function seed(lessons, audio) {
  await D.clearAll();
  await D.db.put('courses', { id: 'c1', name: '课程' });
  for (const l of lessons) { await D.db.put('lessons', l); await D.db.put('transcripts', { lessonId: l.id, cues: [{ i: 0, start: 0, end: 1, text: 'hi ' + l.id }] }); }
  for (const [id, u8, mime] of audio) await D.db.put('audio', { lessonId: id, blob: new Blob([u8], { type: mime }), mime });
  await D.db.put('kv', { key: 'settings', value: { accent: 'fr' } });
}

test('完整备份：导出 → 清空 → 恢复，课程、转录、设置和录音（字节一致）都回来；备份里不含密钥', async () => {
  const a1 = bytes(80_000, 3), a2 = bytes(5_000, 4);
  await seed([{ id: 'l1', courseId: 'c1', title: 'A', hasAudio: true }, { id: 'l2', courseId: 'c1', title: 'B', hasAudio: true }, { id: 'l3', courseId: 'c1', title: 'C', hasAudio: false }], [['l1', a1, 'audio/webm;codecs=opus'], ['l2', a2, 'audio/mp4']]);
  const prog = [];
  const b = await B.buildBackup({ onProgress: (d, n) => prog.push([d, n]), now: new Date('2026-12-14T10:00:00Z') });
  assert.equal(b.name, 'lectureloop-backup-2026-12-14.zip');
  assert.deepEqual([b.lessons, b.audio], [3, 2]);
  assert.deepEqual(prog.at(-1), [4, 4]);                       // data.json + README + 2 段录音
  const z = await Z.openZip(b.blob);
  assert.deepEqual(z.entries.map((e) => e.name), ['data.json', 'README.txt', 'audio/l1.webm', 'audio/l2.m4a']);
  const data = JSON.parse(await z.text('data.json'));
  assert.equal(data.version, 2); assert.equal(data.audio.length, 2);
  assert.ok(!/gsk_|sk-ant|apikey|api_key|byok/i.test(JSON.stringify(data)), '备份里不应出现密钥');

  const info = await B.inspectBackup(b.blob);
  assert.deepEqual([info.kind, info.lessons, info.audio], ['zip', 3, 2]);

  await D.clearAll();
  assert.equal((await D.db.all('lessons')).length, 0);
  const r = await B.restoreBackup(b.blob, { onProgress: (d, n) => prog.push(['r', d, n]) });
  assert.deepEqual([r.kind, r.lessons, r.audio, r.missing], ['zip', 3, 2, []]);
  assert.deepEqual((await D.db.all('lessons')).map((l) => l.id).sort(), ['l1', 'l2', 'l3']);
  assert.equal((await D.db.get('transcripts', 'l2')).cues[0].text, 'hi l2');
  assert.deepEqual((await D.db.get('kv', 'settings')).value, { accent: 'fr' });
  assert.ok(await same((await D.db.get('audio', 'l1')).blob, a1));
  assert.ok(await same((await D.db.get('audio', 'l2')).blob, a2));
  assert.equal((await D.db.get('audio', 'l1')).mime, 'audio/webm;codecs=opus');
  assert.equal(await D.db.get('audio', 'l3'), undefined);
});

test('恢复会替换现有数据，包括现有录音（完整备份是整体替换）', async () => {
  await seed([{ id: 'l1', courseId: 'c1', title: 'A', hasAudio: true }], [['l1', bytes(100), 'audio/webm']]);
  const b = await B.buildBackup();
  await seed([{ id: 'x9', courseId: 'c1', title: 'later', hasAudio: true }], [['x9', bytes(50), 'audio/webm']]);
  await B.restoreBackup(b.blob);
  assert.deepEqual((await D.db.all('lessons')).map((l) => l.id), ['l1']);
  assert.deepEqual((await D.db.all('audio')).map((a) => a.lessonId), ['l1']);
});

test('旧的 JSON 备份导入：不再清掉录音（JSON 里本来就没有录音）；只删掉课时已经不存在的录音', async () => {
  await seed([{ id: 'l1', courseId: 'c1', title: 'A', hasAudio: true }, { id: 'l2', courseId: 'c1', title: 'B', hasAudio: true }], [['l1', bytes(100), 'audio/webm'], ['l2', bytes(60), 'audio/webm']]);
  const json = await D.exportAll();
  json.lessons = json.lessons.filter((l) => l.id === 'l1');      // 备份里只有 l1
  const f = new Blob([JSON.stringify(json)], { type: 'application/json' });
  const info = await B.inspectBackup(f);
  assert.deepEqual([info.kind, info.lessons, info.audio], ['json', 1, 0]);
  const r = await B.restoreBackup(f);
  assert.equal(r.kind, 'json');
  assert.deepEqual((await D.db.all('audio')).map((a) => a.lessonId), ['l1']);
});

test('损坏 / 不匹配的备份：给出明确的错误，并且不动现有数据', async () => {
  await seed([{ id: 'l1', courseId: 'c1', title: 'A', hasAudio: true }], [['l1', bytes(100), 'audio/webm']]);
  await assert.rejects(() => B.restoreBackup(new Blob(['not json at all'])), Error);
  await assert.rejects(() => B.inspectBackup(new Blob(['{"app":"other"}'])), /LectureLoop/);
  const noData = await Z.buildZip([{ name: 'x.txt', data: 'hi' }]);
  await assert.rejects(() => B.restoreBackup(noData), /data\.json/);
  // data.json 被改过（目录里的 CRC 对不上）
  const good = await B.buildBackup();
  const raw = new Uint8Array(await good.blob.arrayBuffer());
  raw[30 + 'data.json'.length + 5] ^= 0x55;
  await assert.rejects(() => B.restoreBackup(new Blob([raw])), /校验失败|JSON/);
  // 录音大小和清单对不上
  const data = JSON.parse(await (await Z.openZip(good.blob)).text('data.json'));
  data.audio[0].size += 1;
  const bad = await Z.buildZip([{ name: 'data.json', data: JSON.stringify(data) }, { name: data.audio[0].file, data: new Blob([bytes(100)]) }]);
  await assert.rejects(() => B.restoreBackup(bad), /不一致|不完整/);
  assert.deepEqual((await D.db.all('lessons')).map((l) => l.id), ['l1']);          // 现有数据还在
  assert.equal((await D.db.get('audio', 'l1')).blob.size, 100);
});

test('清单里的路径不是 audio/ 下的普通文件名（例如 ../ 或绝对路径）就不会被读取', async () => {
  await seed([{ id: 'l1', courseId: 'c1', title: 'A', hasAudio: true }], []);
  const data = await D.exportAll();
  data.audio = [{ lessonId: 'l1', mime: 'audio/webm', size: 3, file: '../evil.webm' }, { lessonId: 'zzz', mime: 'audio/webm', size: 3, file: 'audio/zzz.webm' }];
  const zip = await Z.buildZip([{ name: 'data.json', data: JSON.stringify(data) }, { name: '../evil.webm', data: 'abc' }, { name: 'audio/zzz.webm', data: 'abc' }]);
  const r = await B.restoreBackup(zip);
  assert.deepEqual(r.missing, ['l1']);
  assert.equal(r.audio, 0);
  assert.equal(await D.db.get('audio', 'l1'), undefined);
});

test('备份提醒 backupDue：有新的带录音的课才提醒；从没备份过立刻提醒；近期备份过 / 稍后再说 / 没有录音都不提醒', () => {
  const DAY = 86400000, now = 1_800_000_000_000;
  const L = (id, at, hasAudio = true) => ({ id, hasAudio, createdAt: at });
  assert.equal(B.backupDue({ lessons: [], last: null, now }).due, false);
  assert.equal(B.backupDue({ lessons: [L('a', now - DAY, false)], last: null, now }).due, false);
  const never = B.backupDue({ lessons: [L('a', now - DAY)], last: null, now });
  assert.deepEqual([never.due, never.never, never.fresh], [true, true, 1]);
  assert.equal(B.backupDue({ lessons: [L('a', now - 10 * DAY)], last: { at: now - 5 * DAY }, now }).due, false);   // 备份之后没有新课
  assert.equal(B.backupDue({ lessons: [L('a', now - 1 * DAY)], last: { at: now - 2 * DAY }, now }).due, false);    // 刚备份过
  const stale = B.backupDue({ lessons: [L('a', now - 4 * DAY), L('b', now - 1 * DAY)], last: { at: now - 5 * DAY }, now });
  assert.deepEqual([stale.due, stale.fresh, stale.days], [true, 2, 5]);
  assert.equal(B.backupDue({ lessons: [L('a', now - DAY)], last: null, now, snoozeUntil: now + DAY }).due, false);
  assert.equal(B.backupDue({ lessons: [L('a', now - DAY)], last: null, now, snoozeUntil: now - 1 }).due, true);
});

test('存储工具：fmtBytes；没有 navigator.storage 时不报错（返回不支持 / false）', async () => {
  assert.equal(S.fmtBytes(0), '0 B'); assert.equal(S.fmtBytes(1023), '1023 B'); assert.equal(S.fmtBytes(1536), '1.5 KB');
  assert.equal(S.fmtBytes(5 * 1024 ** 3), '5.0 GB'); assert.equal(S.fmtBytes(250 * 1024 ** 2), '250 MB'); assert.equal(S.fmtBytes(NaN), '0 B');
  const st = await S.storageStatus();
  assert.equal(typeof st.supported, 'boolean');
  assert.equal(await S.requestPersist().catch(() => 'threw'), false === st.supported ? false : await S.requestPersist());
});

test('practice audio segments survive ZIP and JSON restore alongside existing classroom recordings', async()=>{
 await seed([{id:'l1',title:'Classroom',hasAudio:true}],[['l1',bytes(50),'audio/webm']]);
 const audioKeys=['practice-p_one-000000','practice-p_one-000001'];
 await D.db.put('kv',{key:'practice:session:p_one',value:{id:'p_one',turns:[{id:'t0',role:'self',text:'My original speech'}],audioKeys}});
 for(const [i,key] of audioKeys.entries())await D.db.put('audio',{lessonId:key,blob:new Blob([bytes(100+i,i+5)]),mime:'audio/webm'});
 const json=await D.exportAll();await D.importAll(json,{audio:'keep'});assert.equal((await D.db.all('audio')).length,3);
 const b=await B.buildBackup();await D.clearAll();const restored=await B.restoreBackup(b.blob);assert.equal(restored.audio,3);
 for(const [i,key] of audioKeys.entries())assert.ok(await same((await D.db.get('audio',key)).blob,bytes(100+i,i+5)));
 assert.equal((await D.db.get('kv','practice:session:p_one')).value.turns[0].text,'My original speech');
});

test('corrupt practice audio is rejected before replacing current data',async()=>{
 await seed([{id:'safe',title:'Keep this',hasAudio:false}],[]);
 const data=await D.exportAll();data.kv.push({key:'practice:session:p',value:{id:'p',audioKeys:['practice-p-000000']}});data.audio=[{lessonId:'practice-p-000000',mime:'audio/webm',size:3,file:'audio/practice-p-000000.webm'}];
 const blob=await Z.buildZip([{name:'data.json',data:JSON.stringify(data)},{name:'audio/practice-p-000000.webm',data:'abc'}]);
 const raw=new Uint8Array(await blob.arrayBuffer());const needle=Buffer.from('abc');const offset=Buffer.from(raw).indexOf(needle);assert.ok(offset>0);raw[offset]^=0xff;
 await assert.rejects(B.restoreBackup(new Blob([raw])),/校验失败/);assert.equal((await D.db.get('lessons','safe')).title,'Keep this');
});
