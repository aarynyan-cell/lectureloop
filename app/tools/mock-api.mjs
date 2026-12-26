// 本地模拟 Claude (/v1/messages，SSE 流式) 与 Google Translate v2，用于没有密钥时开发/联调/测试。
// 用法：npm run dev:mock（同时启动模拟服务与应用）；或单独 npm run mock。
import http from 'node:http';

const PORT = Number(process.env.MOCK_PORT || 8788);
export const last = { claude: null, google: null };

const WRONG_RIGHT = [
  ['dog product', 'dot product', '近音 /t/→/g/'],
  ['decision treats', 'decision trees', '近音'],
  ['super vector', 'support vector', '弱读'],
  ["ginny's score", 'Gini score', '外来词读音'],
  ['linear reversion', 'linear regression', '近音'],
];

function parseLines(text, marker) {
  const body = text.split(marker).pop() || '';
  return body.split('\n').map((l) => l.match(/^(\d+)\|(.*)$/)).filter(Boolean).map((m) => ({ i: +m[1], t: m[2] }));
}

function answer(body) {
  const sys = String(body.system || body.messages?.find((m) => m.role === 'system')?.content || '');
  const user = String(body.messages?.filter((m) => m.role === 'user').at(-1)?.content || '');
  if (user.includes('TRIGGER_REFUSAL')) return { refusal: true };

  if (sys.includes('study notes')) {
    const cues = parseLines(user, 'Transcript:\n');
    const n = cues.length;
    const step = Math.max(1, Math.floor(n / 6));
    const pick = (k) => cues[Math.min(n - 1, k)];
    const parts = [];
    for (let k = 0; k < n; k += Math.max(20, Math.floor(n / 5))) parts.push({ start_cue: cues[k].i, title: `第 ${parts.length + 1} 部分（模拟）`, summary: `模拟摘要：${pick(k).t.slice(0, 60)}…` });
    return {
      overview: '【模拟数据】本节课介绍了若干核心概念，并通过例子说明其用法。',
      parts,
      key_points: Array.from({ length: 6 }, (_, k) => ({ text: `【模拟】要点 ${k + 1}：${pick(k * step).t.slice(0, 80)}`, cue: pick(k * step).i })),
      concepts: [{ term: 'decision tree', definition: '【模拟】决策树：用一系列条件判断做分类的模型', cue: pick(1).i }],
      formulas: [{ expression: 'y(wᵀx + b) ≥ 1', spoken: 'y times w dot x plus b is greater than or equal to one', explanation: '【模拟】点被正确分类且位于间隔之外', cue: pick(2 * step).i }],
      emphasized: cues.filter((c) => /keep in mind|remember|important/i.test(c.t)).slice(0, 3).map((c) => ({ text: c.t.slice(0, 120), cue: c.i })),
      questions: [{ text: '【模拟】这一步为什么需要归一化？', cue: pick(3 * step).i }],
    };
  }

  if (sys.includes('language-learning')) {
    const cues = parseLines(user, 'Transcript:\n');
    const all = cues.map((c) => c.t.toLowerCase()).join('\n');
    const corrections = WRONG_RIGHT.filter(([w]) => all.includes(w)).map(([wrong, right, reason]) => ({ wrong, right, reason }));
    const c0 = cues[0]?.i ?? 0;
    return {
      corrections,
      vocab: [
        { term: 'decision tree', pos: 'n.', kind: 'term', cue: c0, def: { zh: '决策树', en: 'A model that classifies data with a series of yes/no questions.', fr: 'arbre de décision' }, heard_as: ['decision treats'] },
        { term: 'keep in mind', pos: 'phrase', kind: 'phrase', cue: c0, def: { zh: '记住', en: 'to remember something important', fr: 'garder à l’esprit' }, heard_as: [] },
      ],
      patterns: [{ fn: 'emphasize', template: 'Keep in mind that …', explain: '【模拟】用于强调需要记住的点', cue: c0, extensions: [{ en: 'Keep in mind that the margin depends only on the support vectors.', zh: '记住：间隔只取决于支持向量。' }] }],
    };
  }

  // 课堂讲解（模拟：根据这一段的第一句 / 中间 / 最后一句生成固定结构）
  if (sys.includes('patient teaching assistant')) {
    const cues = parseLines(user, 'Transcript (this stretch):\n');
    const first = cues[0], mid = cues[Math.floor(cues.length / 2)], last = cues.at(-1);
    const prior = /Earlier recaps[^\n]*\n([\s\S]*?)\n\nTranscript/.exec(user)?.[1] || '';
    return {
      title: `模拟主题${cues.length}句`,
      summary: `【模拟总结】这一段共 ${cues.length} 句，从“${first.t.slice(0, 40)}”讲到“${last.t.slice(0, 40)}”。${prior ? '承接前面的内容。' : ''}`,
      key_points: [{ text: `【模拟要点】${first.t.slice(0, 60)}`, cue: first.i }, { text: `【模拟要点】${last.t.slice(0, 60)}`, cue: last.i }],
      explain: [{ term: 'dot product', explanation: '【模拟讲解】两个向量对应分量相乘再相加，结果是一个数，用来衡量方向有多一致。', cue: mid.i }],
      language: [
        { phrase: 'keep in mind that', meaning: '【模拟】请记住', note: '讲课时用来强调重点', kind: 'phrase', cue: mid.i },
        { phrase: 'dot product', meaning: '点积', note: '常被听成 dog product', kind: 'listening', cue: first.i },
        { phrase: 'normal vector', meaning: '法向量', note: '', kind: 'term', cue: last.i },
      ],
    };
  }
  // 课堂笔记里的词 → 中文释义（模拟：n. 【释】词）
  if (sys.includes('bilingual dictionary for a Chinese-speaking student')) {
    const cues = parseLines(user, 'Words noted:\n');
    return { items: cues.map((c) => ({ i: c.i, t: `n. 【释】${c.t}` })) };
  }
  // 课程术语表生成（模拟：给出几个术语 + 听成什么；已有的不重复）
  if (sys.includes('You prepare a glossary for a university lecture course')) {
    const have = /Existing glossary \(do not repeat\): (.*)$/m.exec(user)?.[1] || '';
    const all = [
      { term: 'support vector machine', zh: '支持向量机', heard_as: ['super vector machine', 'support vector machines'] },
      { term: 'regularization', zh: '正则化', heard_as: ['regular ization'] },
      { term: 'hyperplane', zh: '超平面', heard_as: ['hyper plane', 'hyperplan'] },
      { term: 'Gini impurity', zh: '基尼不纯度', heard_as: ["Ginny's impurity", 'genie impurity'] },
      { term: 'overfitting', zh: '过拟合', heard_as: ['tree'] },
    ];
    return { terms: all.filter((t) => !have.toLowerCase().includes(t.term.toLowerCase())) };
  }
  if (sys.includes('translate live lecture subtitles')) {
    const tag = /to Simplified Chinese/.test(sys) ? 'zh' : /to French/.test(sys) ? 'fr' : 'en';
    const cues = parseLines(user, 'Translate these lines:\n');
    return { items: cues.map((c) => ({ i: c.i, t: `【${tag}】${c.t}` })) };
  }
  return { error: 'unknown task' };
}

