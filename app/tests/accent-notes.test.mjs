// 讲者口音 / 课程术语表生成 / 课中自动纠错 / 课堂笔记释义 的纯逻辑测试。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const L = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/js/lib/');
const A = await import(L + 'ai-tasks.js');
const G = await import(L + 'glossary.js');
const GL = await import(L + 'gloss.js');

const course = {
  id: 'c1', name: 'DemoML', background: 'DemoML — 第 1 周 决策树；第 2 周 SVM',
  glossary: [
    { term: 'dot product', heardAs: ['dog product', 'dock product'], note: '点积' },
    { term: 'support vector machine', heardAs: ['super vector machine', 'support vector'], note: '支持向量机' },
    { term: 'regression', heardAs: ['reversion', 'tree'], note: '回归' },
    { term: 'Gini', heardAs: ["Ginny's"], note: '基尼' },
  ],
};

test('accentOf：课程设置优先，否则用全局设置，默认法语口音', () => {
  assert.equal(A.cleanHints({ accent: 'fr' }).accent, 'fr');
  assert.equal(A.cleanHints({ accent: 'xx' }).accent, 'none');
  assert.equal(G.accentOf({}, {}), 'fr');
  assert.equal(G.accentOf({}, { accent: 'none' }), 'none');
  assert.equal(G.accentOf({ accent: 'fr' }, { accent: 'none' }), 'fr');
  assert.equal(G.accentOf({ accent: 'none' }, { accent: 'fr' }), 'none');
  assert.equal(G.accentOf({ accent: '' }, { accent: 'none' }), 'none', '空字符串 = 跟随全局');
});

test('courseHints：术语、已知听错（课程术语表在前，起始词表补充）、背景；cleanHints 限长去脏', () => {
  const h = G.courseHints(course, { accent: 'fr' });
  assert.equal(h.accent, 'fr'); assert.deepEqual(h.glossary.slice(0, 2), ['dot product', 'support vector machine']);
  assert.deepEqual(h.fixes[0], ['dog product', 'dot product']);
  assert.ok(h.fixes.length > 8 && h.fixes.length <= 60, '含起始词表且有上限：' + h.fixes.length);
  assert.match(h.background, /决策树/);
  const c = A.cleanHints({ accent: 'fr', glossary: ['a', '', 5, 'x'.repeat(500)], fixes: [['w', 'r'], ['only'], null, ['', 'z']], background: 'b'.repeat(9000) });
  assert.equal(c.glossary.length, 3); assert.equal(c.glossary[2].length, 120);
  assert.deepEqual(c.fixes, [['w', 'r']]); assert.equal(c.background.length, 3000);
});

test('提示词：口音说明、已知听错、课程背景进入笔记 / 语言拆解 / 翻译 / 词释义', () => {
  const hints = { accent: 'fr', glossary: ['dot product'], fixes: [['dog product', 'dot product']], background: 'DemoML — SVM' };
  const n = A.notesTask({ course: 'DemoML', title: 't', cues: [{ i: 0, t: 'hello' }], ...hints });
  assert.match(n.system, /native French speaker/); assert.match(n.user, /"dog product" → "dot product"/); assert.match(n.user, /Course background/);
  const l = A.languageTask({ course: 'DemoML', cues: [{ i: 0, t: 'x' }], ...hints });
  assert.match(l.system, /French-accent patterns/); assert.match(l.user, /Course glossary.*dot product/);
  const t = A.translateTask({ items: [{ i: 0, t: 'a dog product' }], source: 'en', target: 'zh', ...hints });
  assert.match(t.system, /strong French accent/); assert.match(t.system, /known mis-hearings/); assert.ok(t.system.length < 1400, '实时翻译的提示词要短');
  const g = A.glossTask({ items: [{ i: 0, t: 'margin' }], context: ['the margin is'], ...hints });
  assert.match(g.system, /bilingual dictionary/); assert.deepEqual(JSON.parse(g.user).words,[{i:0,original:'margin'}]); assert.match(g.user, /the margin is/);
  // 没有口音设置时不加口音段落
  assert.ok(!A.notesTask({ cues: [], accent: 'none' }).system.includes('native French speaker'));
  assert.ok(!A.translateTask({ items: [], source: 'en', target: 'zh' }).system.includes('French accent'));
});

