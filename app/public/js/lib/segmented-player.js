import { db } from '../db.js';
import { getRecording } from './recordings.js';
import { segmentAt, nextSegment } from './recording-core.js';
// Only one short WAV is loaded at a time; never decode an entire multi-hour tape.
export class SegmentedEngine {
  kind='audio';
  constructor(id,hint=0){this.id=id;this.duration=hint;this.rate=1;this._time=0;this._playing=false;this.version=0;this.el=new Audio();this.el.preload='auto';this.el.preservesPitch=true;this.el.addEventListener('ended',()=>this.advance());}
  async ready(){this.setRecording(await getRecording(this.id));}
  setRecording(record){this.record=record;this.segments=record?.segments||[];this.duration=this.segments.reduce((end,s)=>Math.max(end,s.end),0);this.onUpdate?.();}
  get time(){return this.segment?this.segment.start+this.el.currentTime*this.segment.rate:this._time;}
  get playing(){return this._playing;}
  async seek(t){const generation=++this.version;this.el.pause();this.segment=null;this._time=Math.max(0,Math.min(t,this.duration));const seg=segmentAt(this.segments,this._time)||nextSegment(this.segments,this._time);if(!seg){this._playing=false;this.segment=null;return;}
    const row=await db.get('audio',seg.key);if(generation!==this.version)return;if(!row?.blob){this._playing=false;this.segment=null;return;}
    if(this.url)URL.revokeObjectURL(this.url);this.url=URL.createObjectURL(row.blob);this.el.src=this.url;this.segment=seg;
    this.el.currentTime=Math.max(0,(this._time-seg.start)/seg.rate);this.el.playbackRate=Math.max(.0625,Math.min(16,this.rate/seg.rate));if(this._playing)await this.el.play().catch(()=>{this._playing=false;});this.onUpdate?.();
  }
  async play(){this._playing=true;if(!this.segment||this.el.ended)await this.seek(this.time);else await this.el.play().catch(()=>{this._playing=false;});}
  pause(){this._playing=false;this.el.pause();}
  setRate(rate){this.rate=rate;if(this.segment)this.el.playbackRate=Math.max(.0625,Math.min(16,rate/this.segment.rate));}
  async advance(){if(!this._playing)return;const end=this.segment.end,next=nextSegment(this.segments,end+.03);if(!next){this._time=end;this.segment=null;this._playing=false;this.onUpdate?.();return;}await this.seek(Math.max(end,next.start));}
  dispose(){this.version++;this.pause();this.el.removeAttribute('src');this.el.load();if(this.url)URL.revokeObjectURL(this.url);}
}
