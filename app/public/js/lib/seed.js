// Original synthetic examples for the open-source demo; no real classroom transcript.
import { estimateTimeline } from './text.js';
import { rulesFor, scanCorrections } from './glossary.js';
import { newSrs } from './srs.js';
export const TAG_COLORS = ['#3b5bdb', '#0ca678', '#2f9e44', '#f59f00', '#e8590c', '#d6336c', '#7048e8', '#868e96'];
export const DEFAULT_TAGS = [
  { id: 'tag_term', name: '术语密集', color: TAG_COLORS[0] },
  { id: 'tag_fast', name: '语速快', color: TAG_COLORS[4] },
  { id: 'tag_accent', name: '口音', color: TAG_COLORS[5] },
  { id: 'tag_formula', name: '公式口述', color: TAG_COLORS[1] },
  { id: 'tag_stress', name: '老师强调', color: TAG_COLORS[3] },
  { id: 'tag_exam', name: '考点', color: TAG_COLORS[2] },
];
const TREE = [
  ['A decision tree is a sequence of questions that leads to a prediction.', '决策树通过一系列问题得到预测。', 'Un arbre de décision utilise une suite de questions pour prédire.'],
  ['Imagine sorting twelve toy blocks by color and shape.', '想象按颜色和形状对十二块积木分类。', 'Imaginez douze cubes à classer par couleur et par forme.'],
  ['The first question could ask whether a block is blue.', '第一个问题可以是这块积木是否为蓝色。', 'La première question peut porter sur la couleur bleue.'],
  ['Each answer sends the block along a different branch.', '每个答案让积木沿着不同分支前进。', 'Chaque réponse dirige le cube vers une branche.'],
  ['A leaf contains the final predicted category.', '叶节点包含最后预测的类别。', 'Une feuille contient la catégorie prédite.'],
  ['A feature is a measurable property such as width or color.', '特征是宽度或颜色等可衡量的属性。', 'Une caractéristique est une propriété mesurable.'],
  ['An ASR system might write decision treats when the speaker means decision trees.', '语音识别可能把 decision trees 误写成 decision treats。', 'La reconnaissance peut confondre decision trees et decision treats.'],
  ['Use the surrounding explanation to check an uncertain technical term.', '结合上下文核对不确定的术语。', 'Vérifiez un terme incertain avec son contexte.'],
  ['If a tree memorizes every training block, it may fail on new blocks.', '若树记住了所有训练积木，遇到新积木时可能表现不好。', 'Un arbre qui mémorise les exemples peut échouer sur de nouveaux cubes.'],
  ['This problem is called overfitting.', '这个问题叫过拟合。', 'Ce problème se nomme le surapprentissage.'],
  ['Hold out some examples before training and use them for evaluation.', '训练前留出一部分样本，用来评估。', 'Réservez des exemples avant de construire le modèle.'],
  ['For practice, draw a small tree with two questions and explain each branch.', '练习：画一棵包含两个问题的小树，并解释各个分支。', 'Dessinez un petit arbre à deux questions et expliquez ses branches.'],
];
const VECTOR = [
  ['A vector can describe a direction and a magnitude.', '向量可以描述方向和大小。', 'Un vecteur décrit une direction et une grandeur.'],
  ['Place a point two units right and one unit up.', '将点放在向右两格、向上一格的位置。', 'Placez un point deux unités à droite et une unité en haut.'],
  ['Its coordinate vector is two, one.', '它的坐标向量是二、一。', 'Son vecteur de coordonnées est deux, un.'],
  ['The dot product multiplies corresponding coordinates and adds the results.', '点积把对应坐标相乘，再相加。', 'Le produit scalaire multiplie puis additionne les coordonnées correspondantes.'],
  ['With the vector one, zero, this dot product is two.', '与向量一、零的点积为二。', 'Avec le vecteur un, zéro, le produit scalaire vaut deux.'],
  ['A speech recognizer could confuse dot product with dog product.', '语音识别可能将 dot product 听成 dog product。', 'Un outil vocal peut confondre dot product et dog product.'],
  ['Keep the original transcript until you have checked the recording.', '核对录音之前保留原始转录。', 'Conservez la transcription initiale avant de vérifier le son.'],
  ['A linear classifier uses a weighted sum and a bias.', '线性分类器使用加权和与偏置。', 'Un classificateur linéaire utilise une somme pondérée et un biais.'],
  ['The sign of this score selects one of two categories.', '分数的正负可以选择两个类别之一。', 'Le signe de ce score sélectionne une des deux catégories.'],
  ['Points near the boundary deserve special attention.', '边界附近的点值得特别关注。', 'Les points proches de la frontière méritent une attention particulière.'],
  ['Changing the bias shifts the boundary without changing its orientation.', '改变偏置会平移边界，但不改变其朝向。', 'Changer le biais déplace la frontière sans modifier son orientation.'],
  ['Try three points and calculate their scores by hand.', '试着手算三个点的分数。', 'Calculez à la main les scores de trois points.'],
];
export function buildSeed(now = Date.now()) {
  const courses = [
    { id: 'c_seed_bio', name: '决策树入门 · Demo', term: '示例课程', color: TAG_COLORS[0], srcLang: 'en', createdAt: now, sample: true, glossary: [] },
    { id: 'c_seed_ml', name: '向量与分类 · Demo', term: '示例课程', color: TAG_COLORS[6], srcLang: 'en', createdAt: now, sample: true, glossary: [] },
  ];
  const transcripts = [], lessons = [], clips = [];
  [TREE, VECTOR].forEach((rows, k) => {
    const course = courses[k], id = k ? 'l_seed_ml1' : 'l_seed_bio1';
    const cues = rows.map(([text, zh, fr], i) => ({ i, start: 0, end: 0, text, tr: { zh, fr }, ...(i % 6 === 0 ? { paraStart: true } : {}) }));
    const duration = estimateTimeline(cues);
    const titles = k ? ['坐标与点积', '分类分数与边界'] : ['问题、分支与预测', '识别错误与模型评估'];
    const parts = titles.map((title, j) => ({ id: `p${j+1}`, title, startCue: j*6, endCue: j*6+5, summary: '原创演示内容，可用来体验逐句回听和笔记整理。' }));
    lessons.push({ id, courseId: course.id, title: k ? '二维向量（原创演示）' : '积木分类（原创演示）', date: '2026-01-01', srcLang: 'en', duration, timeline: 'estimated', hasAudio: false, parts, anchors: [], sample: true, sourceName: 'synthetic demo', createdAt: now, stats: { sentences: cues.length, words: cues.reduce((s,c)=>s+c.text.split(/\s+/).length,0) }, corrections: scanCorrections(cues, rulesFor(course)) });
    transcripts.push({ lessonId: id, cues });
    const cue = k ? 5 : 6;
    clips.push({ id: `cl_${id}_${cue}`, lessonId: id, kind: 'stuck', startCue: cue, endCue: cue, reason: 'term', note: '练习识别专业术语', tags: [], practice: true, status: 'open', source: 'seed', createdAt: now, srs: newSrs(now) });
  });
  return { courses, lessons, transcripts, clips, tags: DEFAULT_TAGS };
}
