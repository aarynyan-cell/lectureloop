// 合并字幕批次；失败批次保留，可显式恢复；取消后旧会话不能写入新课堂。
import { delay } from './request-queue.js';
export class LiveQueue {
  constructor({ process, text, onError = () => {}, onChange = () => {}, batchMs = 1800, maxLines = 12, maxChars = 2500 }) {
    Object.assign(this, { process, text, onError, onChange, batchMs, maxLines, maxChars });
    this.pending = new Set(); this.inflight = new Map(); this.ctl = new AbortController(); this.running = false; this.paused = false; this.timer = null;
  }
  add(i) { if (this.ctl.signal.aborted || this.pending.has(i) || this.inflight.has(i) && this.inflight.get(i) === this.text(i)) return; this.pending.add(i); this.onChange(this.pending.size); this.schedule(); }
  schedule() { if (this.timer || this.running || this.paused || this.ctl.signal.aborted || !this.pending.size) return; this.timer = setTimeout(() => { this.timer = null; this.flush(); }, this.batchMs); }
  async flush() {
    if (this.running || this.paused || this.ctl.signal.aborted || !this.pending.size) return;
    if (this.timer) clearTimeout(this.timer); this.timer = null;
    const ids = []; let chars = 0;
    for (const i of this.pending) { const n = this.text(i).length; if (ids.length && (ids.length >= this.maxLines || chars + n > this.maxChars)) break; ids.push(i); chars += n; }
    ids.forEach((i) => this.pending.delete(i)); this.inflight = new Map(ids.map(i=>[i,this.text(i)])); this.running = true;
    try { await this.process(ids, this.ctl.signal); }
    catch (e) {
      if (!this.ctl.signal.aborted) { this.pending = new Set([...ids, ...this.pending]); this.paused = true; this.onError(e); }
    } finally { this.running = false; this.inflight.clear(); if (!this.ctl.signal.aborted) { this.onChange(this.pending.size); this.schedule(); } }
  }
  resume() { this.paused = false; this.schedule(); }
  async drain(timeout = 3000) { const end = Date.now() + timeout; this.flush(); while ((this.running || this.pending.size) && !this.paused && Date.now() < end) await delay(50); }
  close() { this.ctl.abort(); clearTimeout(this.timer); this.timer = null; }
}
