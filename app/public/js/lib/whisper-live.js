// 上课时的 Whisper 校对通道：旁路接收麦克风声音 → 按静音切成小段 → 发给转写接口 → 结果回来后"原地改写"字幕。
//
// 不改变字幕的数量、序号和起止时间（讲解、笔记、卡点、标记都按序号/时间引用字幕）；只替换文字。
// Web Speech 照常先出字，所以没有网络、没有密钥或接口出错时，课堂体验和以前完全一样。
//
// 流程：
//   声音块 → Chunker（3～24 秒一段）→ 任务队列（并发 2，限流/断网会退避重试）→ 结果按顺序提交到"词库"
//   → 每当有几句字幕已经被音频覆盖（并且后面还有下一句，能确定分界）→ alignWords 把词分给这几句 → refine(i, 文字)
import { Chunker, downsample, encodeWav } from './pcm.js';
import { transcribeAudio, buildPrompt, filterHallucinations, alignWords, joinWords } from './whisper.js';

const sleep = (ms, signal) => new Promise((r) => {
  if (signal?.aborted) return r();
  const done = () => { clearTimeout(t); r(); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', done); r(); }, ms);
  signal?.addEventListener('abort', done, { once: true });
});

export class WhisperLive {
  /**
   * @param {{stream?:MediaStream, key:string, base?:string, model?:string, language?:string, terms?:string[], elapsed:()=>number,
   *   getLines:()=>{start:number,end:number,text:string}[], refine:(i:number, text:string)=>void, onStatus?:(s:object)=>void,
   *   concurrency?:number, fetchImpl?:Function, AudioCtx?:any}} o
   */
  constructor(o) {
    Object.assign(this, { base: undefined, model: undefined, language: 'en', terms: [], concurrency: 2, ...o });
    this.chunker = new Chunker({ onSegment: (seg) => this.enqueue(seg) });
    this.paused = false; this.blocks = 0;
    this.seq = 0; this.nextCommit = 0;
    this.jobs = []; this.active = 0; this.results = new Map();
    this.store = [];          // 已提交、还没分给字幕句的词
    this.coveredUntil = 0;    // 已提交的音频覆盖到的会话时间
    this.nextLine = 0;        // 下一句还没校对过的字幕
    this.prevText = '';
    this.ac = new AbortController();
    this.stats = { sent: 0, done: 0, failed: 0, refined: 0, dropped: 0 };
    this.err = ''; this.dead = false; this.streak = 0;
    this.backoff = 1;         // 重试等待时间的倍数（测试里调小）
  }

  status() {
    return { ...this.stats, pending: this.jobs.length + this.active, err: this.err, dead: this.dead };
  }
  _emit() { this.onStatus?.(this.status()); }

  /** 接上麦克风（浏览器环境） */
  async start() {
    const AC = this.AudioCtx || self.AudioContext || self.webkitAudioContext;
    if (!AC || !this.stream) throw new Error('此浏览器不能旁路处理麦克风声音');
    this.ctx = new AC();
    if (this.ctx.state === 'suspended') await this.ctx.resume().catch(() => {});
    this.src = this.ctx.createMediaStreamSource(this.stream);
    // ScriptProcessor 虽然标为"已弃用"，但所有浏览器都支持，而且不需要额外加载脚本（本站的 CSP 不允许）。回调只做拷贝和降采样，很轻。
    this.proc = this.ctx.createScriptProcessor(4096, 1, 1);
    this.proc.onaudioprocess = (e) => this.feedPcm(e.inputBuffer.getChannelData(0), this.ctx.sampleRate);
    this.mute = this.ctx.createGain(); this.mute.gain.value = 0;     // 处理节点要连到输出才会运行；静音，避免回声
    this.src.connect(this.proc); this.proc.connect(this.mute); this.mute.connect(this.ctx.destination);
    this.chunker.reset(this.elapsed());
    this._emit();
  }

  /** 喂入一块声音（任意采样率）；暂停期间丢弃 */
  feedPcm(f32, rate) {
    if (this.paused || this.dead) return;
    this.chunker.feed(downsample(rate === 16000 ? Float32Array.from(f32) : f32, rate));
    if (++this.blocks % 4 === 0) this.tryRefine();       // 约每秒看一次：静音时间也在推进“已覆盖”的范围
  }
  /** 有新字幕句到达时调用（字幕通常比声音晚一两秒才定稿） */
  poke() { if (!this.dead) this.tryRefine(); }

  pause() { if (this.paused) return; this.chunker.flush(); this.paused = true; }
  resume() { if (!this.paused) return; this.chunker.reset(this.elapsed()); this.paused = false; }

  // ---------- 任务队列 ----------
  enqueue(seg) {
    if (this.dead) return;
    this.jobs.push({ seq: this.seq++, seg, tries: 0 });
    this.stats.sent++;
    this._emit();
    this._pump();
  }
  _pump() {
    while (this.active < this.concurrency && this.jobs.length && !this.dead) { const j = this.jobs.shift(); this.active++; this._run(j).finally(() => { this.active--; this._pump(); }); }
  }
  async _run(job) {
    for (;;) {
      try {
        const res = await transcribeAudio({
          key: this.key, base: this.base, model: this.model, language: this.language, blob: encodeWav(job.seg.samples), offset: job.seg.t0,
          prompt: buildPrompt({ terms: this.terms, prev: this.prevText, lang: this.language }), signal: this.ac.signal, fetchImpl: this.fetchImpl,
        });
        const { words, dropped } = filterHallucinations(res, { voicedSec: job.seg.voiced });
        this.stats.done++; this.stats.dropped += dropped; this.streak = 0;
        if (this.err) this.err = '';
        return this._commit(job, words);
      } catch (e) {
        if (e.code === 'abort' || this.dead) return this._commit(job, []);
        job.tries++;
        if (e.fatal) { this._die(e); return this._commit(job, []); }
        const max = e.code === 'rate' ? 4 : 2;
        if (job.tries > max) { this.stats.failed++; this.streak++; this.err = e.message; if (this.streak >= 5) this._die(e); this._emit(); return this._commit(job, []); }
        this.err = e.code === 'rate' ? '请求太快，Groq 限流中，稍后自动重试' : e.message;
        this._emit();
        await sleep(this.backoff * (e.code === 'rate' ? Math.min(60, Math.max(e.retryAfter || 0, 2 ** job.tries)) * 1000 : [0, 1500, 4000][job.tries] || 4000), this.ac.signal);
      }
    }
  }
  /** 严重错误（密钥无效、连续失败）：停掉这条通道，课堂继续用 Web Speech 的结果 */
  _die(e) {
    this.dead = true; this.err = e.message;
    this.jobs.splice(0).forEach((j) => this._commit(j, []));
    this.ac.abort();
    this._emit();
  }

  // 结果按段的先后顺序提交（并发时后发的段可能先回来）
  _commit(job, words) {
    this.results.set(job.seq, { seg: job.seg, words });
    while (this.results.has(this.nextCommit)) {
      const r = this.results.get(this.nextCommit); this.results.delete(this.nextCommit++);
      if (r.words.length) { this.store.push(...r.words); this.prevText = joinWords(this.store.slice(-40)); }
      this.coveredUntil = Math.max(this.coveredUntil, r.seg.t1);
    }
    this._emit();
    this.tryRefine();
  }

  // ---------- 改写字幕 ----------
  /** 音频已经处理到哪个会话时间：已提交的段，加上之后只有静音的部分（前提是没有还在路上的段） */
  covered() {
    const idle = !this.jobs.length && !this.active && !this.results.size;
    return idle ? Math.max(this.coveredUntil, this.chunker.idleUntil()) : this.coveredUntil;
  }

  /**
   * 能确定的字幕句交给对齐：这句已经被音频覆盖（结束后 1 秒），并且后面还有下一句（能确定分界）；
   * 最新的一句没有下一句时，要等它结束后 4 秒还没有新内容才处理；final（下课）时全部处理。
   */
  tryRefine({ final = false } = {}) {
    const lines = this.getLines();
    const cov = this.covered();
    const ok = (i) => final || (i + 1 < lines.length ? lines[i].end + 1.0 <= cov : lines[i].end + 4.0 <= cov);
    let m = this.nextLine - 1;
    while (m + 1 < lines.length && ok(m + 1)) m++;
    if (m < this.nextLine) return;
    const batch = lines.slice(this.nextLine, m + 1);
    const res = alignWords(this.store, batch, { nextStart: lines[m + 1]?.start ?? null });
    res.forEach((r, k) => {
      if (!r.ws.length) return;
      const text = joinWords(r.ws);
      if (text) { this.refine(this.nextLine + k, text); this.stats.refined++; }
    });
    this.store = this.store.slice(res.at(-1).next);
    this.nextLine = m + 1;
    this._emit();
  }

  /** 下课：把缓冲里剩下的声音也送出去，等结果回来（最多 timeoutMs），然后处理最后几句，关掉音频 */
  async finish(timeoutMs = 20000) {
    if (!this.paused) this.chunker.flush();
    const end = Date.now() + timeoutMs;
    while ((this.jobs.length || this.active) && Date.now() < end && !this.dead) await sleep(80);
    if (this.jobs.length || this.active) this.ac.abort();       // 超时：放弃没回来的
    this.tryRefine({ final: true });
    this._close();
    return this.status();
  }
  /** 放弃（不处理结果） */
  abort() { this.dead = true; this.ac.abort(); this._close(); }
  _close() {
    try { this.proc && (this.proc.onaudioprocess = null); this.src?.disconnect(); this.proc?.disconnect(); this.mute?.disconnect(); } catch { /* ignore */ }
    try { this.ctx?.close(); } catch { /* ignore */ }
    this.ctx = null;
  }
}
