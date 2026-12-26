// 窗口布局 / 目录 / 时间正序 的纯逻辑测试（不碰 DOM）。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const L = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/js/lib/');
const P = await import(L + 'panes.js');
const A = await import(L + 'ai-tasks.js');
const R = await import(L + 'recap.js');

test('clampWidth：不小于最小宽度，另一边至少留 minOther，不超过容器的 72%', () => {
  const o = { min: 260, minOther: 312 };
  assert.equal(P.clampWidth(100, 1144, o), 260);
  assert.equal(P.clampWidth(500, 1144, o), 500);
  assert.equal(P.clampWidth(5000, 1144, o), Math.floor(1144 * 0.72));     // 72% 比 total-312=832 更小
  assert.equal(P.clampWidth(5000, 700, o), 388);                           // 700-312 比 72% (504) 更小
  assert.equal(P.clampWidth(5000, 500, o), 260);                           // 容器太窄：以最小宽度为准
  assert.equal(P.clampWidth(NaN, 1000, o), 260);
  assert.equal(P.clampWidth(300.6, 1144, o), 301);
});

test('clampRatio：上下两个窗口各至少留 minPx；放不下就取一半；坏值回到一半', () => {
  assert.equal(P.clampRatio(0, 800, { minPx: 100 }), 100 / 800);
  assert.equal(P.clampRatio(1, 800, { minPx: 100 }), 1 - 100 / 800);
  assert.equal(P.clampRatio(0.4, 800, { minPx: 100 }), 0.4);
  assert.equal(P.clampRatio(0.2, 150, { minPx: 100 }), 0.5);
  assert.equal(P.clampRatio(NaN, 800), 0.5);
  assert.equal(P.clampRatio(7, 0), 0.5);
  assert.ok(P.clampRatio(7, 900) < 1);
});

test('指针位置换算：右侧窗口宽度、上方窗口占比', () => {
  assert.equal(P.widthFromPointer(900, { right: 1300 }, 10), 395);
  assert.equal(P.ratioFromPointer(300, { top: 100, height: 400 }), 0.5);
  assert.equal(P.ratioFromPointer(300, { top: 100, height: 0 }), 0.5);
});

test('byTime：按时间升序，同一时间保持原来的先后，不改原数组；缺字段按 0', () => {
  const a = [{ id: 'c', t: 30 }, { id: 'a', t: 5 }, { id: 'b', t: 5 }, { id: 'z' }];
  const b = P.byTime(a);
  assert.deepEqual(b.map((x) => x.id), ['z', 'a', 'b', 'c']);
  assert.deepEqual(a.map((x) => x.id), ['c', 'a', 'b', 'z']);
  assert.deepEqual(P.byTime([{ t0: 9 }, { t0: 2 }], 't0').map((x) => x.t0), [2, 9]);
  assert.deepEqual(P.byTime(undefined), []);
});

test('recapTitle：AI 短标题 → 离线版的高频主题 → 总结第一句；太长会截断', () => {
  assert.equal(P.recapTitle({ title: '点积与法向量', summary: '……' }), '点积与法向量');
  assert.equal(P.recapTitle({ summary: '这一段约 1 分钟，共 8 句，高频主题：vector、direction、signs。（离线粗略版：只挑出了几句原话…）' }), 'vector、direction、signs');
  assert.equal(P.recapTitle({ summary: '这一段约 1 分钟，共 8 句，高频主题：—。（离线粗略版：…）' }), '这一段约 1 分钟，共 8 句，高频主题：—。');
  assert.equal(P.recapTitle({ summary: '老师先复习了点积。接着讲了决策边界。' }), '老师先复习了点积。');
  assert.equal(P.recapTitle({ summary: 'x'.repeat(60) }, 10), 'x'.repeat(9) + '…');
  assert.equal(P.recapTitle({}), '');
  assert.equal(P.recapTitle(null), '');
  assert.equal(P.recapTitle({ title: '  ', summary: '总结。' }), '总结。');
});

test('activeIndex：滚动到哪一章；滚到底算最后一章；空列表 -1', () => {
  const tops = [0, 300, 700, 1100];
  assert.equal(P.activeIndex(tops, 0), 0);
  assert.equal(P.activeIndex(tops, 288), 1);          // 提前量 12：差 12px 到顶就算读到下一章
  assert.equal(P.activeIndex(tops, 287), 0);
  assert.equal(P.activeIndex(tops, 800), 2);
  assert.equal(P.activeIndex(tops, 800, { atBottom: true }), 3);
  assert.equal(P.activeIndex([], 100), -1);
  assert.equal(P.activeIndex([500], 0), 0);           // 第一章还没到顶也算第一章
});

test('讲解卡的短标题：AI 返回的 title 被整理（去结尾标点、限长），没有 title 也能用；离线版用高频词', () => {
  const ok = A.sanitizeRecap({ title: '点积与法向量。', summary: '总结', key_points: [], explain: [], language: [] }, 0, 5);
  assert.equal(ok.title, '点积与法向量');
  assert.equal(A.sanitizeRecap({ summary: '总结' }, 0, 5).title, '');
  assert.equal(A.sanitizeRecap({ title: 'a'.repeat(100), summary: '总结' }, 0, 5).title.length, 40);
  assert.equal(A.sanitizeRecap({ title: '没有总结' }, 0, 5), null);
  const lines = Array.from({ length: 9 }, (_, i) => ({ text: `The vector direction matters here, number ${i}.`, start: i * 5, end: i * 5 + 4 }));
  const off = R.offlineRecap(lines, 0, 8, []);
  assert.ok(off.title.length > 0 && !off.title.includes('。'));
});

test('讲解任务的提示词和结构里包含 title', () => {
  const t = A.recapTask({ course: 'ML', title: 'L1', cues: [{ i: 0, t: 'hello there' }] });
  assert.match(t.system, /title:/);
  assert.ok(t.schema.properties.title);
  assert.ok(t.schema.required.includes('title'));
});
