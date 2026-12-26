// 音频处理（纯函数 + 一个切段器，Node / 浏览器通用）：重采样到 16 kHz、编码 WAV、按静音把连续录音切成适合 Whisper 的小段。
//
// Whisper 类接口对 16 kHz 单声道最友好；WAV（16 位）不需要在浏览器里再编码一次 opus，体积也可控：
// 1 秒 = 32 KB，24 秒一段 ≈ 770 KB。
export const SR = 16000;

/** Preserve fractional sample positions across callbacks (important for multi-hour tab capture). */
export class StreamingDownsampler {
  constructor(srcRate, dstRate = SR) {
    if (srcRate < dstRate) throw new Error('只支持降采样');
    this.ratio = srcRate / dstRate; this.tail = new Float32Array(0); this.phase = 0;
  }
  feed(input) {
    const data = new Float32Array(this.tail.length + input.length);
    data.set(this.tail); data.set(input, this.tail.length);
    const n = Math.max(0, Math.floor((data.length - this.phase) / this.ratio)), out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(this.phase + i * this.ratio), b = Math.floor(this.phase + (i + 1) * this.ratio);
      let sum = 0; for (let j = a; j < b; j++) sum += data[j];
      out[i] = sum / Math.max(1, b - a);
    }
    const end = this.phase + n * this.ratio, consumed = Math.floor(end);
    this.phase = end - consumed; this.tail = data.slice(consumed);
    return out;
  }
}

/** 把 Float32 采样从 srcRate 降到 16 kHz（逐段取平均，相当于简单低通；对语音识别足够）。已经是 16 kHz 就原样返回 */
export function downsample(input, srcRate, dstRate = SR) {
  if (srcRate === dstRate) return input;
  if (srcRate < dstRate) throw new Error('只支持降采样');
  const ratio = srcRate / dstRate;
  const n = Math.floor(input.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio), b = Math.min(input.length, Math.max(a + 1, Math.floor((i + 1) * ratio)));
    let s = 0;
    for (let k = a; k < b; k++) s += input[k];
    out[i] = s / (b - a);
  }
  return out;
}

/** Float32 [-1,1] → 16 位 PCM 的 WAV（单声道）。返回 Blob */
export function encodeWav(samples, sampleRate = SR) {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

/** 解码 16 位单声道 WAV（测试用；也可以用来检查编码结果） */
export async function decodeWav(blob) {
  const v = new DataView(await blob.arrayBuffer());
  const rate = v.getUint32(24, true), n = v.getUint32(40, true) / 2;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const s = v.getInt16(44 + i * 2, true); out[i] = s < 0 ? s / 0x8000 : s / 0x7fff; }
  return { samples: out, sampleRate: rate };
}

const FRAME = 0.02; // 20 毫秒一帧

/**
 * 切段器：连续喂入 16 kHz 采样，按静音切成 3～24 秒的小段。
 *  - 采样计数就是时间（和录音文件的时间轴一致）；暂停后用 reset(t) 重新对齐。
 *  - 静音判定：帧能量低于 max(绝对下限, 噪声底×倍数)；噪声底随环境自适应（取最近安静帧的慢速平均）。
 *  - 一段至少 minSec；遇到连续 ≥ silSec 的静音就在静音中间切开；一段到了 maxSec 还没有静音，就在最近 6 秒里最安静的位置硬切。
 *  - 整段几乎都是静音（没有人在讲）就直接丢弃，不上传。
 * 回调 onSegment({ t0, t1, samples }) 里的时间是会话时间（秒）。
 */
export class Chunker {
  constructor({ minSec = 3, maxSec = 24, silSec = 0.5, floor = 0.006, onSegment } = {}) {
    Object.assign(this, { minSec, maxSec, silSec, floor, onSegment });
    this.reset(0);
  }
  reset(t = 0) {
    this.flush();
    this.base = t;          // 当前缓冲第 0 个采样对应的会话时间
    this.buf = [];          // Float32Array 块
    this.len = 0;           // 缓冲里的采样数
    this.rms = [];          // 每帧能量（与缓冲对齐）
    this.noise = 0.004;     // 噪声底估计
    this.win = [];          // 最近的帧能量（估计噪声底用）
    this.tick = 0;
    this.partial = [];      // 凑不满一帧的尾巴
    this.partialLen = 0;
    this.voiced = 0;        // 缓冲里有声帧数
  }
  get frames() { return this.rms.length; }
  get sec() { return this.len / SR; }
  /** 到这个会话时间为止的声音都已经处理完了：缓冲里没有人声时，缓冲末尾以前的静音也算；否则只算到缓冲开头 */
  idleUntil() { return this.voiced === 0 ? this.base + this.sec : this.base; }

