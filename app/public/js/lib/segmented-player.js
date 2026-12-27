import { db } from '../db.js';
import { getRecording } from './recordings.js';
import { segmentAt, nextSegment } from './recording-core.js';
// Only one short WAV is loaded at a time; never decode an entire multi-hour tape.
export class SegmentedEngine {
  kind='audio';
  constructor(id,hint=0){this.id=id;this.hint=hint;this.duration=hint;this.rate=1;this._time=0;this._playing=false;this.version=0;this.loading=false;this.el=new Audio();this.el.preload='auto';this.el.preservesPitch=true;this.el.addEventListener('ended',()=>this.advance());}
  async ready(){this.setRecording(await getRecording(this.id));}
  setRecording(record){this.record=record;this.segments=record?.segments||[];const segEnd=this.segments.reduce((end,s)=>Math.max(end,s.end),0);this.duration=Math.max(segEnd,this.hint||0);this.onUpdate?.();}
  get time(){return this.segment&&!this.loading?this.segment.start+this.el.currentTime*this.segment.rate:this._time;}
  get playing(){return this._playing;}
  async seek(t){
    const generation=++this.version;
    this._time=Math.max(0,Math.min(t,this.duration||t));
    const seg=segmentAt(this.segments,this._time)||nextSegment(this.segments,this._time);
    if(!seg){this.el.pause();this._playing=false;this.segment=null;this.loading=false;return;}
    const targetOffset=Math.max(0,(this._time-seg.start)/seg.rate);
    const rate=Math.max(.0625,Math.min(16,this.rate/seg.rate));
    if(this.segment?.key===seg.key&&this.url&&!this.loading){
      this.el.currentTime=targetOffset;this.el.playbackRate=rate;
      if(this._playing&&this.el.paused)await this.el.play().catch(()=>{this._playing=false;});
      this.onUpdate?.();return;
    }
    this.el.pause();this.loading=true;this.segment=null;
    const row=await db.get('audio',seg.key);if(generation!==this.version)return;if(!row?.blob){this.loading=false;this._playing=false;return;}
    if(this.url)URL.revokeObjectURL(this.url);this.url=URL.createObjectURL(row.blob);this.el.src=this.url;
    if(this.el.readyState<1&&this.el.addEventListener){await new Promise(res=>{
      let done=false;const fin=()=>{if(done)return;done=true;clearTimeout(timer);this.el.removeEventListener?.('loadedmetadata',fin);this.el.removeEventListener?.('error',fin);res();};
      const timer=setTimeout(fin,1500);this.el.addEventListener('loadedmetadata',fin,{once:true});this.el.addEventListener('error',fin,{once:true});
    });}
    if(generation!==this.version)return;
    this.segment=seg;this.loading=false;
    this.el.currentTime=targetOffset;this.el.playbackRate=Math.max(.0625,Math.min(16,this.rate/seg.rate));
    if(this._playing)await this.el.play().catch(()=>{this._playing=false;});
    this.onUpdate?.();
  }
  async play(){this._playing=true;if(this.loading)return;if(!this.segment||this.el.ended)await this.seek(this.time);else await this.el.play().catch(()=>{this._playing=false;});}
  pause(){this._playing=false;this.el.pause();}
  setRate(rate){this.rate=rate;if(this.segment)this.el.playbackRate=Math.max(.0625,Math.min(16,rate/this.segment.rate));}
  async advance(){if(!this._playing||!this.segment)return;const end=this.segment.end,next=nextSegment(this.segments,end);if(!next){this._time=end;this.segment=null;this._playing=false;this.onUpdate?.();return;}await this.seek(Math.max(end,next.start));}
  dispose(){this.version++;this.loading=false;this.pause();this.el.removeAttribute('src');this.el.load();if(this.url){URL.revokeObjectURL(this.url);this.url='';}}
}
