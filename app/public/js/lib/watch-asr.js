// Bounded speech queue. Audio lives in memory only; errors pause capture instead of growing for hours.
import { transcribeAudio, filterHallucinations, joinWords } from './whisper.js';
import { delay } from './request-queue.js';
export function recognitionProfile(mode = 'auto') {
  const language = mode === 'auto' ? '' : mode === 'en-fr' ? 'en' : mode;
  // Whisper's prompt is a transcript prefix, not an instruction/system message.
  // English instructions biased French speech into English and leaked into silence.
  // Let the multilingual transcriptions endpoint detect speech without priming it.
  return { language, prompt: '' };
}
export class WatchASR {
  constructor({ config, covered = () => false, onCues, onStatus = () => {}, onPause = () => {}, transcribe = transcribeAudio, wait = delay }) {
    Object.assign(this, { config, covered, onCues, onStatus, onPause, transcribe, wait });
    this.jobs = []; this.running = false; this.paused = false; this.ctl = new AbortController(); this.done = 0;this.profileVersion=0;this.waiters=[];
    this.ctl.signal.addEventListener('abort',()=>this.requestCtl?.abort(),{once:true});
  }
  add(job) {
    if (this.ctl.signal.aborted || this.paused) return false;
    if (!job || !Number.isFinite(job.start) || job.start < 0 || !Number.isFinite(job.rate) || job.rate < .25 || job.rate > 3 || !Number.isFinite(job.seconds) || job.seconds <= 0 || job.seconds > 22 || typeof job.data !== 'string' || job.data.length > 1000000) return false;
    if (this.covered(job)) return true;
    if (this.jobs.length >= 12) { this.paused = true; this.lastError='转写积压已达上限，已停止采集。请等待队列处理后从遗漏处继续播放。'; this.onPause(this.lastError); return false; }
    this.jobs.push({ ...job, recognitionMode: this.config().language || 'auto' }); this.status(); this.pump();return true;
  }
  status(error = '') { this.onStatus({ pending: this.jobs.length, running: this.running, done: this.done, paused: this.paused, language: this.detectedLanguage || '', error }); }
  async pump() {
    if (this.running || this.paused || this.ctl.signal.aborted) return;
    this.running = true;
    while (this.jobs.length && !this.paused && !this.ctl.signal.aborted) {
      const job = this.jobs[0];
      if (this.covered(job)) { this.jobs.shift(); continue; }
      let ok = false;
      for (let attempt = 0; attempt < 3 && !this.ctl.signal.aborted; attempt++) {
        const profileVersion=this.profileVersion;
        try {
          const bytes = Uint8Array.from(atob(job.data), (c) => c.charCodeAt(0));
          const profile = recognitionProfile(job.recognitionMode);
          this.requestCtl=new AbortController();
          const result = await this.transcribe({ ...this.config(), ...profile, blob: new Blob([bytes], { type: 'audio/wav' }), signal: this.requestCtl.signal });
          if (this.ctl.signal.aborted) break;
          if(profileVersion!==this.profileVersion){attempt--;continue;}
          const { words } = filterHallucinations(result);
          const cues = []; let batch = [];
          const flush = () => {
            if (!batch.length) return;
            const start = job.start + batch[0].s * job.rate;
            const end = Math.min(job.start + job.seconds * job.rate, job.start + batch.at(-1).e * job.rate);
            const text = joinWords(batch);
            // Silence can produce punctuation even when Whisper reports high confidence.
            // Keep short replies, numbers and every script; reject only non-speech cues.
            if (end > start && /[\p{L}\p{N}]/u.test(text)) cues.push({ id: `a-${job.id}-${cues.length}`, start, end, text, source: 'asr', language: result.language || profile.language || '' });
            batch = [];
          };
          for (const w of words) { if (w.s < 0 || w.s > job.seconds || w.e > job.seconds + .5) continue; batch.push(w); if (/[.!?。？！]$/.test(w.w) || w.e - batch[0].s >= 6) flush(); } flush();
          if (cues.length && ['en', 'fr'].includes(result.language || profile.language)) this.detectedLanguage = result.language || profile.language;
          await this.onCues(cues, job); this.jobs.shift(); this.done++; ok = true; break;
        } catch (e) {
          if (this.ctl.signal.aborted) break;
          if(profileVersion!==this.profileVersion){attempt--;continue;}
          if (e.fatal || attempt === 2 || !['rate', 'server', 'network', 'timeout'].includes(e.code) || e.retryAfter > 60) { this.paused = true; this.lastError = e.message; this.onPause(e.message); this.status(e.message); break; }
          this.status('服务繁忙，稍后重试');
          await this.wait(Math.max(e.retryAfter || 0, 2 ** (attempt + 1)) * 1000, this.ctl.signal).catch(() => {});
        }
      }
      if (!ok) break;
      this.status();
    }
    this.running = false; this.status();this.waiters.splice(0).forEach(resolve=>resolve());
  }
  resume() { this.paused = false; this.lastError = ''; this.status(); this.pump(); }
  setLanguage(mode){this.profileVersion++;this.jobs.forEach(job=>job.recognitionMode=mode);this.detectedLanguage='';this.requestCtl?.abort();this.status();}
  idle(){return this.running?new Promise(resolve=>this.waiters.push(resolve)):Promise.resolve();}
  close() { this.ctl.abort(); this.jobs = [];this.waiters.splice(0).forEach(resolve=>resolve()); }
}