  feed(samples) {
    // 一次喂入很多（例如解码好的整段录音）：拆成 ≤0.25 秒的小块，保证每个静音都有机会被检查到
    const BLK = 4096;
    if (samples.length > BLK) { for (let i = 0; i < samples.length; i += BLK) this.feed(samples.subarray(i, Math.min(samples.length, i + BLK))); return; }
    // 先按帧计算能量（跨块的尾巴先攒起来）
    const fs = Math.round(FRAME * SR);
    let off = 0;
    let carry = this.partial.length ? Float32Array.from(this.partial) : null;
    if (carry) {
      const need = fs - carry.length;
      if (samples.length < need) { this.partial = [...carry, ...samples]; this.buf.push(samples); this.len += samples.length; return; }
      let s = 0; for (const x of carry) s += x * x; for (let i = 0; i < need; i++) s += samples[i] * samples[i];
      this._frame(Math.sqrt(s / fs)); off = need; this.partial = [];
    }
    this.buf.push(samples); this.len += samples.length;
    for (; off + fs <= samples.length; off += fs) {
      let s = 0; for (let i = off; i < off + fs; i++) s += samples[i] * samples[i];
      this._frame(Math.sqrt(s / fs));
    }
    if (off < samples.length) this.partial = Array.from(samples.subarray(off));
    this._maybeCut();
  }

  thr() { return Math.max(this.floor, this.noise * 2.6); }
  _frame(r) {
    this.rms.push(r);
    if (r >= this.thr()) this.voiced++;
    // 噪声底：最近 4 秒帧能量的低分位数。往下调整很快（环境变安静）；往上只在能量起伏很小（像稳定的背景噪声，而不是讲话）时才调整，
    // 这样一直在讲话时噪声底不会被拉高，而嘈杂的教室几秒内就能适应。
    const w = this.win;
    w.push(r); if (w.length > 200) w.shift();
    if (w.length >= 60 && ++this.tick % 10 === 0) {
      const s = [...w].sort((a, b) => a - b);
      const p15 = s[Math.floor(s.length * 0.15)], p85 = s[Math.floor(s.length * 0.85)];
      if (p15 < this.noise) this.noise = 0.5 * this.noise + 0.5 * p15;
      else if (p85 < 2.2 * Math.max(p15, 1e-5)) this.noise = 0.5 * this.noise + 0.5 * Math.min(0.05, p15);
    }
  }

  /** 末尾连续静音的帧数 */
  _tailSil() { let n = 0; const t = this.thr(); for (let i = this.rms.length - 1; i >= 0 && this.rms[i] < t; i--) n++; return n; }

  _maybeCut() {
    const silFrames = Math.round(this.silSec / FRAME);
    if (this.sec >= this.minSec && this._tailSil() >= silFrames) { this._emit(this.rms.length - Math.round(silFrames / 2)); return; }
    if (this.sec >= this.maxSec) {
      // 在最近 6 秒里找最安静的一帧（用 5 帧滑动平均，避开单帧毛刺）
      const from = Math.max(Math.round(this.minSec / FRAME), this.rms.length - Math.round(6 / FRAME));
      let best = this.rms.length, bv = Infinity;
      for (let i = Math.max(2, from); i < this.rms.length - 2; i++) {
        const a = (this.rms[i - 2] + this.rms[i - 1] + this.rms[i] + this.rms[i + 1] + this.rms[i + 2]) / 5;
        if (a < bv) { bv = a; best = i; }
      }
      this._emit(best);
    }
  }

  /** 把缓冲的前 cutFrame 帧作为一段发出；剩余留在缓冲里 */
  _emit(cutFrame) {
    const fs = Math.round(FRAME * SR);
    const cut = Math.min(this.len, cutFrame * fs);
    const all = new Float32Array(this.len);
    let o = 0; for (const b of this.buf) { all.set(b, o); o += b.length; }
    const head = all.subarray(0, cut), tail = all.subarray(cut);
    const t = this.thr();
    const voicedHead = this.rms.slice(0, cutFrame).filter((r) => r >= t).length;
    const seg = { t0: this.base, t1: this.base + cut / SR, samples: head.slice(), voiced: voicedHead * FRAME };
    this.base += cut / SR;
    this.buf = tail.length ? [tail.slice()] : [];
    this.len = tail.length;
    this.rms = this.rms.slice(cutFrame);
    this.voiced = this.rms.filter((r) => r >= t).length;
    // 有人在讲（至少 0.6 秒有声音）才发出，纯静音/噪声不上传
    if (seg.voiced >= 0.6) this.onSegment?.(seg);
    // 切完之后剩余部分可能立刻又满足条件（例如一次喂入很多）
    if (this.len > 0 && (this.sec >= this.maxSec || (this.sec >= this.minSec && this._tailSil() >= Math.round(this.silSec / FRAME)))) this._maybeCut();
  }

  /** 结束 / 暂停时：把缓冲里剩下的也发出去（至少 1 秒且有声音） */
  flush() {
    if (!this.buf || !this.len) return;
    if (this.sec >= 1) this._emit(this.rms.length);
    this.buf = []; this.len = 0; this.rms = []; this.partial = []; this.voiced = 0;
  }
}
