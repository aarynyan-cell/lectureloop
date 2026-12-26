import { PCMBlocks } from './recording-core.js';
import { StreamingDownsampler, encodeWav } from './pcm.js';
import { appendAudio } from './recordings.js';
// Audio and inference have separate queues. Memory is bounded even when disk is slow.
export class PCMRecorder {
  constructor({stream,id,elapsed,onError=()=>{},onBlock=()=>{}}){Object.assign(this,{stream,id,elapsed,onError,onBlock});this.pending=Promise.resolve();this.queued=0;this.sequence=0;this.run=crypto.randomUUID();this.active=true;}
  async start(){this.ctx=new AudioContext();await this.ctx.audioWorklet.addModule('/js/lib/audio-worklet.js');this.source=this.ctx.createMediaStreamSource(this.stream);this.node=new AudioWorkletNode(this.ctx,'lectureloop-pcm',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]});this.mute=this.ctx.createGain();this.mute.gain.value=0;this.source.connect(this.node);this.node.connect(this.mute);this.mute.connect(this.ctx.destination);this.resampler=new StreamingDownsampler(this.ctx.sampleRate);this.blocks=new PCMBlocks(s=>this.save(s));this.blocks.reset(this.elapsed());this.node.port.onmessage=({data})=>{if(data.type==='FLUSHED'){this.flushed?.();return;}if(data.type==='PCM'&&this.active&&!this.paused)this.blocks.feed(this.resampler.feed(data.samples));};await this.ctx.resume();}
  save(s){if(this.failed)return;if(this.queued>=8){this.failed=true;this.onError(new Error('录音保存跟不上，已暂停采集，请检查存储空间'));return;}this.queued++;const key=`recording-${this.id}-${this.run}-${this.sequence++}`;const blob=encodeWav(s.samples);this.pending=this.pending.then(async()=>{await appendAudio(this.id,{...s,key,blob});await this.onBlock({...s,key,blob});}).catch(e=>{this.failed=true;this.onError(e);}).finally(()=>this.queued--);}
  pause(){this.paused=true;this.blocks?.flush();}
  resume(){this.resampler=new StreamingDownsampler(this.ctx.sampleRate);this.blocks?.reset(this.elapsed());this.paused=false;}
  async stop(){if(!this.active)return;await new Promise(resolve=>{const t=setTimeout(resolve,1000);this.flushed=()=>{clearTimeout(t);resolve();};this.node?.port.postMessage({type:'FLUSH',id:this.run});});this.active=false;this.blocks?.flush();await this.pending;this.source?.disconnect();this.node?.disconnect();this.mute?.disconnect();await this.ctx?.close();}
}
