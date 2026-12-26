// Batch PCM off the document thread. The output remains silent; tab playback
// has its own direct source-to-destination connection in offscreen.js.
class LectureLoopPCM extends AudioWorkletProcessor {
  constructor() {
    super(); this.samples = new Float32Array(4096); this.used = 0; this.epoch = 0; this.active = true;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'RESET') { this.used = 0; this.epoch = data.epoch; }
      if (data.type === 'FLUSH') { this.emit(); this.active = false; this.port.postMessage({ type: 'FLUSHED', id: data.id }); }
    };
  }
  emit() {
    if (!this.used) return;
    const samples = this.samples.slice(0, this.used);
    this.port.postMessage({ type: 'PCM', epoch: this.epoch, samples }, [samples.buffer]);
    this.used = 0;
  }
  process(inputs) {
    if (!this.active) return false;
    const channel = inputs[0]?.[0];
    if (channel) {
      let offset = 0;
      while (offset < channel.length) {
        const n = Math.min(channel.length - offset, this.samples.length - this.used);
        this.samples.set(channel.subarray(offset, offset + n), this.used); this.used += n; offset += n;
        if (this.used === this.samples.length) this.emit();
      }
    }
    return true;
  }
}
registerProcessor('lectureloop-pcm', LectureLoopPCM);
