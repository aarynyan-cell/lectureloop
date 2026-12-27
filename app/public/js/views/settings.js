import { SpeakerSettings } from '../components/speakers.js';
import { OllamaSettings } from '../components/ollama-settings.js';
import { requests } from '../lib/request-queue.js';
import { html, useRef, useState, useEffect } from '../h.js';
import { useStore, actions, toast } from '../store.js';
import { download, downloadBlob } from '../lib/util.js';
import { buildBackup, inspectBackup, getLastBackup, markBackup } from '../lib/backup.js';
import { storageStatus, requestPersist, fmtBytes } from '../lib/storage.js';
import { asrSupported, micSupported } from '../lib/asr.js';
import { LANGS } from '../components/ui.js';
import { byok } from '../lib/byok.js';
import { PROVIDERS, detectProvider, maskKey, pickModels } from '../lib/providers.js';
import { aiSource } from '../lib/api.js';
import { listForLang, pickVoice, TIER_LABEL, SAMPLE } from '../lib/voices.js';
import { getLiveLog } from '../lib/live.js';
import { transcribeAudio, WHISPER_MODELS, DEFAULT_WHISPER_MODEL, GROQ_BASE } from '../lib/whisper.js';
import { encodeWav } from '../lib/pcm.js';

const TIER_ICON = { great: '★★', good: '★', ok: '', poor: '⚠', bad: '✕' };

/** 朗读语音：自动排除搞怪语音；默认只在有"推荐"语音时才朗读；可手动选择并试听 */
function VoiceCard({ settings }) {
  const [voices, setVoices] = useState(() => ('speechSynthesis' in self ? speechSynthesis.getVoices() : []));
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    if (!('speechSynthesis' in self)) return;
    const f = () => setVoices(speechSynthesis.getVoices());
    f();
    speechSynthesis.addEventListener('voiceschanged', f);
    return () => { speechSynthesis.removeEventListener('voiceschanged', f); speechSynthesis.cancel(); };
  }, []);
  const mode = settings.ttsMode || 'auto';
  const preview = (lang, voiceRaw) => {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(SAMPLE[lang]);
    u.voice = voiceRaw; u.lang = voiceRaw.lang; u.rate = 0.95;
    speechSynthesis.speak(u);
  };
  const setVoice = (lang, uri) => actions.setSetting('ttsVoices', { ...settings.ttsVoices, [lang]: uri });
  const rows = [['en', 'English'], ['fr', 'Français'], ['zh', '中文']].map(([lang, label]) => {
    const list = listForLang(voices, lang);
    const shown = showAll ? list : list.filter((v) => v.tier !== 'bad');
    const pick = pickVoice(voices, lang, { mode, voice: settings.ttsVoices?.[lang] });
    const chosen = list.find((v) => v.raw === pick.voice);
    return { lang, label, list, shown, pick, chosen };
  });
  const REASON = { good: '自动选择推荐语音', chosen: '使用你选的语音', forced: '已强制使用最好的一个', 'not-natural': '没有自然语音，自动模式下不朗读（改用静音计时）', 'only-bad': '只有搞怪语音，不朗读', none: '没有该语言的语音', off: '已关闭' };

  return html`<div class="card"><h2>朗读语音 <span class="muted small">（没有录音时，用朗读代替课堂声音）</span></h2>
    ${!('speechSynthesis' in self) ? html`<p class="small muted">此浏览器不支持朗读。没有录音时会使用静音计时。</p>` : html`
    <div class="field"><label>模式</label>
      <select value=${mode} onChange=${(e) => actions.setSetting('ttsMode', e.target.value)}>
        <option value="auto">自动（只在有自然语音时朗读，推荐）</option>
        <option value="on">始终朗读（用当前最好的语音）</option>
        <option value="off">关闭朗读（静音计时）</option>
      </select></div>
    ${rows.map(({ lang, label, shown, pick, chosen }) => html`<div class="field" key=${lang}>
      <label>${label} <span class="tiny">· ${REASON[pick.reason] || ''}${chosen ? `：${chosen.name}` : ''}</span></label>
      ${shown.length ? html`<div class="row"><select class="grow" value=${settings.ttsVoices?.[lang] || ''} onChange=${(e) => setVoice(lang, e.target.value)}>
          <option value="">自动选择</option>
          ${shown.map((v) => html`<option value=${v.uri}>${TIER_ICON[v.tier] ? TIER_ICON[v.tier] + ' ' : ''}${v.name}（${v.lang}${v.local ? '' : '，在线'}）· ${TIER_LABEL[v.tier]}</option>`)}
        </select>
        <button class="btn sm" disabled=${!(chosen || shown[0])} onClick=${() => preview(lang, (chosen || shown[0]).raw)}>▶ 试听</button></div>`
        : html`<div class="small muted">浏览器没有提供${label}语音</div>`}
    </div>`)}
    <label class="row small"><input type="checkbox" checked=${showAll} onChange=${(e) => setShowAll(e.target.checked)} /> 同时显示“搞怪/不推荐”的语音（Whisper、Zarvox 等）</label>
    <details style="margin-top:10px"><summary class="small">想要更自然的声音？</summary>
      <div class="small" style="margin-top:6px;line-height:1.7">
        <b>Chrome 自带的 Google 语音</b>：名字以 “Google” 开头（如 Google US English、Google français），在线、免费，自动被标为“推荐”。没出现的话先联网并刷新页面。<br/>
        <b>macOS</b>：系统设置 → 辅助功能 → 朗读内容 → 系统声音 → 管理声音…，下载带 <b>Premium / Enhanced（高品质）</b> 的语音，例如英语 Ava (Premium)、Zoe (Premium)、Daniel (Enhanced)，法语 Amélie (Enhanced)，中文 Tingting / Lili (Enhanced)。下载完<b>完全退出并重新打开 Chrome</b>，这里就会出现，并自动被识别为“最佳”。<br/>
        <b>Windows</b>：Chrome 只能用系统里的传统语音和 Google 在线语音；“自然”语音只有 Edge 能用，可以改用 Edge 打开。<br/>
        <b>最自然的方案</b>仍然是为这节课绑定<b>真实录音</b>——朗读只是没有录音时的替代。
      </div></details>`}
  </div>`;
}