test('glossaryTask / sanitizeGlossary：只有题目也能生成；去重、限长；危险的"听成"被丢掉', () => {
  const t = A.glossaryTask({ course: 'DemoML', background: '', existing: ['margin'], accent: 'fr' });
  assert.match(t.user, /only the course title is known/); assert.match(t.user, /Existing glossary.*margin/); assert.match(t.system, /French speaker/);
  const out = A.sanitizeGlossary({ terms: [
    { term: 'support vector machine', zh: '支持向量机', heard_as: ['super vector machine', 'the', 'tree', 'support vector machine', 'ab', 'super vector machine'] },
    { term: 'Margin', zh: '间隔', heard_as: [] },          // 已有（忽略大小写）→ 丢掉
    { term: 'x', zh: '无效', heard_as: [] },                // 太短
    { term: 'hyperplane', zh: '超平面', heardAs: ['hyper plane'] },
  ] }, ['margin']);
  assert.deepEqual(out.map((x) => x.term), ['support vector machine', 'hyperplane']);
  assert.deepEqual(out[0].heardAs, ['super vector machine'], '常见词、与术语相同、太短、重复的"听成"都被去掉');
  assert.equal(out[0].note, '支持向量机'); assert.deepEqual(out[1].heardAs, ['hyper plane']);
  assert.deepEqual(A.sanitizeGlossary(null), []);
});

test('mergeGlossary：新词追加；已有词只补空白，不覆盖用户写的；听成不重复', () => {
  const ex = [{ term: 'Margin', heardAs: ['mar gin'], note: '边距（我自己写的）' }, { term: 'kernel', heardAs: [], note: '' }];
  const m = G.mergeGlossary(ex, [
    { term: 'margin', heardAs: ['mar gin', 'margine'], note: '间隔' },
    { term: 'kernel', heardAs: ['colonel'], note: '核' },
    { term: 'hyperplane', heardAs: ['hyper plane'], note: '超平面' },
  ]);
  assert.equal(m.added, 1); assert.equal(m.filled, 2);
  const by = Object.fromEntries(m.glossary.map((g) => [g.term, g]));
  assert.equal(by.Margin.note, '边距（我自己写的）'); assert.deepEqual(by.Margin.heardAs, ['mar gin', 'margine']);
  assert.equal(by.kernel.note, '核'); assert.deepEqual(by.kernel.heardAs, ['colonel']);
  assert.deepEqual(ex[0].heardAs, ['mar gin'], '不改原数据');
});

test('liveRules：只取不易误伤的"听成"（两个词以上或 ≥ 7 个字母；不是常见词；不是术语本身的一部分）', () => {
  const rules = G.liveRules(course);
  const wrongs = rules.map((r) => r.wrong);
  assert.ok(wrongs.includes('dog product') && wrongs.includes('dock product') && wrongs.includes('super vector machine') && wrongs.includes('reversion'));
  assert.ok(!wrongs.includes('support vector'), '"support vector" 是 "support vector machine" 的一部分：会改出重复');
  assert.ok(!wrongs.includes('tree'), '常见词不自动替换');
  assert.ok(!wrongs.includes("Ginny's"), '单个短词不自动替换');
  assert.ok(rules[0].wrong.length >= rules.at(-1).wrong.length, '长的优先');
});

test('applyLiveFixes：替换并保留大小写，原文放在 raw，记录 fx；没有命中时原样', () => {
  const rules = G.liveRules(course);
  const r = G.applyLiveFixes('So the Dog Product of the normal vector, and a super vector machine.', rules);
  assert.equal(r.text, 'So the Dot product of the normal vector, and a support vector machine.', '首字母大小写沿用（matchCase 只处理首字母）');
  assert.equal(r.raw, 'So the Dog Product of the normal vector, and a super vector machine.');
  assert.deepEqual(r.fx.map((f) => f.wrong).sort(), ['dog product', 'super vector machine']);
  assert.deepEqual(G.applyLiveFixes('nothing to fix here', rules), { text: 'nothing to fix here' });
  assert.equal(G.applyLiveFixes('a reversion line', rules).text, 'a regression line');
  assert.equal(G.applyLiveFixes('mydog product', rules).text, 'mydog product', '词边界');
});

