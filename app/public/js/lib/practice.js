import { wordFavorite, upsertWord } from './reading.js';
import { useState, useEffect } from '../h.js';
import { db } from '../db.js';
import { getState, getCues, toast } from '../store.js';
import { getRecording,removeRecording,importRecordingFile } from './recordings.js';
import { readAudioDuration } from './importers.js';
import { cueKey, cueSpeakers } from './recording-core.js';
import { uid } from './util.js';
import { byok } from './byok.js';
import { aiPractice, aiIdentity, aiSelection } from './api.js';
import { runLongTask } from './long-task.js';
import { parseConversation, practiceMetrics } from './practice-core.js';
import { PracticeRecorder } from './practice-recorder.js';
import { claimRecording, releaseRecording } from './recording-lock.js';
const PREFIX='practice:session:';
let state={loaded:false,sessions:[],session:null,phase:'idle',elapsed:0,interim:'',error:'',asr:null,job:null};
const subs=new Set();
const emit=(p)=>{state={...state,...p};subs.forEach(f=>f(state));};
export const practiceState=()=>state;
export function usePractice(){const [s,set]=useState(state);useEffect(()=>{subs.add(set);set(state);return()=>subs.delete(set);},[]);return s;}
let writes=Promise.resolve(), recorder=null, timer=null, ctl=null, wake=null;
const save=()=>{if(!state.session)return writes;const s=structuredClone(state.session);s.updatedAt=Date.now();emit({sessions:[s,...state.sessions.filter(x=>x.id!==s.id)]});writes=writes.catch(()=>{}).then(()=>db.put('kv',{key:PREFIX+s.id,value:s})).catch(e=>{emit({error:'保存失败：'+e.message});throw e;});return writes;};
const patch=(p)=>{emit({session:{...state.session,...p}});return save();};
const idle=()=>{if(['recording','paused','starting','saving'].includes(state.phase))throw new Error('请先结束并保存当前录制');};
const dropReport=()=>{ctl?.abort();ctl=null;emit({job:null});};
async function restoreAudioDuration(s){if(!s?.recordingId)return s;const r=await getRecording(s.recordingId),duration=r?.segments.reduce((end,x)=>Math.max(end,x.end),s.duration||0)||s.duration||0;return duration>s.duration?{...s,duration}:s;}
const PRACTICE_LANGS = new Set(['en', 'fr', 'zh', 'de', 'es', 'ja', 'ko']);
const normalizePracticeLang = (lang, cues = []) => {
  if (PRACTICE_LANGS.has(lang)) return lang;
  if (lang === 'en-fr') return 'en';
  const detected = cues.find((c) => PRACTICE_LANGS.has(c?.language))?.language;
  return detected || 'en';
};
export const practice={
 async load(force = false){if(state.loaded&&!force)return;const sessions=(await db.all('kv')).filter(r=>r.key.startsWith(PREFIX)).map(r=>r.value).filter(s=>s?.id&&Array.isArray(s.turns)).sort((a,b)=>(b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt));for(let i=0;i<sessions.length;i++)sessions[i]=await restoreAudioDuration(sessions[i]);const session=sessions[0]||null;const job=session?.job?.state==='running'?{...session.job,state:'paused',message:'上次分析已中断，可以从已完成分段继续'}:session?.job||null;emit({sessions,session,job,elapsed:session?.duration||0,loaded:true});},
 async reload(){dropReport();clearInterval(timer);if(recorder){await recorder.cleanup().catch(()=>{});recorder=null;releaseRecording('practice');}emit({loaded:false,sessions:[],session:null,phase:'idle',elapsed:0,interim:'',error:'',asr:null,job:null});await this.load(true);},
 async moveSeries(id, seriesId){if(state.session?.id===id){await patch({seriesId});return;}const row=await db.update('kv',PREFIX+id,r=>r?{...r,value:{...r.value,seriesId,updatedAt:Date.now()}}:r);if(row?.value)emit({sessions:[row.value,...state.sessions.filter(x=>x.id!==id)]});},
 async source(kind,id,from=0,to=39){
   if(kind==='watch'){const e=(await db.get('kv','watch:episode:'+id))?.value;if(!e)throw new Error('视频资料不存在');const cues=e.cues.filter(c=>e.seen?.[c.id]).slice(from,to+1);if(!cues.length)throw new Error('请先播放并保存一些台词，再创建口语练习');return {id:'watch:'+id,kind,title:e.title,language:normalizePracticeLang(e.language,cues),cues:cues.map(c=>({text:c.text,start:c.start,end:c.end})),sourceId:id};}
   const e=getState().lessons.find(l=>l.id===id);if(!e)throw new Error('课时不存在');const cues=(await getCues(id)).slice(from,to+1);return {id:'lesson:'+id,kind:'lesson',title:e.title,language:normalizePracticeLang(e.srcLang,cues),cues:cues.map(c=>({text:c.text,start:c.start,end:c.end})),sourceId:id};
 },
 async create(input={}){idle();dropReport();recorder?.asr?.close();const s={id:uid('p_'),recordingId:uid('r_'),title:input.title||'口语练习',material:input.material||null,targets:input.targets||[],goal:input.goal||'',language:normalizePracticeLang(input.language||input.material?.language||'en',input.material?.cues),level:input.level||'B1',minutes:input.minutes||15,turns:[],audioKeys:[],duration:0,createdAt:Date.now(),report:null};emit({session:s,phase:'idle',elapsed:0,error:'',asr:null,job:null});await save();return s;},
 async select(s){idle();dropReport();recorder?.asr?.close();await writes.catch(()=>{});s=await restoreAudioDuration(s);emit({session:s,phase:'idle',elapsed:s.duration||0,error:'',asr:null,job:s.job||null});},
 async update(p){if('turns'in p||'targets'in p||'goal'in p||'language'in p){dropReport();p={...p,report:null,job:null};}await patch(p);},
 async saveWord(word,cue,gloss){await patch({favorites:upsertWord(state.session?.favorites,wordFavorite(word,cue,gloss))});},
 async favorite(item){const favorites=state.session?.favorites||[];const found=favorites.some(x=>x.id===item.id);await patch({favorites:found?favorites.filter(x=>x.id!==item.id):[...favorites,{...item,savedAt:Date.now()}]});toast(found?'已取消收藏':'已收藏表达');},
 async prepareSpeakers(){const s=state.session;if(!s?.audioKeys?.length)return;const recordingId=s.recordingId||uid('r_');if(!s.recordingId)await patch({recordingId});await importRecordingFile(recordingId,await this.audio());},
 async importAudio(file){idle();if(!state.session)await this.create();if(state.session.audioKeys.length||state.session.duration>0)throw new Error('当前练习已有录音，请新建一次练习后导入');const id=state.session.id,recordingId=state.session.recordingId||uid('r_'),key=`practice-${id}-import`;const duration=await readAudioDuration(file);await db.put('audio',{lessonId:key,blob:file,mime:file.type});await patch({recordingId,audioKeys:[key],duration,mime:file.type});try{await importRecordingFile(recordingId,file);}catch(error){emit({error:'录音已保存。启动本地服务后可以继续分析说话人：'+error.message});}},
 async import(text,role='unknown'){idle();const turns=parseConversation(text,role);if(!state.session)await this.create();dropReport();await patch({turns,report:null,job:null});return turns.length;},
 addTurn(c){if(!state.session)return;const turns=[...state.session.turns];let index=-1;if(c.replace){for(let i=turns.length-1;i>=0;i--)if(turns[i].role===c.role&&Math.abs((turns[i].start||0)-c.start)<3){index=i;break;}}
   const turn={...c,id:index>=0?turns[index].id:uid('t_'),role:c.role,text:c.text,start:c.start,end:c.end};if(index>=0)turns[index]=turn;else turns.push(turn);turns.sort((a,b)=>(a.start||0)-(b.start||0));patch({turns,report:null}).catch(()=>{});emit({interim:''});
 },
 async start({mode='solo',transcribe=true}={}){idle();if(!state.session)throw new Error('请先创建练习');if(state.session.audioKeys.length||state.session.turns.length||state.session.duration>0||(await getRecording(state.session.recordingId))?.segments.length)throw new Error('已有记录的练习不会被覆盖，请新建一次练习录制');if(mode==='online'&&transcribe&&!byok.get('groq')?.key)throw new Error('在线双人转写需要 Groq 密钥。请先配置，或关闭实时转写、只录制后导入聊天文字。');
   claimRecording('practice');dropReport();emit({phase:'starting',error:'',elapsed:0});const id=state.session.id;
   recorder=new PracticeRecorder({recordingId:state.session.recordingId,mode,transcribe,language:state.session.language,asrConfig:()=>({key:byok.get('groq')?.key,language:state.session.language,model:getState().settings.whisperModel}),onTurn:c=>{if(state.session?.id===id)this.addTurn(c);},
    onAudio:async(blob,seq)=>{const key=`practice-${id}-${String(seq).padStart(6,'0')}`;await db.put('audio',{lessonId:key,blob,mime:blob.type});if(state.session?.id===id)await patch({audioKeys:[...state.session.audioKeys,key],duration:recorder.elapsed()});},
    onStatus:p=>{if(state.session?.id===id)emit(p);}});
   try{await recorder.start();await patch({recordingMode:mode});timer=setInterval(()=>emit({elapsed:recorder.elapsed()}),500);try{wake=await navigator.wakeLock?.request('screen');}catch{}}catch(e){await recorder.cleanup();releaseRecording('practice');emit({phase:'idle',error:e.message});throw e;}
 },
 pause(){recorder?.pause();},resume(){recorder?.resume();},retry(){recorder?.retry();},
 async stop(){if(!recorder||state.phase==='saving')return;emit({phase:'saving'});clearInterval(timer);try{const result=await recorder.stop();await patch({duration:result.duration,mime:result.mime});emit({phase:'idle',elapsed:result.duration,interim:'',...(result.pending?{error:'录音已保存；部分对方转写仍在等待或已暂停，可重试。'}:{})});toast('练习录音与对话已保存');}catch(e){emit({phase:'idle',error:'录制已结束，请检查已保存的片段：'+e.message});throw e;}finally{await recorder.cleanup();await wake?.release().catch(()=>{});wake=null;releaseRecording('practice');}},
 async audio(s=state.session){const rows=await Promise.all((s.audioKeys||[]).map(k=>db.get('audio',k)));if(rows.some(r=>!r?.blob))throw new Error('部分录音片段缺失，请从完整备份恢复');return new Blob(rows.map(r=>r.blob),{type:s.mime||rows[0]?.mime||'audio/webm'});},
 async applySpeakerRoles(){const s=state.session;if(!s?.recordingId)return;const r=await getRecording(s.recordingId);if(!r)return;let changed=false;const turns=s.turns.map(t=>{if(t.roleLocked)return t;const manual=r.overrides?.[cueKey(t)];const ids=cueSpeakers(r,t),role=manual===''?'unknown':ids.length===1?r.roles?.[ids[0]]:null;if(role&&role!==t.role){changed=true;return {...t,role};}return t;});if(changed)await this.update({turns});},
 async report({ force = false } = {}){idle();await this.applySpeakerRoles();const s=state.session;if(!s||!practiceMetrics(s).selfTurns)throw new Error('请先标记至少一句“我”的发言，报告不会把对方或未标记的内容算成你的表现');ctl?.abort();const ac=new AbortController();ctl=ac;const selection=aiSelection();
   const generation=(s.reportGeneration||0)+(force?1:0);
   if(force)await patch({reportGeneration:generation});
   const cues=s.turns.flatMap((t,i)=>Array.from(t.text.matchAll(/[\s\S]{1,1400}/gu),m=>({i,t:`${t.role.toUpperCase()}|${m[0]}`})));
   emit({error:'',job:{state:'running',done:0,total:1}});
   try{const r=await runLongTask('practice',{cues,language:s.language,goal:s.goal,targets:s.targets},{jobId:'practice-'+s.id,generation,identity:aiIdentity(selection)+'|practice-v2',signal:ac.signal,maxChars:3500,runChunk:(p,o)=>p.cues.some(c=>c.t.startsWith('SELF|'))?aiPractice(p,{...o,selection}):Promise.resolve({model:'skipped',report:{summary:'',feedback:[],nextSteps:[]}}),cache:{get:async k=>(await db.get('kv',k))?.value,put:(key,value)=>db.put('kv',{key,value})},onProgress:async job=>{if(state.session?.id===s.id&&ctl===ac){emit({job});await patch({job});}}});
     if(ac.signal.aborted||state.session?.id!==s.id)return;await patch({reportGeneration:generation,report:{...r.report,model:r.model,createdAt:Date.now(),metrics:practiceMetrics(s)},job:{...state.job,state:'done'}});return r.report;
   }catch(e){if(state.session?.id===s.id&&ctl===ac)emit({error:e.message});throw e;}finally{if(ctl===ac)ctl=null;}
 },
 pauseReport(){ctl?.abort();},
 async remove(id){idle();dropReport();await writes.catch(()=>{});const s=(await db.get('kv',PREFIX+id))?.value||state.sessions.find(x=>x.id===id);await removeRecording(s?.recordingId);for(const key of s?.audioKeys||[])await db.del('audio',key);await db.del('kv',PREFIX+id);emit({sessions:state.sessions.filter(x=>x.id!==id),...(state.session?.id===id?{session:null,job:null}:{})});},
};
if(typeof window!=='undefined')window.addEventListener('beforeunload',event=>{if(['recording','paused','saving','starting'].includes(state.phase)){event.preventDefault();event.returnValue='';}});