const CONF = { high: '把握较大', medium: '可能', low: '不确定' };

/** API 密钥：一个输入框，按格式自动识别服务商，并向服务商发一次请求验证；可保存多个，分别指定“笔记/词汇”和“实时翻译”用哪个 */
function ByokCard({ config }) {
  const [key, setKey] = useState('');
  const [forced, setForced] = useState('');      // 高级：手动指定服务商
  const [base, setBase] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);          // { ok, text }
  const [test, setTest] = useState({});          // { [id]: { busy, ok, text } }
  const [, bump] = useState(0);
  const refresh = () => { bump((n) => n + 1); actions.touchConfig(); };

  const cands = forced ? [{ id: forced, confidence: 'high' }] : detectProvider(key);
  const saved = byok.all();
  const use = byok.use();
  const need = forced && PROVIDERS[forced];

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const { probeKey } = await import('../lib/llm-client.js');
      const r = await probeKey(key.trim(), { candidates: forced ? [forced] : undefined, base: base.trim() || undefined });
      if (!r.ok) {
        setMsg({ ok: false, text: !r.tried.length ? '无法从格式识别这个密钥：请展开“高级”手动选择服务商。' : `验证失败。${r.tried.map((t) => `${PROVIDERS[t.id].name}：${t.message}`).join('；')}` });
        return;
      }
      const picked = { main: model.trim() || r.main || '', fast: model.trim() || r.fast || '' };
      if (!picked.main) { setMsg({ ok: false, text: `已连通 ${PROVIDERS[r.id].name}，但没能自动选出模型，请在“高级”里填写模型名后再保存。` }); return; }
      byok.save(r.id, { key: key.trim(), model: picked.main, fastModel: picked.fast, models: r.list.slice(0, 300), ...(base.trim() ? { base: base.trim() } : {}) });
      setKey(''); setBase(''); setModel(''); setForced('');
      setMsg({ ok: true, text: `✓ 已读取 ${PROVIDERS[r.id].name} 模型列表；请点“测试”验证生成：笔记/词汇用 ${picked.main}，实时翻译用 ${picked.fast}（可在下方修改）` });
      refresh();
    } catch (e) { setMsg({ ok: false, text: e.message }); } finally { setBusy(false); }
  }
  async function runTest(id) {
    setTest((t) => ({ ...t, [id]: { busy: true } }));
    try { const { testProvider } = await import('../lib/llm-client.js'); const t = await testProvider(id, { onStatus: s => setTest(x => ({ ...x, [id]: { busy: true, text: s.message } })) }); setTest((x) => ({ ...x, [id]: { ok: true, text: `短句测试成功：“${t}”（不代表长课文或持续翻译的额度足够）` } })); }
    catch (e) { setTest((x) => ({ ...x, [id]: { ok: false, text: e.message } })); }
  }
  const setField = (id, patch) => { byok.save(id, patch); refresh(); };

  return html`<div class="card"><h2>API 密钥 <span class="muted small">（笔记、词汇、实时翻译）</span></h2>
    ${config?.claude ? html`<p class="small">本地服务已经配置了 Claude（选择了下方模型时优先使用你的选择），这里<b>可以不填</b>。</p>` : html`<p class="small muted">粘贴任意常见服务商的密钥，会自动识别并验证：Claude、OpenAI、Google Gemini、DeepSeek、Kimi、智谱 GLM、通义千问、豆包、硅基流动、OpenRouter、Groq、xAI…… 没有密钥时使用离线版。</p>`}
    <div class="field"><label>粘贴密钥</label>
      <input type="password" autocomplete="off" spellcheck="false" placeholder="sk-ant-…  /  sk-…  /  AIza…" value=${key} onInput=${(e) => setKey(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && key.trim() && save()} /></div>
    ${key.trim() ? html`<div class="small" style="margin:-4px 0 8px">${cands.length ? html`${forced ? '已指定：' : cands.length === 1 && cands[0].confidence === 'high' ? '识别为：' : '可能是：'}${cands.map((c) => html`<span class="badge acc" key=${c.id} title=${CONF[c.confidence]} style="margin-right:4px">${PROVIDERS[c.id].name}${PROVIDERS[c.id].cors === 'unknown' || PROVIDERS[c.id].id === 'custom' ? ' · 实验性' : ''}</span>`)}${cands.length > 1 ? html`<span class="muted tiny">保存时会逐个向服务商验证</span>` : ''}` : html`<span class="muted">无法从格式识别，请展开“高级”手动选择服务商</span>`}</div>` : ''}
    <details style="margin-bottom:8px"><summary class="small">高级：手动指定服务商 / 自定义地址 / 手填模型</summary>
      <div class="row wrap" style="gap:10px;margin-top:6px">
        <div class="field grow"><label>服务商</label><select value=${forced} onChange=${(e) => setForced(e.target.value)}><option value="">自动识别</option>${Object.entries(PROVIDERS).filter(([id]) => id !== 'ollama').map(([id, p]) => html`<option value=${id}>${p.name}</option>`)}</select></div>
        <div class="field grow"><label>Base URL${need?.needsBase ? '（必填）' : '（可选）'}</label><input value=${base} placeholder=${need?.base || 'https://…/v1'} onInput=${(e) => setBase(e.target.value)} /></div>
        <div class="field grow"><label>模型${need?.needsModel ? '（必填）' : '（可选，留空自动选择）'}</label><input value=${model} onInput=${(e) => setModel(e.target.value)} /></div>
      </div>
      ${need?.note ? html`<div class="tiny muted">${need.note}</div>` : ''}</details>
    <div class="row wrap"><button class="btn primary" disabled=${busy || !key.trim()} onClick=${save}>${busy ? html`<span class="spin"></span> 验证中…` : '保存并验证'}</button></div>
    ${msg ? html`<div class="small" style=${`margin-top:8px;color:var(${msg.ok ? '--ok' : '--stuck'})`}>${msg.text}</div>` : ''}

    ${Object.keys(saved).some((id) => id !== 'ollama') ? html`<div class="nsec" style="margin-top:14px"><h3>已保存的密钥</h3>
      ${Object.entries(saved).filter(([id]) => id !== 'ollama').map(([id, e]) => {
        const p = PROVIDERS[id];
        const opts = pickModels(p, [...(e.models || []), e.model, e.fastModel].filter(Boolean)).list;
        const sel = (field, val) => opts.length ? html`<select value=${val?.replace(/^models\//, '') || ''} onChange=${(ev) => setField(id, { [field]: ev.target.value })}>${opts.map((m) => html`<option value=${m}>${m}</option>`)}</select>` : html`<input value=${val?.replace(/^models\//, '') || ''} onChange=${(ev) => setField(id, { [field]: ev.target.value })} />`;
        const t = test[id];
        return html`<div class="vcard" key=${id}>
          <div class="row wrap"><b>${p.name}</b><span class="badge ok">${maskKey(e.key)}</span>${p.cors === 'unknown' || id === 'custom' ? html`<span class="badge warn" title="尚未用真实密钥验证过这个服务商">实验性</span>` : ''}
            <button class="btn sm right" disabled=${t?.busy} onClick=${() => runTest(id)}>${t?.busy ? '测试中…' : '测试'}</button>
            <button class="btn sm danger ghost" onClick=${() => { byok.remove(id); refresh(); }}>删除</button></div>
          <div class="row wrap" style="gap:10px;margin-top:6px">
            <label class="row small"><input type="radio" name="use-main" checked=${use.main === id} onChange=${() => { byok.setUse('main', id); refresh(); }} /> 用于笔记 / 词汇</label>
            <label class="row small"><input type="radio" name="use-fast" checked=${use.fast === id} onChange=${() => { byok.setUse('fast', id); refresh(); }} /> 用于实时翻译</label></div>
          <div class="row wrap" style="gap:10px;margin-top:6px">
            <div class="field grow" style="margin:0"><label>笔记 / 词汇模型</label>${sel('model', e.model)}</div>
            <div class="field grow" style="margin:0"><label>实时翻译模型（建议选便宜、快的）</label>${sel('fastModel', e.fastModel)}</div></div>
          <div class="row wrap small" style="margin-top:8px">
            <label>请求速率 <select value=${e.profile || 'free'} onChange=${(ev) => setField(id, { profile: ev.target.value })}><option value="free">免费额度：保守排队</option><option value="standard">常规速率：已确认账户额度</option></select></label>
            <button class="btn sm" onClick=${() => { for (const model of [e.model, e.fastModel]) if (model) requests.reset(`${id}:${model.replace(/^models\//, '')}`); toast('已清除本机的额度暂停状态，下一次请求将重新检查服务商额度'); }}>重新检查额度</button>
          </div>
          ${t?.text ? html`<div class="small" role="status" style=${`margin-top:6px;color:var(${t.busy ? '--muted' : t.ok ? '--ok' : '--stuck'})`}>${t.busy ? '' : t.ok ? '✓ ' : '✕ '}${t.text}</div>` : ''}</div>`;
      })}</div>` : ''}
    <p class="tiny muted" style="margin-top:10px">密钥只保存在<b>当前浏览器</b>（localStorage），不会进入备份文件。请求直接发往对应服务商；个别服务商不允许浏览器直连时，会经由<b>你自己部署的同源中继</b>转发（只允许白名单主机，不记录密钥）。请勿在公共电脑上保存；建议在服务商控制台为密钥设置用量上限。模型列表可用不代表生成额度足够；请通过“测试”确认。</p>
  </div>`;
}

const Status = ({ ok, label, hint }) => html`<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line)">
  <span>${ok ? '✅' : '⚪️'}</span><div class="grow"><b>${label}</b><div class="tiny muted">${hint}</div></div></div>`;

/** 语音转写（Whisper，Groq）：上课时校对字幕、课后重新转写。音频会发送到 Groq 云端，所以默认关闭 */
function WhisperCard({ settings }) {
  const [, force] = useState(0);
  useEffect(() => { const id = setInterval(() => force((n) => n + 1), 1500); return () => clearInterval(id); }, []);   // 在“AI 与模型”的“API 密钥”卡片保存/删除密钥后，这里跟着更新
  const [test, setTest] = useState(null);
  const e = byok.get('groq');
  const model = settings.whisperModel || DEFAULT_WHISPER_MODEL;
  async function run() {
    setTest({ busy: true });
    const t0 = performance.now();
    try {
      await transcribeAudio({ key: e.key, base: byok.baseOverride('groq') || GROQ_BASE, model, blob: encodeWav(new Float32Array(16000)), language: 'en', timeoutMs: 20000 });
      setTest({ ok: true, msg: `连接正常（${Math.round(performance.now() - t0)} 毫秒）：密钥有效，浏览器可以直接访问 Groq 的转写接口` });
    } catch (err) { setTest({ ok: false, msg: err.message }); }
  }
  return html`<div class="card" id="whisper-card"><h2>语音转写 <span class="small muted">（Whisper · Groq，可选）</span></h2>
    <p class="small muted">浏览器自带的识别对法语口音、专业术语容易出错，也没有标点。开启后，上课时 Web Speech 仍先出字，Whisper 的结果回来（约几秒）再<b>原地改写</b>那几句，译文随之更新；课后还能对整节课的录音重新转写。</p>
    <${Status} ok=${!!e?.key} label=${e?.key ? `已保存 Groq 密钥（${maskKey(e.key)}）` : '还没有 Groq 密钥'} hint=${e?.key ? '与“API 密钥”卡片里的 Groq 是同一个，只保存在这个浏览器里' : '在“AI 与模型”的“API 密钥”卡片粘贴 gsk_ 开头的密钥并保存'} />
    <div class="field" style="margin-top:10px"><label class="row"><input type="checkbox" id="whisper-live" disabled=${!e?.key} checked=${!!settings.whisperLive && !!e?.key} onChange=${(ev) => actions.setSetting('whisperLive', ev.target.checked)} /> 上课时用 Whisper 校对字幕</label>
      <div class="tiny muted">⚠ 开启后，<b>课堂音频会分段（3～24 秒）发送到 Groq 云端</b>转写。请确认授课教师/学校允许。关闭时音频不会离开本机。</div></div>
    <div class="field"><label>转写模型</label><select id="whisper-model" value=${model} onChange=${(ev) => actions.setSetting('whisperModel', ev.target.value)}>${WHISPER_MODELS.map((m) => html`<option value=${m.id}>${m.label}</option>`)}</select></div>
    <div class="row wrap"><button class="btn" id="whisper-test" disabled=${!e?.key || test?.busy} onClick=${run}>${test?.busy ? '测试中…' : '测试连接'}</button>
      ${test && !test.busy ? html`<span id="whisper-test-result" class=${'small ' + (test.ok ? '' : 'muted')} style=${test.ok ? '' : 'color:var(--bad,#c0392b)'}>${test.ok ? '✅ ' : '⚠ '}${test.msg}</span>` : ''}</div>
    <p class="tiny muted" style="margin-top:8px">用量和计费以 Groq 控制台为准；转写由 Groq 处理，适用其服务条款和隐私政策。如连接失败，请检查密钥、网络与 Groq 控制台配额。</p>
  </div>`;
}
/** 数据保护：浏览器是否承诺保留本站数据 + 用量 + 完整备份（含录音）/ 导入 */
function DataCard({ settings, lessons, onFile, fileRef }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState('');
  const [last, setLast] = useState(getLastBackup());
  const refresh = () => storageStatus().then(setSt);
  useEffect(() => { refresh(); }, []);
  const withAudio = lessons.filter((l) => l.hasAudio).length;

  async function persist() {
    const ok = await requestPersist();
    await refresh();
    toast(ok ? '已设为持久存储：浏览器不会在磁盘紧张时自动清除本站数据' : '浏览器没有批准持久存储（Chrome 会根据使用情况自动决定）。请定期做完整备份。', { kind: ok ? undefined : 'warn', ms: ok ? 3500 : 7000 });
  }
  async function exportFull() {
    setBusy('打包中…');
    try {
      const b = await buildBackup({ onProgress: (d, n) => setBusy(`打包中… ${d}/${n}`) });
      downloadBlob(b.name, b.blob);
      markBackup({ lessons: b.lessons, audio: b.audio, bytes: b.bytes });
      setLast(getLastBackup());
      toast(`已导出完整备份：${b.lessons} 节课，${b.audio} 段录音，${fmtBytes(b.bytes)}`, { ms: 5000 });
    } catch (e) { toast('导出失败：' + e.message, { kind: 'warn', ms: 8000 }); }
    setBusy('');
  }
  async function exportText() {
    const d = await actions.exportData();
    download(`lectureloop-text-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(d), 'application/json');
  }
  const pct = st?.quota ? Math.min(100, (st.usage / st.quota) * 100) : 0;
  return html`<div class="card" id="data-card"><h2>数据与备份</h2>
    <p class="small muted">课程、转录、录音和卡点只保存在本机浏览器（IndexedDB）。<b>浏览器在磁盘紧张时可能清掉网站数据</b>，所以请设为持久存储，并定期做完整备份。</p>
    <div class="field">
      <label>存储保护</label>
      ${st?.supported === false ? html`<div class="small muted">此浏览器不支持存储管理接口。请定期做完整备份。</div>` : html`
        <div class="row wrap small"><span id="persist-state" class=${'badge ' + (st?.persisted ? 'ok' : 'warn')}>${st == null ? '检测中…' : st.persisted ? '✅ 已设为持久存储' : '⚠ 浏览器还没有承诺保留本站数据'}</span>
          ${st && !st.persisted ? html`<button class="btn sm" id="persist-btn" onClick=${persist}>申请持久存储</button>` : ''}</div>
        ${st?.quota ? html`<div class="small muted" style="margin-top:6px">本站已用 ${fmtBytes(st.usage)}，浏览器给本站的上限约 ${fmtBytes(st.quota)}</div><div class="bar" style="height:6px;margin-top:4px"><i style=${`width:${Math.max(1, pct)}%`}></i></div>` : ''}`}
    </div>
    <div class="field"><label>完整备份（含录音，一个 zip 文件）</label>
      <div class="row wrap"><button class="btn primary" id="backup-full" disabled=${!!busy} onClick=${exportFull}>${busy || '导出完整备份'}</button>
        <button class="btn" id="backup-text" disabled=${!!busy} title="只有课程、转录、卡点等文字内容，不含录音" onClick=${exportText}>只导出文字（JSON）</button>
        <button class="btn" id="backup-import" disabled=${!!busy} onClick=${() => fileRef.current.click()}>导入备份…</button>
        <input ref=${fileRef} class="hide" type="file" accept=".zip,.json,application/zip,application/json" onChange=${(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) onFile(f); }} /></div>
      <div class="tiny muted" id="backup-last" style="margin-top:6px">${last ? `上次完整备份：${new Date(last.at).toLocaleString()}（${last.lessons} 节课，${last.audio} 段录音，${fmtBytes(last.bytes)}）` : `还没有做过完整备份。当前有 ${withAudio} 节带录音的课。`}</div>
      <div class="tiny muted">备份里没有 API 密钥（密钥只在各自浏览器里）。导入会<b>替换</b>当前浏览器里的全部数据。</div>
    </div>
    <div class="row wrap" style="margin-top:10px"><button class="btn" onClick=${() => actions.loadSeed().then(() => toast('已加载示例课程'))}>加载示例课程</button>
      <button class="btn" title="字幕丢句或时间对不上时，导出这个文件发给开发者排查（只含识别文字与时间，不含录音）" onClick=${() => { const log = getLiveLog(); if (!log.length) return toast('还没有上课记录：先录一次课再导出', { kind: 'warn' }); download(`lectureloop-asr-log-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`, JSON.stringify({ exportedAt: new Date().toISOString(), userAgent: navigator.userAgent, events: log }, null, 1), 'application/json'); }}>导出识别日志</button>
      <button class="btn danger" onClick=${() => confirm('清空全部数据（课程、转录、录音、卡点）？此操作不可撤销。建议先做一次完整备份。') && actions.resetAll().then(() => toast('已清空')).catch(e => toast(e.message, { kind: 'warn' }))}>清空全部数据</button></div>
  </div>`;
}

