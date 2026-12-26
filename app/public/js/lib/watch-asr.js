// Bounded speech queue. Audio lives in memory only; errors pause capture instead of growing for hours.
import { transcribeAudio, filterHallucinations, joinWords } from './whisper.js';
import { delay } from './request-queue.js';
export class WatchASR {
  constructor({ config, covered = () => false, onCues, onStatus = () => {}, onPause = () => {}, transcribe = transcribeAudio, wait = delay }) {
    Object.assign(this, { config, covered, onCues, onStatus, onPause, transcribe, wait });
    this.jobs = []; this.running = false; this.paused = false; this.ctl = new AbortController(); this.done = 0;
  }
  add(job) {
    if (this.ctl.signal.aborted || this.paused) return;
    if (!job || !Number.isFinite(job.start) || job.start < 0 || !Number.isFinite(job.rate) || job.rate < .25 || job.rate > 3 || !Number.isFinite(job.seconds) || job.seconds <= 0 || job.seconds > 22 || typeof job.data !== 'string' || job.data.length > 1000000) return;
    if (this.covered(job)) return;
    if (this.jobs.length >= 12) { this.paused = true; this.onPause('转写积压已达上限，已停止采集。请等待队列处理后从遗漏处继续播放。'); return; }
    this.jobs.push(job); this.status(); this.pump();
  }
  status(error = '') { this.onStatus({ pending: this.jobs.length, running: this.running, done: this.done, paused: this.paused, error }); }
  async pump() {
    if (this.running || this.paused || this.ctl.signal.aborted) return;
    this.running = true;
    while (this.jobs.length && !this.paused && !this.ctl.signal.aborted) {
      const job = this.jobs[0];
      if (this.covered(job)) { this.jobs.shift(); continue; }
      let ok = false;
      for (let attempt = 0; attempt < 3 && !this.ctl.signal.aborted; attempt++) {
        try {
          const bytes = Uint8Array.from(atob(job.data), (c) => c.charCodeAt(0));
          const result = await this.transcribe({ ...this.config(), blob: new Blob([bytes], { type: 'audio/wav' }), signal: this.ctl.signal, prompt: 'Natural spoken dialogue. Preserve contractions, slang and the original language.' });
          if (this.ctl.signal.aborted) break;
          const { words } = filterHallucinations(result);
          const cues = []; let batch = [];
          const flush = () => {
            if (!batch.length) return;
            const start = job.start + batch[0].s * job.rate;
            const end = Math.min(job.start + job.seconds * job.rate, job.start + batch.at(-1).e * job.rate);
            const text = joinWords(batch);
            // Silence can produce punctuation even when Whisper reports high confidence.
            // Keep short replies, numbers and every script; reject only non-speech cues.
            if (end > start && /[\p{L}\p{N}]/u.test(text)) cues.push({ id: `a-${job.id}-${cues.length}`, start, end, text, source: 'asr' });
            batch = [];
          };
          for (const w of words) { if (w.s < 0 || w.s > job.seconds || w.e > job.seconds + .5) continue; batch.push(w); if (/[.!?。？！]$/.test(w.w) || w.e - batch[0].s >= 6) flush(); } flush();
          await this.onCues(cues, job); this.jobs.shift(); this.done++; ok = true; break;
        } catch (e) {
          if (this.ctl.signal.aborted) break;
          if (e.fatal || attempt === 2 || !['rate', 'server', 'network', 'timeout'].includes(e.code) || e.retryAfter > 60) { this.paused = true; this.onPause(e.message); this.status(e.message); break; }
          this.status('服务繁忙，稍后重试');
          await this.wait(Math.max(e.retryAfter || 0, 2 ** (attempt + 1)) * 1000, this.ctl.signal).catch(() => {});
        }
      }
      if (!ok) break;
      this.status();
    }
    this.running = false; this.status();
  }
  resume() { this.paused = false; this.status(); this.pump(); }
  close() { this.ctl.abort(); this.jobs = []; }
}