test('appliedFromFx：课中自动改过的 → 归档时成为"已采纳"的纠错，课后可撤销', () => {
  const cues = [
    { i: 0, start: 0, end: 2, text: 'a dot product', raw: 'a dog product', fx: [{ wrong: 'dog product', right: 'dot product' }] },
    { i: 1, start: 2, end: 4, text: 'fine' },
    { i: 2, start: 4, end: 6, text: 'dot product again', raw: 'dog product again', fx: [{ wrong: 'dog product', right: 'dot product' }] },
  ];
  const a = G.appliedFromFx(cues);
  assert.equal(a.length, 1); assert.deepEqual(a[0], { wrong: 'dog product', right: 'dot product', reason: '课中按术语表自动纠错', count: 2, cues: [0, 2], state: 'applied', src: 'glossary' });
  const n = G.revertCorrection(cues, a[0]);
  assert.equal(n, 2); assert.equal(cues[0].text, 'a dog product'); assert.ok(!cues[0].fx && !cues[0].raw);
});

test('isTerm / offlineGloss：词条 vs 句子；课程术语表 > 内置领域词典；"听成"的写法给出正确术语的释义', () => {
  assert.equal(GL.isTerm('margin'), true); assert.equal(GL.isTerm('decision boundary'), true);
  assert.equal(GL.isTerm('Keep in mind that the margin matters.'), false); assert.equal(GL.isTerm('what is this?'), false);
  assert.deepEqual(GL.offlineGloss('Dot Products', course), { gloss: '点积', src: 'glossary', term: 'dot product' }, '复数/大小写');
  assert.match(GL.offlineGloss('dog product', course).gloss, /^→ dot product：点积/);
  const dom = GL.offlineGloss('hyperplane', { glossary: [] });
  assert.equal(dom.src, 'domain'); assert.match(dom.gloss, /^n\. 超平面/);
  assert.match(GL.offlineGloss('decision treats', { glossary: [] }).gloss, /^→ decision tree：/);
  assert.equal(GL.offlineGloss('serendipity', course), null);
  assert.equal(GL.offlineGloss('', course), null);
});

test('lookupGloss：离线命中不走网络；没有翻译服务时给出原因而不是抛错', async () => {
  globalThis.self ||= globalThis; // 浏览器里有 self；Node 里补上（api.js 用它探测内置 Translator）
  const a = await GL.lookupGloss('margin', { course: { glossary: [{ term: 'margin', note: '间隔（我的）' }] } });
  assert.deepEqual([a.gloss, a.src], ['间隔（我的）', 'glossary']);
  const b = await GL.lookupGloss('serendipity', { course });
  assert.equal(b.src, 'none'); assert.match(b.err, /翻译服务|API/);
});

// ---------- 课堂讲解 ----------
const R = await import(L + 'recap.js');

test('recapTask：中文讲解、术语/表达/易听错三类英语条目、口音与课程提示、之前的讲解用于连贯', () => {
  const cues = [{ i: 40, t: 'we define the margin' }, { i: 41, t: 'as the distance' }];
  const t = A.recapTask({ course: 'DemoML', title: 'SVM', explainLang: 'zh', lang: 'en', cues, prior: ['p1', 'p2', 'p3'], accent: 'fr', glossary: ['margin'], fixes: [['dog product', 'dot product']], background: 'SVM week' });
  assert.match(t.system, /patient teaching assistant/); assert.match(t.system, /Simplified Chinese/); assert.match(t.system, /"listening"/); assert.match(t.system, /native French speaker/);
  assert.match(t.user, /40\|we define the margin/); assert.match(t.user, /Earlier recaps/); assert.ok(t.user.includes('2. p3') && !t.user.includes('p1'), '只带最近两段');
  assert.match(t.user, /"dog product" → "dot product"/); assert.match(t.user, /Course background/);
  assert.deepEqual(Object.keys(t.schema.properties), ['title', 'summary', 'key_points', 'explain', 'language']);
  assert.equal(A.recapTask({ cues, lang: 'fr' }).system.includes('French (français)') || A.recapTask({ cues, lang: 'fr' }).system.includes('French'), true, '法语课时语言说明跟着变');
  assert.ok(!A.recapTask({ cues, accent: 'none' }).system.includes('native French speaker'));
});

