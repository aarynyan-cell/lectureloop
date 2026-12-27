import { db } from '../db.js';
import { useState, useEffect } from '../h.js';
import { matchSpeakers } from './recording-core.js';
const PREFIX='recording:', listeners=new Map(), cache=new Map(), loading=new Map(), running=new Set(), stopped=new Set(), activeImports=new Set(), removed=new Set();
let cacheGeneration = 0;
export const SPEAKER_URL='http://127.0.0.1:8766';
function notify(id,value){cache.set(id,value);listeners.get(id)?.forEach(f=>f(value));}
export function resetRecordingCaches(){cacheGeneration++;cache.clear();loading.clear();running.clear();stopped.clear();removed.clear();listeners.forEach((set,id)=>set.forEach(f=>f(null)));}
export async function getRecording(id){if(!id)return null;const generation=cacheGeneration,r=(await db.get('kv',PREFIX+id))?.value||null;if(generation===cacheGeneration)notify(id,r);return r;}
function ensureRecording(id){if(!id||cache.has(id))return;if(loading.has(id))return;const p=getRecording(id).catch(()=>{}).finally(()=>{if(loading.get(id)===p)loading.delete(id);});loading.set(id,p);}
export function subscribeRecording(id,fn){const set=listeners.get(id)||new Set();listeners.set(id,set);set.add(fn);return()=>set.delete(fn);}
export function useRecording(id){const [r,set]=useState(()=>id&&cache.has(id)?cache.get(id):null);useEffect(()=>{set(id&&cache.has(id)?cache.get(id):null);if(!id)return;const setForId=listeners.get(id)||new Set();listeners.set(id,setForId);setForId.add(set);ensureRecording(id);return()=>setForId.delete(set);},[id]);return r;}
export async function updateRecording(id,fn){const row=await db.update('kv',PREFIX+id,old=>({key:PREFIX+id,value:fn(old?.value||{id,segments:[],profiles:[],intervals:[],done:[],overrides:{},createdAt:Date.now()})}));notify(id,row.value);return row.value;}
export async function appendAudio(id,{key,blob,start,seconds,rate=1}){
  if(removed.has(id))throw new Error('素材已删除');
  if(!id||!blob?.size||!Number.isFinite(start)||start<0||!(seconds>0&&seconds<=32)||!(rate>=.25&&rate<=3))throw new Error('录音片段无效');
  await db.put('audio',{lessonId:key,blob,mime:blob.type});
  const value=await updateRecording(id,r=>({...r,segments:r.segments.some(s=>s.key===key)?r.segments:[...r.segments,{key,start,end:start+seconds*rate,seconds,rate,bytes:blob.size,savedAt:Date.now()}],updatedAt:Date.now()}));
  if(value.autoSpeakers!==false&&!stopped.has(id)) void analyzeRecording(id);
  return value;
}
export async function speakerHealth(){const r=await fetch(SPEAKER_URL+'/health',{signal:AbortSignal.timeout(2500)});if(r.status===403)throw new Error('本地说话人服务拒绝了当前页面来源（403），请检查端口或 ORIGINS 设置');if(!r.ok)throw new Error('本地说话人服务暂不可用');return r.json();}
export async function importRecordingFile(id,file){
  if(activeImports.has(id))throw new Error('音频正在分段');
  await speakerHealth();activeImports.add(id);
  try {
  await updateRecording(id,r=>({...r,importing:true,speakerError:'',speakerStatus:'本机分段中'}));
  const source=[file.size,file.type].join(':');
  const prior=await getRecording(id),run=prior.importSource===source?prior.importRun:crypto.randomUUID();
  await updateRecording(id,r=>({...r,importSource:source,importRun:run,importComplete:false}));let sequence=0;
  try{
    const response=await fetch(SPEAKER_URL+'/split',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-LectureLoop':'1'},body:file});
    if(!response.ok)throw new Error((await response.json()).error||'无法分段录音');
    const reader=response.body.getReader(),decoder=new TextDecoder();let text='';
    const handleLine=async(line)=>{if(!line)return;const s=JSON.parse(line);if(s.error)throw new Error(s.error);if(!s.data||s.data.length>1500000)throw new Error('音频分段无效');const key=`recording-${id}-${run}-${sequence++}`,blob=new Blob([Uint8Array.from(atob(s.data),c=>c.charCodeAt(0))],{type:'audio/wav'});if(!(await getRecording(id))?.segments.some(x=>x.key===key))await appendAudio(id,{key,blob,start:s.start,seconds:s.seconds});};
    while(true){const {value,done}=await reader.read();if(done){text+=decoder.decode();break;}text+=decoder.decode(value,{stream:true});let newline;
      while((newline=text.indexOf('\n'))>=0){const line=text.slice(0,newline);text=text.slice(newline+1);await handleLine(line);}
      if(text.length>2000000)throw new Error('本地服务返回的数据过大');
    }
    if(text.trim())await handleLine(text.trim());
    if(!sequence)throw new Error('文件中没有可读取的声音');
    await updateRecording(id,r=>({...r,importComplete:true}));
  }finally{await updateRecording(id,r=>({...r,importing:false}));}
  }finally{activeImports.delete(id);}
}
export function pauseSpeakers(id){stopped.add(id);return updateRecording(id,r=>({...r,speakerStatus:'已暂停，可继续',autoSpeakers:false}));}
export async function analyzeRecording(id,{resume=false}={}){
  const generation=cacheGeneration;
  if(resume){stopped.delete(id);await updateRecording(id,r=>({...r,autoSpeakers:true,speakerError:''}));}
  if(generation!==cacheGeneration)return;
  if(running.has(id)||stopped.has(id))return;running.add(id);
  try{
    await speakerHealth();
    let busyRetries=0;
    while(generation===cacheGeneration&&!stopped.has(id)){
      const record=await getRecording(id), seg=record?.segments.find(s=>!record.done.includes(s.key));if(!seg)break;
      await updateRecording(id,r=>({...r,speakerStatus:`后台区分说话人 · ${r.done.length}/${r.segments.length}`,speakerError:''}));
      const audio=await db.get('audio',seg.key);if(!audio?.blob)throw new Error('录音片段缺失，请恢复完整备份');
      const response=await fetch(SPEAKER_URL+'/diarize',{method:'POST',headers:{'Content-Type':'audio/wav','X-LectureLoop':'1'},body:audio.blob,signal:AbortSignal.timeout(120000)});
      const result=await response.json();if(generation!==cacheGeneration||removed.has(id)||stopped.has(id))return;
      if(response.status===429&&busyRetries<3){busyRetries++;await new Promise(res=>setTimeout(res,1000*busyRetries));continue;}
      busyRetries=0;
      if(!response.ok)throw new Error(result.error||'本地分析失败');
      if(!Array.isArray(result.segments)||!Array.isArray(result.speakers))throw new Error('本地说话人结果无效');
      await updateRecording(id,r=>{if(r.done.includes(seg.key))return r;const matched=matchSpeakers(r.profiles,result.speakers,.58,r.aliases);
        const intervals=result.segments.filter(s=>matched.mapping[s.speaker]&&Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&s.end>s.start&&s.end<=seg.seconds+.2).map(s=>({start:seg.start+s.start*seg.rate,end:Math.min(seg.end,seg.start+s.end*seg.rate),speaker:matched.mapping[s.speaker],key:seg.key}));
        return {...r,profiles:matched.profiles,intervals:[...r.intervals,...intervals],done:[...r.done,seg.key],speakerStatus:'说话人已更新',speakerError:''};});
    }
  }catch(e){if(generation!==cacheGeneration||removed.has(id))return;stopped.add(id);await updateRecording(id,r=>({...r,speakerStatus:'说话人待处理',speakerError:e.name==='TypeError'?'启动本地说话人服务后点“继续识别”。字幕和录音不受影响。':e.message})).catch(()=>{});}
  finally{if(generation===cacheGeneration)running.delete(id);}
}
export async function removeRecording(id){if(!id)return;removed.add(id);stopped.add(id);const r=await getRecording(id);for(const s of r?.segments||[])await db.del('audio',s.key);await db.del('kv',PREFIX+id);notify(id,null);}
