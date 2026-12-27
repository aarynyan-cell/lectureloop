import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { PCMRecorder } from '../public/js/lib/pcm-recorder.js';
import { PCMBlocks } from '../public/js/lib/recording-core.js';

const code = await readFile(new URL('../public/js/lib/audio-worklet.js', import.meta.url), 'utf8');
function recorder(rate = 48000) {
  const saved = [];
  let wall = 0;
  const rec = new PCMRecorder({ elapsed: () => wall });
  rec.ctx = { sampleRate: rate, currentTime: 0, state: 'running' };
  rec.blocks = new PCMBlocks(s => saved.push({ start: s.start, end: s.start + s.seconds, length: s.samples.length }));
  rec.resetCaptureTimeline();
  return { rec, saved, wall: value => { wall = value; } };
}
function worklet() {
  const messages = [];
  let Processor;
  const globals = {
    Float32Array, currentFrame: 0,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: m => messages.push(m) }; } },
    registerProcessor: (_, p) => { Processor = p; },
  };
  vm.runInNewContext(code, globals);
  const proc = new Processor();
  return { proc, messages, input(frame, samples) { globals.currentFrame = frame; proc.process(samples ? [[samples]] : [[]]); } };
}

test('real worklet batches delivered late preserve frame timing and the partial stop tail', () => {
  const h = recorder(), w = worklet(), quantum = new Float32Array(128);
  for (let frame = 0; frame < 24 * 48000; frame += 128) w.input(frame, quantum);
  w.proc.port.onmessage({ data: { type: 'FLUSH', id: 'stop' } });
  h.wall(80); // Main thread was busy; this is not an 80-second recording.
  for (const message of w.messages) h.rec.handleMessage(message);
  h.rec.blocks.flush();
  assert.deepEqual(h.saved.map(s => [s.start, s.end]), [[0, 12], [12, 24]]);
  assert.equal(w.messages.at(-1).type, 'FLUSHED');
});

test('repeated sub-half-second capture gaps cannot accumulate into timeline drift', () => {
  const h = recorder(), w = worklet(), quantum = new Float32Array(128);
  // 20 x 0.8 seconds captured, separated by 0.2-second input outages.
  for (let second = 0; second < 20; second++) {
    for (let offset = 0; offset < 38400; offset += 128) w.input(second * 48000 + offset, quantum);
    w.input(second * 48000 + 38400, null);
  }
  h.wall(99);
  for (const message of w.messages) h.rec.handleMessage(message);
  h.rec.blocks.flush();
  assert.equal(h.saved.length, 20);
  h.saved.forEach((s, i) => { assert.equal(s.start, i); assert.equal(s.end, i + 0.8); });
  assert.equal(h.saved.reduce((n, s) => n + s.length, 0), 16 * 16000);
});

test('an input gap before the first frame and after resume keeps its true position', () => {
  const h = recorder(16000);
  h.rec.handleMessage({ type: 'PCM', epoch: 0, startFrame: 4000, samples: new Float32Array(16000) });
  h.rec.pause();
  h.wall(1.25);
  h.rec.ctx.currentTime = 20;
  h.rec.resume();
  // A stale pre-resume batch must not enter the current timeline.
  h.rec.handleMessage({ type: 'PCM', epoch: 0, startFrame: 20000, samples: new Float32Array(16000) });
  h.rec.handleMessage({ type: 'PCM', epoch: h.rec.epoch, startFrame: 20.25 * 16000, samples: new Float32Array(16000) });
  h.rec.blocks.flush();
  assert.deepEqual(h.saved.map(s => [s.start, s.end]), [[0.25, 1.25], [1.5, 2.5]]);
});

test('resuming a suspended context anchors again when the audio clock actually resumes', () => {
  const h = recorder(16000);
  h.rec.pause();
  h.wall(3);
  h.rec.ctx.state = 'suspended';
  h.rec.ctx.resume = async () => {};
  h.rec.resume();
  assert.equal(h.rec.interrupted, true);
  h.wall(8);
  h.rec.ctx.state = 'running';
  h.rec.ctx.currentTime = 5;
  h.rec.handleContextState();
  h.rec.handleMessage({ type: 'PCM', epoch: h.rec.epoch, startFrame: 5 * 16000, samples: new Float32Array(16000) });
  h.rec.blocks.flush();
  assert.deepEqual(h.saved.map(s => [s.start, s.end]), [[8, 9]]);
});

test('three-hour capture keeps every short dropout without growing PCM buffers', () => {
  const h = recorder(16000), second = new Float32Array(16000);
  let frame = 0;
  h.wall(20000);
  for (let i = 0; i < 10800; i++) {
    if (i > 0 && i % 120 === 0) frame += 4000;
    h.rec.handleMessage({ type: 'PCM', epoch: 0, startFrame: frame, samples: second });
    frame += second.length;
    assert.ok(h.rec.resampler.tail.length < 2);
    assert.equal(h.rec.blocks.buffer.length, 12 * 16000);
  }
  h.rec.blocks.flush();
  assert.equal(h.saved.reduce((n, s) => n + s.length, 0), 10800 * 16000);
  assert.equal(h.saved.at(-1).end, 10800 + 89 * 0.25);
  assert.equal(h.saved.length, 900);
  assert.equal(h.rec.blocks.used, 0);
});

test('flushing from a block callback does not recursively save the same block', () => {
  const saved = [];
  const blocks = new PCMBlocks(s => { saved.push(s); blocks.flush(); });
  blocks.feed(new Float32Array(12 * 16000));
  blocks.flush();
  assert.equal(saved.length, 1);
  assert.equal(blocks.start, 12);
  assert.equal(blocks.used, 0);
});
