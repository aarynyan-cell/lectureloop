// 课时页：用 Whisper（Groq）重新转写整节课的录音，可还原。
import { html, useState, useRef } from '../h.js';
import { actions, toast } from '../store.js';
import { Modal } from './ui.js';
import { byok } from '../lib/byok.js';
import { MAX_MINUTES } from '../lib/retranscribe.js';

export function WhisperDialog({ lesson, cues, onClose }) {
  const [st, setSt] = useState({ phase: 'idle' });          // idle | running | done | error
  const ac = useRef(null);
  const key = byok.get('groq')?.key;
  const real = lesson.timeline === 'real';
  const edited = cues.filter((c) => c.edited).length;
  const marked = cues.filter((c) => c.ws).length;
  const minutes = Math.round((lesson.duration || 0) / 60);

  async function run() {
    ac.current = new AbortController();
    setSt({ phase: 'running', p: { phase: 'upload', done: 0, total: 1 } });
    try {
      const r = await actions.whisperLesson(lesson.id, { signal: ac.current.signal, onProgress: (p) => setSt({ phase: 'running', p }) });
      setSt({ phase: 'done', r });
    } catch (e) { setSt(e.code === 'abort' ? { phase: 'idle' } : { phase: 'error', msg: e.message }); }
  }
  async function revert() {
    const n = await actions.revertWhisper(lesson.id);
    toast(n ? `已还原 ${n} 句为浏览器识别的文字` : '没有可还原的句子');
    onClose();
  }
  const running = st.phase === 'running';
  const p = st.p;
  const label = !p ? '' : p.phase === 'decode' ? '正在解码录音…' : `已转写 ${p.done}/${p.total}${p.total === 1 ? '（整个文件一次上传，等一会儿）' : ' 段'}`;

  return html`<${Modal} title="用 Whisper 重新转写" onClose=${() => !running && onClose()}
    foot=${html`${running ? html`<button class="btn" id="whisper-cancel" onClick=${() => ac.current?.abort()}>取消</button>` : html`<button class="btn" onClick=${onClose}>${st.phase === 'done' ? '关闭' : '取消'}</button>`}
      ${st.phase === 'idle' || st.phase === 'error' ? html`<button class="btn primary" id="whisper-run" disabled=${!key || !real || !lesson.hasAudio} onClick=${run}>把录音发送到 Groq 并重新转写</button>` : ''}`}>
    ${!lesson.hasAudio ? html`<p class="small">这节课没有录音。</p>`
    : !real ? html`<p class="small">这节课的时间轴是<b>估算或手动校准</b>的，句子和录音的位置对不上，不能自动改写。只有<b>实时录制</b>的课可以用 Whisper 重新转写。</p>`
    : html`
      <p class="small">用 Whisper 听一遍这节课的录音，把每句字幕的<b>文字</b>改成更准确的版本（法语口音、专业术语、标点）。<b>句子的数量、序号、时间都不变</b>，所以卡点、笔记、讲解不会错位。</p>
      <ul class="small" style="line-height:1.8">
        <li>你<b>手动编辑过的句子</b>（${edited} 句）保持不变；Whisper 没听出内容的句子也保持原样。</li>
        <li>每句原来的识别文字会保留，随时可以<b>一键还原</b>。</li>
        <li>语言页的纠错记录会按新文字重新整理（忽略过的保留）；译文只在文字实质变化的句子上清空，需要时重新翻译；已生成的笔记 / 词汇是按旧文字生成的，需要的话请重新生成。</li>
      </ul>
      <p class="small" id="whisper-privacy" style="background:var(--warn-bg,#fff4e0);padding:8px 10px;border-radius:8px">⚠ <b>这节课的录音（约 ${minutes} 分钟）会发送到 Groq 云端</b>转写，用量和费用以你的 Groq 账号为准。请确认授课教师 / 学校允许把课堂音频发送给第三方云服务。${minutes > MAX_MINUTES ? ` 录音超过 ${MAX_MINUTES} 分钟时，较大的文件无法在浏览器内处理。` : ''}</p>
      ${!key ? html`<p class="small" style="color:var(--bad,#c0392b)">还没有 Groq 密钥：先到“设置 → API 密钥”保存。</p>` : ''}
      ${running ? html`<div id="whisper-progress"><div class="bar" style="height:8px"><i style=${`width:${p?.total ? Math.max(3, (p.done / p.total) * 100) : 3}%`}></i></div><div class="small muted" style="margin-top:6px">${label}</div></div>` : ''}
      ${st.phase === 'error' ? html`<p class="small" id="whisper-error" style="color:var(--bad,#c0392b)">⚠ ${st.msg}</p>` : ''}
      ${st.phase === 'done' ? html`<div id="whisper-done"><p class="small">✅ 完成：改写了 <b>${st.r.refined}</b> 句（其中文字实质变化 ${st.r.changed} 句），共 ${st.r.total} 句${st.r.kept ? `；${st.r.kept} 句因你手动编辑过而保留` : ''}。（${st.r.mode === 'direct' ? '整个文件一次转写' : `分 ${st.r.requests} 段转写`}，识别出 ${st.r.words} 个词${st.r.dropped ? `，丢弃 ${st.r.dropped} 个疑似幻觉的词` : ''}）</p></div>` : ''}
      ${marked && st.phase !== 'done' ? html`<div class="row wrap" style="margin-top:8px"><span class="small muted">${marked} 句已经是 Whisper 的文字。</span><button class="btn sm danger" id="whisper-revert" disabled=${running} onClick=${() => confirm(`把 ${marked} 句还原为浏览器识别的文字？（手动编辑过的句子不动）`) && revert()}>还原为浏览器识别的文字</button></div>` : ''}`}
  <//>`;
}
