import { LiveSession, asrSupported } from './asr.js';
import { Chunker, StreamingDownsampler, encodeWav } from './pcm.js';
import { WatchASR } from './watch-asr.js';
import { delay } from './request-queue.js';
export class PracticeRecorder {
  constructor(o) { Object.assign(this, o); this.pendingAudio = Promise.resolve(); this.seq = 0; this.run = crypto.randomUUID(); this.closed = false; }
  async start() {
    try {
      if (this.mode === 'online') {
        this.screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        if (!this.screen.getAudioTracks().length) throw new Error('没有共享标签页声音。请重新选择对话标签页并勾选“分享音频”。');
      }
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      let input = this.mic;
      if (this.screen) {
        this.ctx = new AudioContext(); this.dest = this.ctx.createMediaStreamDestination();
        this.micNode = this.ctx.createMediaStreamSource(this.mic); this.partnerNode = this.ctx.createMediaStreamSource(this.screen);
        this.micNode.connect(this.dest); this.partnerNode.connect(this.dest); input = this.dest.stream;
        await this.ctx.resume();
      }
      this.session = new LiveSession({ recordingId:this.recordingId, lang: this.language, source: 'mic', inputStream: input, recognize: this.transcribe,
        onFinal: (c) => this.onTurn({ ...c, role: this.mode === 'room' ? 'unknown' : 'self' }),
        onInterim: (text) => this.onStatus({ interim: text }), onStatus: (status) => this.onStatus({ recognition: status }),
        onError: (error) => this.onStatus(this.session?.paused?{phase:'paused',error:'录音已暂停：'+error}:{error:`语音识别暂停（${error}），录音继续保存在本机；结束后可导入对话文字。`}),
      });
      await this.session.start();
      if(!this.recordingId) this.session.rec.ondataavailable = (event) => {
        if (!event.data?.size) return;
        const seq = this.seq++;
        this.pendingAudio = this.pendingAudio.then(() => this.onAudio(event.data, seq)).catch((error) => { this.onStatus({ error: '录音保存失败：' + error.message }); this.pause(); });
      };
      if (this.transcribe && !asrSupported()) this.onStatus({ error: '浏览器不支持麦克风实时识别，录音仍会保存；可导入对话文字。' });
      if (this.screen && this.transcribe) this.startPartner();
      for (const track of this.screen?.getTracks() || []) track.onended = () => { if (!this.closed) { this.pause(); this.onStatus({ error: '共享已结束，练习已暂停。请结束保存，或重新开始一次录制。' }); } };
      this.onStatus({ phase: 'recording' });
    } catch (e) { this.closed=true; if(this.session?.active) await this.session.stop().catch(()=>{}); await this.cleanup(); throw e; }
  }
  startPartner() {
    this.asr = new WatchASR({ config: this.asrConfig, onCues: async (cues) => cues.forEach((c) => this.onTurn({ ...c, role: 'partner' })), onStatus: (asr) => this.onStatus({ asr }), onPause: (error) => this.onStatus({ error: `对方转写已暂停：${error}。录音继续本机保存，可以重试待处理片段。` }) });
    this.chunker = new Chunker({ minSec: 8, maxSec: 20, onSegment: (s) => {
      this.pendingSegments = (this.pendingSegments || Promise.resolve()).then(async () => {
        const bytes = new Uint8Array(await encodeWav(s.samples).arrayBuffer()); let binary = '';
        for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
        this.asr.add({ id: `${this.run}-${s.t0}`, start: s.t0, seconds: s.t1-s.t0, rate:1, data:btoa(binary) });
      });
    } });
    this.chunker.reset(this.elapsed()); this.resampler = new StreamingDownsampler(this.ctx.sampleRate);
    this.proc = this.ctx.createScriptProcessor(4096,1,1); this.mute = this.ctx.createGain(); this.mute.gain.value=0;
    this.partnerNode.connect(this.proc); this.proc.connect(this.mute); this.mute.connect(this.ctx.destination);
    this.proc.onaudioprocess = (e) => { if (!this.closed && !this.session.paused && !this.asr.paused) this.chunker.feed(this.resampler.feed(e.inputBuffer.getChannelData(0))); };
  }
  elapsed() { return this.session?.elapsed() || 0; }
  pause() { this.chunker?.flush(); this.session?.pause(); this.onStatus({ phase:'paused' }); }
  resume() { this.session?.resume(); this.chunker?.reset(this.elapsed()); if(this.ctx) this.resampler=new StreamingDownsampler(this.ctx.sampleRate); this.onStatus({phase:'recording'}); }
  retry() { this.asr?.resume(); this.chunker?.reset(this.elapsed()); this.onStatus({error:''}); }
  async stop() {
    this.closed = true; this.chunker?.flush();
    const result = await this.session.stop(); await this.pendingAudio; await this.pendingSegments;
    // Recording is saved already. Do not lose queued ASR jobs on a transient failure: retain queue for Retry.
    const until = Date.now()+15000;
    while (this.asr?.running && Date.now()<until) await delay(50);
    await this.cleanup(); return { duration:result.duration, mime:result.mime, pending:this.asr?.jobs.length || 0 };
  }
  async cleanup() {
    if(this.proc) this.proc.onaudioprocess=null;
    for (const s of [this.mic,this.screen,this.dest?.stream]) s?.getTracks().forEach((t)=>t.stop());
    try { this.micNode?.disconnect();this.partnerNode?.disconnect();this.proc?.disconnect();this.mute?.disconnect();await this.ctx?.close(); } catch {}
  }
}