function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [name, data] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
}

function claudeResponse(res, body) {
  const out = answer(body);
  const base = { id: 'msg_mock', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } };
  if (out.refusal) {
    return sse(res, [
      ['message_start', { type: 'message_start', message: base }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'refusal', stop_sequence: null, stop_details: { type: 'refusal', category: 'bio', explanation: 'mock refusal' } }, usage: { output_tokens: 0 } }],
      ['message_stop', { type: 'message_stop' }],
    ]);
  }
  const json = JSON.stringify(out);
  const mid = Math.floor(json.length / 2);
  sse(res, [
    ['message_start', { type: 'message_start', message: base }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: json.slice(0, mid) } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: json.slice(mid) } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);
}


// ---------- 语音转写模拟 ----------
// 真实的 Whisper 听不到“假麦克风”里的合成音，所以这里用一个约定：音频里每个“说话段”是一个固定频率的音，
// 频率 = 200 + 50·k Hz 的段返回 whisper.script[k]。词时间戳按段内均匀分布、不带标点（真实接口的最坏情况），segment 文本带标点。
const whisper = { script: [], log: [], fail: null };
function parseMultipart(buf, contentType) {
  const m = /boundary=(.+)$/.exec(contentType || '');
  if (!m) return {};
  const b = Buffer.from('--' + m[1]);
  const fields = {}; let pos = buf.indexOf(b);
  while (pos >= 0) {
    const next = buf.indexOf(b, pos + b.length);
    if (next < 0) break;
    const part = buf.subarray(pos + b.length + 2, next - 2);
    const he = part.indexOf('\r\n\r\n');
    const head = part.subarray(0, he).toString();
    const name = /name="([^"]+)"/.exec(head)?.[1];
    const file = /filename="([^"]*)"/.exec(head)?.[1];
    const data = part.subarray(he + 4);
    if (name) { if (file != null) fields[name] = { file, data }; else (fields[name] ||= []).push(data.toString()); }
    pos = next;
  }
  return fields;
}
function wavBursts(data) {
  if (data.length < 44 || data.toString('latin1', 0, 4) !== 'RIFF') return null;
  const rate = data.readUInt32LE(24), n = (data.length - 44) >> 1, fs = Math.round(rate * 0.02);
  const x = (i) => data.readInt16LE(44 + i * 2) / 32768;
  const frames = [];
  for (let o = 0; o + fs <= n; o += fs) { let s = 0, z = 0, prev = x(o); for (let i = o; i < o + fs; i++) { const v = x(i); s += v * v; if ((v >= 0) !== (prev >= 0)) z++; prev = v; } frames.push({ r: Math.sqrt(s / fs), z }); }
  const out = []; let cur = null, quiet = 0;
  frames.forEach((f, i) => {
    if (f.r > 0.02) { if (!cur) cur = { a: i, b: i, zc: 0, nz: 0 }; cur.b = i; cur.zc += f.z; cur.nz++; quiet = 0; }
    else if (cur && ++quiet > 20) { out.push(cur); cur = null; }                 // 0.4 秒静音收尾
  });
  if (cur) out.push(cur);
  return out.map((c) => ({ s: c.a * 0.02, e: (c.b + 1) * 0.02, hz: (c.zc / 2) / (c.nz * 0.02) }));
}
function whisperResponse(req, res, raw) {
  res.setHeader('content-type', 'application/json');
  const f = parseMultipart(raw, req.headers['content-type']);
  const entry = { auth: req.headers.authorization || null, model: f.model?.[0] ?? null, language: f.language?.[0] ?? null, prompt: f.prompt?.[0] ?? null, response_format: f.response_format?.[0] ?? null, gran: f['timestamp_granularities[]'] || [], file: f.file?.file ?? null, bytes: f.file?.data.length ?? 0, at: Date.now() };
  whisper.log.push(entry);
  if (!/^Bearer gsk_/.test(entry.auth || '')) { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'Invalid API Key' } })); }
  if (whisper.fail && whisper.fail.times > 0) {
    whisper.fail.times--; entry.failed = whisper.fail.status;
    if (whisper.fail.status === 429) res.setHeader('retry-after', '1');
    res.writeHead(whisper.fail.status); return res.end(JSON.stringify({ error: { message: 'mock failure ' + whisper.fail.status } }));
  }
  const bursts = wavBursts(f.file?.data || Buffer.alloc(0));
  if (!bursts) { res.writeHead(400); return res.end(JSON.stringify({ error: { message: 'mock: only wav supported' } })); }
  const words = [], segments = [];
  for (const b of bursts) {
    const k = Math.round((b.hz - 200) / 50);
    const text = whisper.script[k];
    entry.matched = [...(entry.matched || []), k];
    if (!text) continue;
    const toks = text.split(/\s+/);
    const step = (b.e - b.s) / toks.length;
    toks.forEach((w, i) => words.push({ word: w.replace(/[^\p{L}\p{N}'-]/gu, ''), start: +(b.s + i * step).toFixed(3), end: +(b.s + (i + 0.85) * step).toFixed(3) }));
    segments.push({ id: segments.length, start: +b.s.toFixed(3), end: +b.e.toFixed(3), text: ' ' + text, avg_logprob: -0.2, no_speech_prob: 0.01, compression_ratio: 1.2 });
  }
  res.end(JSON.stringify({ task: 'transcribe', language: 'english', duration: ((f.file?.data.length || 44) - 44) / 32000, text: segments.map((s) => s.text.trim()).join(' '), words, segments }));
}

export function startMock(port = PORT) {
  const srv = http.createServer(async (req, res) => {
    // CORS：允许浏览器直连（测试在线版"自带密钥"路径）
    // /nocors 开头的路径不加 CORS 头：模拟"不允许浏览器跨域"的服务商，用来测试中继
    const noCors = req.url.startsWith('/nocors');
    if (!noCors) {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', '*');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') { res.writeHead(noCors ? 403 : 204); return res.end(); }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let body = {};
    const raw = Buffer.concat(chunks);
    try { body = JSON.parse(raw.toString() || '{}'); } catch {}
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__last') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(last)); }
    // OpenAI 兼容模拟：/p/<mode>/models 与 /p/<mode>/chat/completions（可加 /nocors 前缀）
    // mode: ok 正常 | bad 返回 401（测试逐个候选验证）| length 被截断 | refuse 拒答 | fenced 带 ```json 围栏 | badschema 拒绝 json_schema 后降级
    const om = url.pathname.match(/^(?:\/nocors)?\/p\/(ok|bad|length|refuse|fenced|badschema)(\/.*)$/);
    if (om) {
      const [, mode, rest] = om;
      const tokenKeys = ['max_tokens', 'max_completion_tokens'].filter((k) => k in body);
      (last.openai ||= []).push({ mode, rest, auth: req.headers.authorization || null, format: body.response_format?.type ?? null, tokenKeys, sysHasSchema: /JSON Schema/.test(String(body.messages?.[0]?.content || '')), model: body.model ?? null });
      res.setHeader('content-type', 'application/json');
      if (mode === 'bad') { res.writeHead(401); return res.end(JSON.stringify({ error: { message: 'invalid key' } })); }
      if (rest === '/models') return res.end(JSON.stringify({ data: [{ id: 'mock-large' }, { id: 'mock-small' }, { id: 'text-embedding-x' }, { id: 'deepseek-chat' }] }));
      if (rest === '/chat/completions') {
        if (mode === 'badschema' && body.response_format?.type === 'json_schema') { res.writeHead(400); return res.end(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } })); }
        if (mode === 'refuse') return res.end(JSON.stringify({ choices: [{ message: { content: null, refusal: 'no' }, finish_reason: 'stop' }] }));
        if (mode === 'length') return res.end(JSON.stringify({ choices: [{ message: { content: '{"x":' }, finish_reason: 'length' }] }));
        const txt = JSON.stringify(answer(body));
        return res.end(JSON.stringify({ model: 'mock-large', choices: [{ message: { content: mode === 'fenced' ? '```json\n' + txt + '\n```' : txt }, finish_reason: 'stop' }] }));
      }
      res.writeHead(404); return res.end('{}');
    }
    // Groq / OpenAI 兼容的语音转写模拟：/…/audio/transcriptions（multipart）。控制接口：POST /__whisper
    if (url.pathname === '/__whisper') { if (body.reset) { whisper.log = []; whisper.fail = null; delete body.reset; } Object.assign(whisper, body); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, n: whisper.log.length })); }
    if (url.pathname === '/__whisper/log') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(whisper.log)); }
    if (url.pathname.endsWith('/audio/transcriptions')) return whisperResponse(req, res, raw);
    if (url.pathname.startsWith('/v1/messages')) {
      last.claude = { path: req.url, beta: req.headers['anthropic-beta'] || null, model: body.model, fallbacks: body.fallbacks ?? null, output_config: body.output_config, stream: body.stream, temperature: body.temperature ?? null };
      return claudeResponse(res, body);
    }
    if (url.pathname.endsWith('/language/translate/v2')) {
      last.google = { target: body.target, n: body.q?.length };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: { translations: body.q.map((q) => ({ translatedText: `[g:${body.target}] ${q}` })) } }));
    }
    res.writeHead(404); res.end('not found');
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startMock();
  console.log(`mock Claude/Google API on http://127.0.0.1:${PORT}`);
}
