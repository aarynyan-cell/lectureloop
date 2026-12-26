import { html, useState } from '../h.js';
import { byok } from '../lib/byok.js';
import { listOllama, askOllama, OLLAMA_BASE } from '../lib/ollama.js';
import { translateTask, alignTranslation } from '../lib/ai-tasks.js';
import { actions } from '../store.js';

export function OllamaSettings({ config }) {
  const saved = byok.get('ollama');
  const [base, setBase] = useState(saved?.base || OLLAMA_BASE);
  const [models, setModels] = useState(saved?.models || []);
  const [model, setModel] = useState(saved?.model || '');
  const [fastModel, setFastModel] = useState(saved?.fastModel || '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [, bump] = useState(0);
  const refresh = () => { bump((n) => n + 1); actions.touchConfig(); };
  async function detect() {
    setBusy(true); setMessage('正在连接本机 Ollama…');
    try {
      const names = await listOllama(base.trim());
      setModels(names);
      setFastModel(names.includes(fastModel) ? fastModel : names.find((n) => n === 'qwen3:4b') || names[0] || '');
      setModel(names.includes(model) ? model : names.find((n) => n === 'qwen3:8b') || names[0] || '');
      setMessage(names.length ? `已找到 ${names.length} 个本地模型。请选择后测试并启用。` : 'Ollama 已启动，但没有本地模型。请先运行 ollama pull qwen3:8b');
    } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }
  async function enable() {
    setBusy(true); setMessage('正在测试本地翻译；首次加载模型可能需要一会儿…');
    try {
      const items = [{ i: 0, t: 'Today we will learn how plants use sunlight.' }];
      const { data } = await askOllama({ model: fastModel || model, base }, translateTask({ source: 'en', target: 'zh', items }));
      const out = alignTranslation(items, data);
      if (!out?.[0]?.t) throw new Error('模型未返回有效译文，请换一个模型');
      byok.save('ollama', { model, fastModel: fastModel || model, models, base, profile: 'standard' });
      byok.setUse('main', 'ollama'); byok.setUse('fast', 'ollama'); refresh();
      setMessage(`✓ 已启用本地笔记 ${model} / 翻译 ${fastModel || model}。测试译文：${out[0].t}`);
    } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }
  const use = byok.use();
  return html`<div class="card" id="ollama-card"><h2>Ollama 本地模型 <span class="small muted">（无需 API 密钥）</span></h2>
    <p class="small">模型在你的电脑上运行。1–3 小时课堂自动分段，暂停后可以继续；本地笔记包含概览、主题分段和要点；速度取决于电脑，长课文整理可能需要较长时间。本地模型失败时会暂停，不会自动上传到云服务。</p>
    <div class="field"><label for="ollama-base">Ollama 地址</label><input id="ollama-base" value=${base} onInput=${(e) => setBase(e.target.value)} placeholder=${OLLAMA_BASE} /></div>
    <div class="row wrap"><button class="btn" disabled=${busy} onClick=${detect}>检测本地模型</button>
      ${models.length ? html`<label class="small">笔记模型 <select aria-label="Ollama 模型" value=${model} onChange=${(e) => setModel(e.target.value)}>${models.map((m) => html`<option value=${m}>${m}</option>`)}</select></label><label class="small">翻译模型 <select aria-label="Ollama 翻译模型" value=${fastModel} onChange=${(e) => setFastModel(e.target.value)}>${models.map((m) => html`<option value=${m}>${m}</option>`)}</select></label>` : ''}
      <button class="btn primary" disabled=${busy || !model} onClick=${enable}>${busy ? '处理中…' : '测试并启用本地模型'}</button></div>
    ${saved ? html`<div class="row wrap small" style="margin-top:10px">
      <label><input type="radio" name="use-main" checked=${use.main === 'ollama'} onChange=${() => { byok.setUse('main', 'ollama'); refresh(); }} /> 用于笔记 / 词汇（${saved.model}）</label>
      <label><input type="radio" name="use-fast" checked=${use.fast === 'ollama'} onChange=${() => { byok.setUse('fast', 'ollama'); refresh(); }} /> 用于实时翻译（${saved.fastModel}）</label>
      <button class="btn sm" onClick=${() => { byok.remove('ollama'); refresh(); }}>移除本地配置</button></div>` : ''}
    ${message ? html`<p class="small" role="status">${message}</p>` : ''}
    <details style="margin-top:12px"><summary>安装与连接说明</summary><div class="small" style="line-height:1.8">
      1. 从 <a href="https://ollama.com/download" target="_blank" rel="noopener">Ollama 官网</a>安装并启动。<br/>
      2. 终端运行 <code>ollama pull qwen3:8b</code>（约 5.2GB；内存较少可试 <code>qwen3:4b</code>）。<br/>
      3. 回到这里点击“检测本地模型”，再测试并启用。<br/>
      ${config?.server ? '本地版通过同源服务连接 127.0.0.1:11434，不需要额外的跨域配置。' : html`在线版连接受浏览器限制。先退出已有 Ollama 服务，再用 <code>OLLAMA_HOST=127.0.0.1:11434 OLLAMA_NO_CLOUD=1 OLLAMA_ORIGINS=${location.origin} ollama serve</code> 启动，并在浏览器提示时允许本站访问本地网络。更省事的方式是运行仓库的本地版。`}
      <br/>只连接本机，不开放公网端口。此功能处理文字；浏览器语音识别、Groq Whisper 的联网与额度规则仍独立适用。
    </div></details>
  </div>`;
}