export function Settings({ route }) {
  const [section, setSection] = useState(['general', 'ai', 'audio', 'data', 'about'].includes(route?.query?.section) ? route.query.section : 'general');
  useEffect(() => {
    if (['general', 'ai', 'audio', 'data', 'about'].includes(route?.query?.section)) setSection(route.query.section);
  }, [route?.query?.section]);
  const config = useStore((s) => s.config);
  const settings = useStore((s) => s.settings);
  const dbMode = useStore((s) => s.dbMode);
  const fileRef = useRef();
  const caps = {
    asr: asrSupported(), mic: micSupported(), tts: 'speechSynthesis' in self, zip: 'DecompressionStream' in self, tr: 'Translator' in self,
  };
  const toggleTarget = (l) => {
    const cur = settings.targets;
    actions.setSetting('targets', cur.includes(l) ? cur.filter((x) => x !== l) : [...cur, l].slice(-2));
  };

  const lessons = useStore((s) => s.lessons);
  async function importFile(file) {
    try {
      const info = await inspectBackup(file);
      const now = `${lessons.length} 节课`;
      const what = info.kind === 'zip' ? `${info.lessons} 节课、${info.audio} 段录音` : `${info.lessons} 节课（只有文字，不含录音；现有录音会保留）`;
      if (!confirm(`导入会替换当前浏览器里的全部数据（现有 ${now}）。\n\n备份内容：${what}${info.exportedAt ? '\n备份时间：' + new Date(info.exportedAt).toLocaleString() : ''}\n\n继续？建议先做一次完整备份。`)) return;
      toast('正在导入…', { ms: 3000 });
      const r = await actions.restoreBackup(file);
      toast(r.kind === 'zip' ? `已恢复：${r.lessons} 节课，${r.audio} 段录音${r.missing.length ? `（${r.missing.length} 段录音在备份里找不到）` : ''}` : `已导入文字备份：${r.lessons} 节课`, { ms: 5000 });
    } catch (e) { toast('导入失败：' + e.message, { kind: 'warn', ms: 8000 }); }
  }

  const src = aiSource();
  return html`<div class="page">
    <div class="page-head"><div><div class="eyebrow">YOUR WORKSPACE</div><h1>设置</h1><p class="muted small">让 LectureLoop 按你的习惯工作。</p></div></div>
    <div class="settings-layout">
      <nav class="settings-nav" aria-label="设置分类">${[['general','通用偏好','语言与课堂行为'],['ai','AI 与模型','云端 API · Ollama'],['audio','声音与转写','说话人 · 朗读 · Whisper'],['data','数据与备份','存储 · 导入导出'],['about','关于与状态','服务状态 · 隐私']].map(([key,title,desc]) => html`<button class=${section === key ? 'on' : ''} aria-current=${section === key ? 'page' : undefined} onClick=${() => setSection(key)}><b>${title}</b><small>${desc}</small></button>`)}</nav>
      <div class="settings-content">
      ${section === 'ai' && html`<section class="settings-pane">
      <div class="settings-intro"><h2>选择你的 AI</h2><p class="small muted">云端模型使用自己的密钥，本地模型连接 Ollama。每种服务都可以独立测试和选择。</p></div>
      <${OllamaSettings} config=${config} />
      <${ByokCard} config=${config} />
      </section>`}
      ${section === 'audio' && html`<section class="settings-pane"><${SpeakerSettings}/>
      <${VoiceCard} settings=${settings} />
      <${WhisperCard} settings=${settings} />
      </section>`}
      ${section === 'general' && html`<section class="settings-pane">
      <div class="card"><h2>偏好</h2>
        <div class="field"><label>默认讲课语言</label><select value=${settings.srcLang} onChange=${(e) => actions.setSetting('srcLang', e.target.value)}>${Object.entries(LANGS).map(([k, v]) => html`<option value=${k}>${v}</option>`)}</select></div>
        <div class="field"><label>默认显示的译文（最多 2 种）</label><div class="row">${Object.entries(LANGS).map(([k, v]) => html`<button type="button" class=${'chip ' + (settings.targets.includes(k) ? 'on' : '')} aria-pressed=${settings.targets.includes(k)} onClick=${() => toggleTarget(k)}>${v}</button>`)}</div></div>
        <div class="field"><label>讲者口音（让 AI 知道识别错误的规律；每门课也可以单独设置）</label><select id="pref-accent" value=${settings.accent || 'fr'} onChange=${(e) => actions.setSetting('accent', e.target.value)}><option value="fr">法语口音英语</option><option value="none">没有特别的口音</option></select></div>
        <div class="field"><label>课堂自动讲解：每隔几分钟总结并讲解刚讲过的内容（需要 AI 密钥才有讲解；没有时是离线粗略版）</label><select id="pref-recap" value=${String(settings.recapMin ?? 7)} onChange=${(e) => actions.setSetting('recapMin', +e.target.value)}><option value="0">关闭</option><option value="5">每 5 分钟</option><option value="7">每 7 分钟</option><option value="10">每 10 分钟</option></select></div>
        <label class="row small" title="术语表里“常被听成”的写法，课中直接改成正确术语（原文保留，课后可在“语言”页撤销）。只用于足够不易误伤的写法：至少两个词，或单个词 ≥ 7 个字母"><input type="checkbox" checked=${settings.liveFix !== false} onChange=${(e) => actions.setSetting('liveFix', e.target.checked)} /> 课中自动应用术语表纠错</label>
        <div class="field"><label>笔记 / 释义语言</label><select value=${settings.noteLang} onChange=${(e) => actions.setSetting('noteLang', e.target.value)}>${Object.entries(LANGS).map(([k, v]) => html`<option value=${k}>${v}</option>`)}</select></div>
        <label class="row small"><input type="checkbox" checked=${settings.fadeOriginal} onChange=${(e) => actions.setSetting('fadeOriginal', e.target.checked)} /> 上课时默认淡出原文（先听后看）</label>
        <label class="row small" style="margin-top:6px" title="录音期间申请屏幕常亮，避免电脑休眠导致录音中断（只在页面可见时有效）"><input type="checkbox" checked=${settings.keepAwake !== false} onChange=${(e) => actions.setSetting('keepAwake', e.target.checked)} /> 录音时保持屏幕常亮</label>
        <label class="row small" style="margin-top:6px"><input type="checkbox" checked=${settings.hideFillers} onChange=${(e) => actions.setSetting('hideFillers', e.target.checked)} /> 阅读时隐藏语气词（uh / um）</label>
      </div>
      </section>`}
      ${section === 'data' && html`<section class="settings-pane">
      <${DataCard} settings=${settings} lessons=${lessons} onFile=${importFile} fileRef=${fileRef} />
      </section>`}
      ${section === 'about' && html`<section class="settings-pane">
      <div class="card"><h2>服务状态</h2>
        <${Status} ok=${!!src} label=${'AI' + (src === 'server' ? ` · 本地服务 · ${config.model}` : src === 'browser' ? ` · ${PROVIDERS[byok.sel('main')?.id]?.name || ''} · ${byok.sel('main')?.model || ''}` : '')} hint=${src ? '已配置；实际可用性和额度请通过下方测试及服务商控制台确认' : config?.server ? '未配置：在 app/.env 填 ANTHROPIC_API_KEY 后重启，或在下方填入你自己的密钥（否则使用离线版）' : '未配置：在下方填入你自己的 API 密钥（否则使用离线版）'} />
        ${config?.server ? html`<${Status} ok=${config?.translate?.google} label="Google Translate" hint=${config?.translate?.google ? '实时翻译优先使用' : '未配置 GOOGLE_TRANSLATE_API_KEY（可选）'} />` : ''}
        <${Status} ok=${config?.translateAny || byok.has || caps.tr} label="实时翻译" hint=${config?.translateAny ? '本地服务翻译可用' + (config?.claude && !config?.translate?.google ? `（Claude：${config.fastModel}）` : '') : byok.has ? `浏览器直连 ${PROVIDERS[byok.sel('fast')?.id]?.name || ''}（${byok.sel('fast')?.model || ''}）` : caps.tr ? '将尝试浏览器内置翻译（实验性）' : '无翻译服务：上课时只显示原文'} />
        <${Status} ok=${caps.asr} label="浏览器语音识别（Web Speech）" hint=${caps.asr ? '可用。注意：识别可能由浏览器厂商的云端完成' : '不可用（Firefox 等）：请用 Chrome / Edge / Safari，或使用演示课堂/导入'} />
        <${Status} ok=${caps.mic} label="麦克风录音" hint=${caps.mic ? '可用（需 localhost 或 https）' : '不可用'} />
        <${Status} ok=${caps.tts && settings.ttsMode !== 'off'} label="朗读（无录音时的播放兜底）" hint=${caps.tts ? (settings.ttsMode === 'off' ? '已关闭，使用静音计时' : '见“声音与转写”：自动模式只在有自然语音时启用') : '不可用，将使用静音计时'} />
        <${Status} ok=${caps.zip} label="DOCX 解析支持" hint=${caps.zip ? '可用' : '不可用：请把 docx 另存为 txt 后导入'} />
        <${Status} ok=${dbMode === 'idb'} label=${'本地存储：' + (dbMode === 'idb' ? '本机持久化数据库' : '临时内存（刷新即丢失！）')} hint=${dbMode === 'idb' ? '数据仅保存在本机浏览器' : '浏览器禁用了本地持久化存储（隐私模式？）'} />
      </div>
      <div class="card"><h2>数据与隐私</h2>
        <p class="small">• 开始录音前请确认你已获得授课教师/学校对课堂录音的许可。</p>
        <p class="small">• 录音和转录默认只存在本机；调用 Claude / 翻译时只发送<b>文本</b>，不发送音频。</p>
        <p class="small">• 只有你<b>主动开启</b>看剧音频转写、“Whisper 校对”（或对录音点“用 Whisper 重新转写”）时，音频才会发送到 Groq 云端转写；默认关闭。</p>
        <p class="small">• 浏览器的语音识别（Web Speech）可能由浏览器厂商的云端处理语音；如需完全本地，请改用“导入转录”。</p>
      </div>
      </section>`}
      </div>
    </div>
  </div>`;
}