test('sanitizeRecap：cue 限制在这一段内；数组限长；缺字段的条目被丢；没有 summary 视为无效', () => {
  const d = {
    summary: ' 这一段讲了间隔。 ',
    key_points: [{ text: 'a', cue: 5 }, { text: '', cue: 41 }, { text: 'b', cue: 999 }, ...Array.from({ length: 10 }, (_, k) => ({ text: 'k' + k, cue: 41 }))],
    explain: [{ term: 'margin', explanation: '间隔是……', cue: 41 }, { term: '', explanation: 'x', cue: 41 }],
    language: [{ phrase: 'keep in mind', meaning: '记住', note: '强调', kind: 'phrase', cue: 40 }, { phrase: 'x', meaning: '', kind: 'term', cue: 40 }, { phrase: 'dot', meaning: '点', kind: 'weird', cue: 'nope' }],
  };
  const r = A.sanitizeRecap(d, 40, 45);
  assert.equal(r.summary, '这一段讲了间隔。');
  assert.deepEqual(r.keyPoints.slice(0, 2).map((x) => x.cue), [40, 45], '越界的 cue 被夹到这一段范围内');
  assert.equal(r.keyPoints.length, 6, '要点最多 6 条');
  assert.equal(r.explain.length, 1);
  assert.deepEqual(r.language.map((x) => [x.phrase, x.kind, x.cue]), [['keep in mind', 'phrase', 40], ['dot', 'term', 40]]);
  assert.equal(A.sanitizeRecap({ summary: '' }, 0, 1), null); assert.equal(A.sanitizeRecap(null, 0, 1), null);
});

test('recapDue：开启、不忙、新句子够多、满一个间隔才触发', () => {
  const base = { lines: 30, lastIdx: 10, elapsed: 500, lastAt: 0, intervalMin: 7, busy: false };
  assert.equal(R.recapDue(base), true);
  assert.equal(R.recapDue({ ...base, elapsed: 400 }), false, '没到 7 分钟');
  assert.equal(R.recapDue({ ...base, intervalMin: 0 }), false, '关闭');
  assert.equal(R.recapDue({ ...base, busy: true }), false, '正在生成');
  assert.equal(R.recapDue({ ...base, lines: 15 }), false, '只有 5 句新内容');
  assert.equal(R.recapDue({ ...base, lastAt: 200, elapsed: 700 }), true, '从上次起算');
  assert.equal(R.recapDue({ ...base, intervalMin: 0.25, elapsed: 20 }), true, '允许小数分钟（测试用）');
});

test('takeSegment：从上次之后取，句子序号是整堂课的；太长时只取最近的', () => {
  const lines = Array.from({ length: 12 }, (_, k) => ({ text: `sentence number ${k} with five words`, start: k * 5, end: k * 5 + 4 }));
  const a = R.takeSegment(lines, 4);
  assert.deepEqual([a.from, a.to, a.cues[0].i, a.cues.at(-1).i, a.cues.length], [4, 11, 4, 11, 8]);
  assert.equal(R.takeSegment(lines, 12), null);
  const long = R.takeSegment(lines, 0, 30);   // 每句 6 个词，最多 30 词 → 最近 5 句
  assert.deepEqual([long.from, long.cues.length], [7, 5]);
});

test('offlineRecap：没有 AI 时挑几句原话与术语；cue 映射回整堂课的序号', () => {
  const lines = [
    'Okay so today we talk about support vector machines.', 'The margin is the distance to the closest points.', 'Keep in mind that only the support vectors matter.',
    'And this part here is just a dot product of the normal vector with the feature vector.', 'The hyperplane separates the two classes.', 'We want the widest margin possible.',
    'Remember that the margin depends on the support vectors.', 'So the kernel function gives a dot product in a higher dimension.', 'Okay.', 'Any questions about the hyperplane?',
  ].map((text, k) => ({ text, start: 100 + k * 6, end: 100 + k * 6 + 5 }));
  const pad = Array.from({ length: 20 }, () => ({ text: 'filler', start: 0, end: 1 }));
  const r = R.offlineRecap([...pad, ...lines], 20, 29, []);
  assert.match(r.summary, /离线粗略版/); assert.ok(r.keyPoints.length >= 2 && r.keyPoints.every((x) => x.cue >= 20 && x.cue <= 29), JSON.stringify(r.keyPoints));
  assert.deepEqual(r.explain, []);
  assert.ok(r.language.some((x) => /hyperplane/i.test(x.phrase) && /超平面/.test(x.meaning)), JSON.stringify(r.language));
  assert.ok(r.language.every((x) => x.cue >= 20 && x.cue <= 29));
  assert.equal(R.offlineRecap([], 0, 0, []), null);
});
