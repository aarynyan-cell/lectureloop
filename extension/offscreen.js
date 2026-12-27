import { PCMBlocks } from './recording-core.js';
import { Chunker, StreamingDownsampler, encodeWav } from './pcm.js';
let ctx, stream, proc, source, mute, chunker, resampler, player = null, origin = 0, rate = 1, generation = 0, sequence = 0, run = crypto.randomUUID();
let pending = Promise.resolve(), archive, archivePending=0;
let lastMeter = 0, epoch = 0, flushRequest, lastPlayerAdvanceAt = 0, stalled = false;
const send = async (m) => {
  try {
    if (!globalThis.chrome?.runtime?.id) throw new Error('Extension context ended');
    await chrome.runtime.sendMessage(m); return true;
  } catch { stop().catch(() => {}); return false; }
};
function drainProcessor() {
  if (!proc) return Promise.resolve();
  return new Promise(resolve => {
    const id = crypto.randomUUID();
    const finish = () => { clearTimeout(timer); if (flushRequest?.id === id) flushRequest = null; resolve(); };
    const timer = setTimeout(finish, 1000); flushRequest = { id, finish };
    try { proc.port.postMessage({ type: 'FLUSH', id }); } catch { finish(); }
  });
}
async function stop(flush = false) {
  if (flush) await drainProcessor();
  flushRequest?.finish();
  if (proc) { proc.port.onmessage = null; proc.onprocessorerror = null; }
  if (flush) { chunker?.flush(); archive?.flush(); await pending; }
  archive=null; lastPlayerAdvanceAt = 0; stalled = false;
  generation++; run = crypto.randomUUID(); chunker = null; player = null;
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  source?.disconnect(); proc?.disconnect(); mute?.disconnect();
  await ctx?.close().catch(() => {}); ctx = stream = proc = source = mute = null;
}
function reset() {
  if (chunker) chunker.flush(); archive?.flush();
  if (ctx) resampler = new StreamingDownsampler(ctx.sampleRate);
  origin = player?.time || 0; rate = player?.rate || 1;
  epoch++; proc?.port.postMessage({ type: 'RESET', epoch });
  const base = origin, speed = rate, gen = generation;
  const runId = run;
  archive = new PCMBlocks(s=>{
    if(archivePending>=8){send({type:'CAPTURE_ERROR',error:'录音保存积压，采集已停止，请检查字幕页连接'});stop().catch(()=>{});return;}
    archivePending++;
    const id=`${runId}-record-${sequence++}`;
    pending=pending.catch(()=>{}).then(async()=>{if(gen!==generation)return;const bytes=new Uint8Array(await encodeWav(s.samples).arrayBuffer());let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));await send({type:'RECORD_AUDIO',id,start:s.start,seconds:s.seconds,rate:s.rate,data:btoa(binary)});}).finally(()=>archivePending--);
  });archive.reset(base,speed);
  chunker = new Chunker({ minSec: 6, maxSec: 12, onSegment: (s) => {
    const id = `${runId}-${sequence++}`;
    pending = pending.catch(() => {}).then(async () => {
      const bytes = new Uint8Array(await encodeWav(s.samples).arrayBuffer());
      if (gen !== generation) return;
      let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      await send({ type: 'AUDIO', id, start: base + s.t0 * speed, rate: speed, seconds: s.t1 - s.t0, data: btoa(binary) });
    });
  } });
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.target !== 'offscreen') return;
  (async () => {
    if (m.type === 'STOP_CAPTURE') { await stop(!!m.flush); return { ok: true }; }
    if (m.type === 'PLAYER') {
      const p = m.player, now = Date.now();
      const inactive = !p || p.paused || p.seeking || p.missing;
      const resumed = !inactive && (!player || player.paused || player.seeking || player.missing);
      const advanced = !player || Math.abs(p.time - player.time) > 0.01;
      if (inactive || resumed || advanced) lastPlayerAdvanceAt = now;
      const nowStalled = !inactive && !resumed && lastPlayerAdvanceAt > 0 && now - lastPlayerAdvanceAt > 800;
      const discontinuity = !player || p.seeking || p.missing || p.paused !== player.paused || p.rate !== player.rate || nowStalled !== stalled || Math.abs(p.time - player.time) > 1.5 * (p.rate || 1);
      stalled = nowStalled;
      if (discontinuity) { chunker?.flush(); player = p; reset(); } else player = p;
    }
    if (m.type === 'START_CAPTURE') {
      await stop();
      const gen = generation;
      const nextStream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: m.streamId } }, video: false });
      if (gen !== generation) { nextStream.getTracks().forEach(t => t.stop()); return {ok:false,error:'采集已取消'}; }
      stream = nextStream;
      for (const t of stream.getTracks()) t.onended = () => { send({ type: 'CAPTURE_ERROR', error: '标签页音频采集已结束，请在视频页面通过扩展重新开启' }); stop(); };
      ctx = new AudioContext(); source = ctx.createMediaStreamSource(stream);
      source.connect(ctx.destination); // tabCapture redirects audio; restore playback without changing system volume.
      await ctx.audioWorklet.addModule(chrome.runtime.getURL('audio-worklet.js'));
      if (gen !== generation) return { ok: false, error: '采集已取消' };
      proc = new AudioWorkletNode(ctx, 'lectureloop-pcm', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
      mute = ctx.createGain(); mute.gain.value = 0;
      source.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
      proc.port.onmessage = ({ data }) => {
        if (data.type === 'FLUSHED') { if (data.id === flushRequest?.id) flushRequest.finish(); return; }
        if (gen !== generation || data.type !== 'PCM' || data.epoch !== epoch) return;
        const samples = data.samples, playing = player && !player.paused && !player.seeking && !player.missing && !stalled;
        if (playing) { const pcm=resampler.feed(samples); chunker?.feed(pcm); archive?.feed(pcm); }
        if (Date.now() - lastMeter >= 1000) { lastMeter = Date.now(); let energy = 0; if (playing) for (const x of samples) energy += x * x; send({ type: 'CAPTURE_STATUS', level: Math.sqrt(energy / samples.length), buffered: chunker?.sec || 0 }); }
      };
      proc.onprocessorerror = () => { send({ type: 'CAPTURE_ERROR', error: '音频处理模块停止，请通过扩展重新开始学习' }); stop().catch(() => {}); };
      reset(); await ctx.resume(); return { ok: true };
    }
    return { ok: true };
  })().then(value => { try { reply(value); } catch {} }, async (e) => { await stop(); try { reply({ ok: false, error: e.message }); } catch {} });
  return true;
});
