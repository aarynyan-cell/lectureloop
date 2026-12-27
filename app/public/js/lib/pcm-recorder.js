import { PCMBlocks } from './recording-core.js';
import { StreamingDownsampler, encodeWav } from './pcm.js';
import { appendAudio } from './recordings.js';
// Audio and inference have separate queues. Memory is bounded even when disk is slow.
// Timeline positioning follows audio-thread capture frames rather than main-thread delivery time.
export class PCMRecorder {
  constructor({stream,id,elapsed,onError=()=>{},onBlock=()=>{}}){Object.assign(this,{stream,id,elapsed,onError,onBlock});this.pending=Promise.resolve();this.queued=0;this.sequence=0;this.epoch=0;this.baseElapsed=0;this.baseFrame=null;this.expectedFrame=null;this.interrupted=false;this.run=crypto.randomUUID();this.active=true;}
  async start(){
    this.ctx=new AudioContext();
    await this.ctx.audioWorklet.addModule(new URL('./audio-worklet.js',import.meta.url));
    this.source=this.ctx.createMediaStreamSource(this.stream);
    this.node=new AudioWorkletNode(this.ctx,'lectureloop-pcm',{channelCount:1,channelCountMode:'explicit',outputChannelCount:[1]});
    this.mute=this.ctx.createGain();this.mute.gain.value=0;
    this.blocks=new PCMBlocks(s=>this.save(s));
    this.node.port.onmessage=({data})=>this.handleMessage(data);
    await this.ctx.resume();
    this.resetCaptureTimeline();
    this.source.connect(this.node);this.node.connect(this.mute);this.mute.connect(this.ctx.destination);
    this._onStateChange=()=>this.handleContextState();
    this.ctx.addEventListener?.('statechange',this._onStateChange);
  }
  resetCaptureTimeline(){
    this.baseElapsed=this.elapsed();
    // Sample the two clocks once per epoch, before connecting/resuming capture.
    // Normalizing to the first delivered frame would erase an initial input gap.
    this.baseFrame=Number.isFinite(this.ctx.currentTime)?Math.round(this.ctx.currentTime*this.ctx.sampleRate):null;
    this.expectedFrame=this.baseFrame;
    this.resampler=new StreamingDownsampler(this.ctx.sampleRate);
    this.blocks?.reset(this.baseElapsed);
  }
  handleContextState(){
    if(!this.active||this.paused||!this.ctx)return;
    if(this.ctx.state!=='running'){
      if(!this.interrupted){this.interrupted=true;this.epoch++;this.node?.port.postMessage({type:'RESET',epoch:this.epoch});this.blocks?.flush();}
      return;
    }
    if(this.interrupted){
      this.interrupted=false;this.epoch++;
      this.node?.port.postMessage({type:'RESET',epoch:this.epoch});
      this.resetCaptureTimeline();
    }
  }
  handleMessage(data){
    if(data.type==='FLUSHED'){this.flushed?.();return;}
    if(data.type!=='PCM'||data.epoch!==this.epoch||!this.active||this.paused||this.interrupted)return;
    const samples=data.samples;
    if(!samples?.length)return;
    const sr=this.ctx?.sampleRate||16000;
    if(typeof data.startFrame==='number'&&Number.isFinite(data.startFrame)){
      if(this.baseFrame===null){this.baseFrame=data.startFrame;this.expectedFrame=data.startFrame;}
      else if(data.startFrame>this.expectedFrame){
        // Frame positions are exact integers: even short missing intervals must
        // remain gaps, otherwise repeated dropouts accumulate into subtitle drift.
        this.blocks?.flush();
        this.resampler=new StreamingDownsampler(sr);
        const nextStart=this.baseElapsed+(data.startFrame-this.baseFrame)/sr;
        this.blocks?.reset(Math.max(this.blocks.start,nextStart));
      }
      this.expectedFrame=data.startFrame+samples.length;
    }
    this.blocks?.feed(this.resampler.feed(samples));
  }
  save(s){if(this.failed)return;if(this.queued>=8){this.failed=true;this.onError(new Error('录音保存跟不上，已暂停采集，请检查存储空间'));return;}this.queued++;const key=`recording-${this.id}-${this.run}-${this.sequence++}`;const blob=encodeWav(s.samples);this.pending=this.pending.then(async()=>{await appendAudio(this.id,{...s,key,blob});await this.onBlock({...s,key,blob});}).catch(e=>{this.failed=true;this.onError(e);}).finally(()=>this.queued--);}
  pause(){this.paused=true;this.interrupted=false;this.epoch++;this.node?.port.postMessage({type:'RESET',epoch:this.epoch});this.blocks?.flush();}
  resume(){this.failed=false;this.interrupted=false;this.epoch++;this.node?.port.postMessage({type:'RESET',epoch:this.epoch});this.resetCaptureTimeline();this.paused=false;if(this.ctx?.state&&this.ctx.state!=='running'){this.interrupted=true;this.ctx.resume?.().catch?.(e=>this.onError(e));}}
  async stop(){if(!this.active)return;if(this._onStateChange)this.ctx?.removeEventListener?.('statechange',this._onStateChange);if(this.node)await new Promise(resolve=>{const t=setTimeout(resolve,1000);this.flushed=()=>{clearTimeout(t);resolve();};this.node.port.postMessage({type:'FLUSH',id:this.run});});this.active=false;this.blocks?.flush();await this.pending;this.source?.disconnect();this.node?.disconnect();this.mute?.disconnect();await this.ctx?.close();}
}
