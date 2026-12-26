import { html,useState,useEffect,useMemo } from '../h.js';
import { Player } from '../lib/player.js';
import { useRecording } from '../lib/recordings.js';
import { PlayerSentence } from './current-sentence.js';
import { PlayerBar } from './playerbar.js';
export function RecordingReview({recordingId,cues=[],duration=0,focus,onReady,source='auto',savedWords=[],onSaveWord}){
 const record=useRecording(recordingId),player=useMemo(()=>new Player(),[recordingId]),[ready,setReady]=useState(false);
 useEffect(()=>{let dead=false;if(!record?.segments.length)return;player.load({recordingId,cues,duration,tts:{mode:'off'}}).then(()=>{if(!dead){setReady(true);onReady?.(player);}});return()=>{dead=true;player.dispose();setReady(false);};},[recordingId,!!record?.segments.length]);
 useEffect(()=>{if(ready)player.updateRecording(record);},[record?.segments,ready]);
 useEffect(()=>{if(ready)player.updateCues(cues,duration);},[cues,duration,ready]);
 useEffect(()=>{if(ready&&focus){const idx=cues.findIndex(c=>c.id===focus);if(idx>=0&&Number.isFinite(cues[idx].start))player.seekCue(idx);}},[focus,ready]);
 return ready?html`<section class="local-review review-dock"><${PlayerSentence} player=${player} cues=${cues} recordingId=${recordingId} source=${source} savedWords=${savedWords} onSaveWord=${onSaveWord}/><div class="row"><b>本地录音</b><span class="tiny muted">无需连接原视频或对话网站 · 点句子可重播</span></div><${PlayerBar} player=${player}/></section>`:null;
}
