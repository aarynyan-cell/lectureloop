import { Chunker, StreamingDownsampler, encodeWav } from './pcm.js';
let ctx, stream, proc, source, mute, chunker, resampler, player = null, origin = 0, rate = 1, generation = 0, sequence = 0, run = crypto.randomUUID();
let pending = Promise.resolve();
let lastMeter = 0;
const send = (m) => chrome.runtime.sendMessage(m).catch(() => {});
async function stop(flush = false) {
  if (proc) proc.onaudioprocess = null;
  if (flush) { chunker?.flush(); await pending; }
  generation++; run = crypto.randomUUID(); chunker = null; player = null;
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  source?.disconnect(); proc?.disconnect(); mute?.disconnect();
  await ctx?.close().catch(() => {}); ctx = stream = proc = source = mute = null;
}
function reset() {
  if (chunker) chunker.flush();
  if (ctx) resampler = new StreamingDownsampler(ctx.sampleRate);
  origin = player?.time || 0; rate = player?.rate || 1;
  const base = origin, speed = rate, gen = generation;
  const runId = run;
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
      const p = m.player, discontinuity = !player || p.seeking || p.missing || p.paused !== player.paused || p.rate !== player.rate || Math.abs(p.time - player.time) > 1.5 * (p.rate || 1);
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
      proc = ctx.createScriptProcessor(4096, 1, 1); mute = ctx.createGain(); mute.gain.value = 0;
      source.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
      proc.onaudioprocess = (e) => {
        const samples = e.inputBuffer.getChannelData(0), playing = player && !player.paused && !player.seeking && !player.missing;
        if (playing) chunker?.feed(resampler.feed(samples));
        if (Date.now() - lastMeter >= 1000) { lastMeter = Date.now(); let energy = 0; if (playing) for (const x of samples) energy += x * x; send({ type: 'CAPTURE_STATUS', level: Math.sqrt(energy / samples.length), buffered: chunker?.sec || 0 }); }
      };
      reset(); await ctx.resume(); return { ok: true };
    }
    return { ok: true };
  })().then(reply, async (e) => { await stop(); reply({ ok: false, error: e.message }); });
  return true;
});
