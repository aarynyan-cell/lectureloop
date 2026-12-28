import { replayTarget, replayTick } from './review-playback.js';
import { wordFavorite, upsertWord } from './reading.js';
import { useState, useEffect } from '../h.js';
import { db } from '../db.js';
import { toast, getState, navigate } from '../store.js';
import { Player } from './player.js';
import { LiveSession } from './asr.js';
import { appendAudio, getRecording, removeRecording, importRecordingFile, subscribeRecording } from './recordings.js';
import { cueSpeakers } from './recording-core.js';
import { claimRecording, releaseRecording } from './recording-lock.js';
import { uid } from './util.js';
import { byok } from './byok.js';
import { aiWatch } from './api.js';
import { LiveQueue } from './live-queue.js';
import { WatchASR } from './watch-asr.js';
import { needsWatchTranslation } from './watch-translation.js';
import { lookupGloss } from './gloss.js';
import { OVERLAY_DEFAULTS, overlaySettings, captionWindow, overlayWord } from './watch-overlay.js';
import { reprocessRecording } from './watch-reprocess.js';
import { parseSubtitles, activeCues, mediaStart, mediaEnd, safeContext, mergeTimedCues, cleanText, mergeRanges, rangeCovered } from './watch-core.js';
const KEY = 'watch:episode:';
let state = { loaded: false, episodes: [], episode: null, connected: false, disconnecting: false, capture: false, captureInfo: null, liveSince: 0, player: { time: 0, duration: 0, paused: true, rate: 1 }, error: '', saveError: '', translationError: '', translationStatus: '', pending: 0, asr: {}, explaining: null };
const subs = new Set();
const emit = (p = {}) => { state = { ...state, ...p }; subs.forEach((f) => f(state)); };
export const watchState = () => state;
export function useWatch() { const [s, set] = useState(state); useEffect(() => { subs.add(set); set(state); return () => subs.delete(set); }, []); return s; }
let port, trQueue, asrQueue, explainCtl, persistTimer, persistChain = Promise.resolve(), lastPersist = 0, token = '', connecting = false;
let archiveWrites=Promise.resolve(), speakerRecord=null, stopSpeakerSubscription=null;
let replay = null, lastLocalTime = 0;
let needsSave = false, localPlayer=null, micSession=null, micTimer=null;
let captionCenter = -Infinity, lastPlayerEmit = 0, overlayLookup;
let reprocessCtl, asrGeneration = 0;
const revisions = new Map(), conflicts = new Set(), skippedTranslations = new Set();
const send = (m) => { try { port?.postMessage(m); } catch { emit({ connected: false, error: '扩展连接已断开，请重新连接' }); } };
function persist(immediate = false) {
  if (!needsSave || !state.episode || conflicts.has(state.episode.id)) return;
  clearTimeout(persistTimer);
  const write = () => {
    if (!needsSave || !state.episode || conflicts.has(state.episode.id)) return;
    const e = structuredClone(state.episode); needsSave = false; lastPersist = Date.now();
    persistChain = persistChain.catch(() => {}).then(async () => {
      if (conflicts.has(e.id)) return;
      await db.update('kv', KEY + e.id, current => {
        const expected = revisions.get(e.id) || 0;
        if ((current?.value?.updatedAt || 0) !== expected) {
          conflicts.add(e.id);
          throw new Error('其他标签页已保存更新的资料，本页已停止写入，避免覆盖。请回到最新工作区继续。');
        }
        e.updatedAt = Math.max(Date.now(), expected + 1);
        return { key: KEY + e.id, value: e };
      });
      revisions.set(e.id, e.updatedAt);
      emit({ episodes: [e, ...state.episodes.filter(x => x.id !== e.id)], ...(state.episode?.id === e.id ? { episode: { ...state.episode, updatedAt: e.updatedAt }, saveError: '' } : {}) });
    }).catch(err => {
      if (!conflicts.has(e.id) && state.episode?.id === e.id) needsSave = true;
      if (state.episode?.id === e.id) { send({ type: 'STOP_CAPTURE' }); emit({ capture: false, captureInfo: null, saveError: err.message, error: '保存失败，已停止采集：' + err.message }); }
    });
  };
  if (immediate) write(); else persistTimer = setTimeout(write, 700);
}
function change(p, immediate = false) { if (!state.episode) return; needsSave = true; emit({ episode: { ...state.episode, ...p } }); persist(immediate); }
function captions() {
  const e = state.episode; if (!e || !port) return;
  captionCenter = state.player.time;
  const visible = captionWindow(e.cues, captionCenter, c=>mediaStart(c,e), c=>mediaEnd(c,e));
  const favorites = new Set(e.favorites.map(c=>c.id));
  // Only the user's selected video tab receives subtitle text; keys and AI prompts never leave the workspace via this bridge.
  send({ type: 'CAPTIONS', ...OVERLAY_DEFAULTS, ...overlaySettings(e), autoPause: e.autoPause, blind: e.blind, live: !!(state.capture || state.asr.pending || state.asr.running), since: state.liveSince, cues: visible.map((c) => ({ id: c.id, start: mediaStart(c, e), end: mediaEnd(c, e), source: c.source, language:c.language, text: c.text, favorite:favorites.has(c.id), speaker:cueSpeakers(speakerRecord,{...c,start:mediaStart(c,e),end:mediaEnd(c,e)}).map(id=>speakerRecord?.profiles.find(p=>p.id===id)?.name||id).join(' / '), translation: c.tr?.[e.target] || '' })) });
}
async function subscribeSpeakers(id){stopSpeakerSubscription?.();speakerRecord=null;if(!id)return;stopSpeakerSubscription=subscribeRecording(id,r=>{speakerRecord=r;localPlayer?.updateRecording(r);captions();});speakerRecord=await getRecording(id);}
function queues({ keepASR = false } = {}) {
  trQueue?.close(); if (!keepASR) asrQueue?.close(); explainCtl?.abort();
  skippedTranslations.clear();
  emit({ translationStatus: '', pending: 0 });
  const episodeId = state.episode.id;
  trQueue = new LiveQueue({ batchMs: 1200, maxLines: 4, maxChars: 1000, text: (id) => state.episode?.cues.find((c) => c.id === id)?.text || '',
    onError: (e) => emit({ translationError: e.message, translationStatus: '' }), onChange: (pending) => emit({ pending, ...(!pending ? { translationStatus: '' } : {}) }),
    process: async (ids, signal) => {
      const e = state.episode; if (e?.id !== episodeId) return;
      const selected = ids.map((id) => e.cues.find((c) => c.id === id)).filter((c) => c && e.seen[c.id] && !skippedTranslations.has(c.id) && needsWatchTranslation(c, e.target));
      const languages = new Set(selected.map(c=>c.language).filter(Boolean));
      const source = languages.size === 1 ? [...languages][0] : e.language === 'en-fr' ? 'en' : e.language;
      if (!selected.length || e.target === source) return;
      const items = selected.map((c, i) => ({ i, t: c.text }));
      // Context precedes the earliest item; no title, URL, full script, or skipped scenes.
      const context = safeContext(e, selected[0]);
      const apply = (r) => {
        if (signal.aborted || state.episode?.id !== episodeId || state.episode.target !== e.target) return;
        const map = new Map(r.translations.map((t) => [selected[t.i]?.id, t.t]));
        if (!map.size) return;
        change({ cues: state.episode.cues.map((c) => map.has(c.id) ? { ...c, tr: { ...c.tr, [e.target]: map.get(c.id) } } : c) }); captions();
      };
      const r = await aiWatch({ mode: 'translate', items, context, source, target: e.target, accent: e.language === 'en-fr' ? 'fr' : '' }, { signal, onPartial: apply, onStatus: s => { if (!signal.aborted && state.episode?.id === episodeId) emit({ translationStatus: s.stage === 'waiting' ? s.message : '正在生成译文' }); } });
      apply(r);
      // Do not permanently stall the rest of the video on an untranslatable/brand-name cue.
      if (r.missing?.length) {
        const missingIds = r.missing.map((idx) => selected[idx]?.id).filter(Boolean);
        missingIds.forEach((id) => skippedTranslations.add(id));
        emit({ translationError: `${missingIds.length} 句未能译好，已跳过继续翻译后续台词；可点“重试翻译”补译。` });
      }
    },
  });
  if (keepASR) return;
  const generation = ++asrGeneration;
  asrQueue = new WatchASR({ config: () => ({ key: byok.get('groq')?.key, model: getState().settings.whisperModel, language: state.episode.language }),
    covered: (j) => rangeCovered(state.episode?.transcribed || [], j.start, j.start + j.seconds * j.rate),
    onPause: (error) => { if(generation!==asrGeneration)return; send({ type: 'STOP_CAPTURE' }); emit({ capture: false, error: `音频转写已暂停：${error}。未完成的段落保留，可重试；继续采集需在扩展中重新开启。` }); },
    onStatus: (asr) => { if(generation!==asrGeneration)return; emit({ asr }); captions(); }, onCues: async (cues, job) => {
      if (generation!==asrGeneration || state.episode?.id !== episodeId) return;
      const e = state.episode, merged = mergeTimedCues(e.cues, cues);
      const prevIds = new Set(e.cues.map((c) => c.id));
      const added = merged.filter((c) => !prevIds.has(c.id));
      const seen = { ...e.seen }; added.forEach((c) => { seen[c.id] = true; });
      change({ cues: merged, seen, transcribed: mergeRanges([...(e.transcribed || []), [job.start, job.start + job.seconds * job.rate]]) }); captions();
      if (e.autoTranslate) added.forEach((c) => trQueue.add(c.id));
    },
  });
}
export const watch = {
  async load(force = false) {
    if (state.loaded && !force) return;
    const episodes = (await db.all('kv')).filter((r) => r.key.startsWith(KEY)).map((r) => r.value).filter((e) => e?.id && Array.isArray(e.cues)).sort((a, b) => b.updatedAt - a.updatedAt);
    emit({ loaded: true, episodes });
  },
  async reload() {
    replay = null; lastLocalTime = 0;
    if (micSession) await this.stopMic().catch(() => {});
    try { port?.disconnect(); } catch {} port = null;
    localPlayer?.dispose(); localPlayer = null;
    trQueue?.close(); asrQueue?.close(); explainCtl?.abort();
    stopSpeakerSubscription?.(); stopSpeakerSubscription = null; speakerRecord = null;
    clearTimeout(persistTimer); needsSave = false; revisions.clear(); conflicts.clear(); skippedTranslations.clear(); token = '';
    emit({ loaded: false, episode: null, connected: false, disconnecting: false, capture: false, microphone: false, localReady: false, captureInfo: null, replayCueId: null, error: '', saveError: '', translationError: '', translationStatus: '', pending: 0, asr: {}, explaining: null });
    await this.load(true);
  },
  async create({ title = '未命名视频', url = '' } = {}) {
    const e = { id: uid('w_'), recordingId:uid('r_'), title, url, language: 'auto', target: 'zh', cues: [], seen: {}, favorites: [], offset: 0, position: 0, autoTranslate: true, autoPause: false, blind: false, createdAt: Date.now(), updatedAt: Date.now() };
    await this.select(e, { fresh: true }); return state.episode;
  },
  async select(e, { fresh = false, allowConnected = false } = {}) {
    if(reprocessCtl)throw new Error('请先暂停重新听写');
    if(micSession)throw new Error('请先结束录制');
    if(!allowConnected&&state.connected&&(state.capture||state.disconnecting))throw new Error('请先结束当前视频采集，再切换素材');
    replay=null; lastLocalTime=0; emit({replayCueId:null});
    localPlayer?.dispose();localPlayer=null;
    persist(true); await persistChain;
    const stored = await db.get('kv', KEY + e.id);
    if (!fresh) e = stored?.value || e;
    needsSave = fresh; revisions.set(e.id, stored?.value?.updatedAt || 0); conflicts.delete(e.id);
    emit({ episode: e, liveSince: e.position || 0, captureInfo: null, player: { time: e.position || 0, duration: e.duration || 0, paused: true, rate: 1 }, error: '', saveError: '', translationError: '', translationStatus: '', pending: 0, asr: {}, explaining: null });
    await subscribeSpeakers(e.recordingId);
    queues(); persist(true); captions();
    if (e.autoTranslate) for (const c of e.cues) if (e.seen[c.id] && needsWatchTranslation(c, e.target)) trQueue.add(c.id);
    await persistChain;
    if(!state.connected) await this.prepareLocal();
  },
  async moveSeries(id, seriesId) {
    if (state.episode?.id === id) { change({ seriesId }, true); await this.flush(); return; }
    const row = await db.update('kv', KEY + id, r => r ? { ...r, value: { ...r.value, seriesId, updatedAt: Math.max(Date.now(), (r.value?.updatedAt || 0) + 1) } } : r);
    if (row?.value) {
      revisions.set(id, row.value.updatedAt);
      emit({ episodes: [row.value, ...state.episodes.filter(x => x.id !== id)] });
    }
  },
  async attachDraft(id) {
    if (!state.connected || !state.episode?.url) throw new Error('请先连接视频');
    const draft = state.episodes.find(x => x.id === id && !x.url);
    if (!draft) throw new Error('字幕资料不存在，或已经绑定其他视频');
    const prev = state.episode;
    const player = state.player, url = prev.url;
    await this.select({ ...draft, url, recordingId: prev.recordingId || draft.recordingId }, { fresh: true, allowConnected: true });
    if (prev && prev.id !== draft.id && !prev.cues.length && !prev.favorites.length && !(prev.wordFavorites?.length)) {
      await db.del('kv', KEY + prev.id);
      emit({ episodes: state.episodes.filter(x => x.id !== prev.id) });
    }
    emit({player}); this.player(player); captions();
  },
  async connect(extension, session) {
    if (connecting || (token === session && state.connected)) return;
    if (!/^[a-p]{32}$/.test(extension || '') || !session) return;
    if (!globalThis.chrome?.runtime?.connect) { emit({ error: '请使用安装了 LectureLoop 扩展的桌面 Chrome / Edge 打开此工作区' }); return; }
    connecting = true; await this.load(); token = session;
    try {
      port?.disconnect();
      const p = chrome.runtime.connect(extension, { name: 'lectureloop-watch-v1' }); port = p;
      let messageChain = Promise.resolve();
      const finishConnection = async (error) => {
        if (p !== port) return;
        // Received audio must reach IndexedDB before the bridge and local player change.
        await archiveWrites;
        port = null; token = '';
        emit({ connected: false, disconnecting: false, capture: false, captureInfo: null, ...(error ? { error } : {}) });
        persist(true); await persistChain;
        await this.prepareLocal();
      };
      p.onMessage.addListener((m) => { messageChain = messageChain.then(async () => {
        if (p !== port) return;
        if (m.type === 'CONNECTED') {
          emit({connected:false,capture:false});
          try {
            const e = state.episodes.find((x) => x.url === m.url);
            if (e) await this.select(e); else await this.create({ title: m.title, url: m.url });
            if(['auto','en','fr','en-fr'].includes(m.language))this.update({language:m.language});
          } catch (err) {
            try { p.disconnect(); } catch {}
            if (port === p) port = null;
            emit({ connected: false, capture: false, error: err.message });
            return;
          }
          localPlayer?.dispose();localPlayer=null;emit({ connected: true, disconnecting:false, localReady:false, capture: !!m.capture, error: '' }); captions();
          if (m.capture && !byok.get('groq')?.key) emit({error:'声音正在本机保存；自动听写需要 Groq 密钥，也可导入字幕。'});
        }
        if (m.type === 'PLAYER' && state.episode) this.player(m);
        if (m.type === 'AUDIO' && state.connected) { emit({ capture: true }); if(byok.get('groq')?.key)asrQueue?.add(m); }
        if(m.type==='RECORD_AUDIO' && state.connected && state.episode){
          let id=state.episode.recordingId;if(!id){id=uid('r_');change({recordingId:id},true);await subscribeSpeakers(id);}if(typeof m.data!=='string'||m.data.length>1500000)throw new Error('录音片段过大');
          archiveWrites=archiveWrites.then(async()=>{await appendAudio(id,{key:`recording-${id}-${m.id}`,blob:new Blob([Uint8Array.from(atob(m.data),c=>c.charCodeAt(0))],{type:'audio/wav'}),start:m.start,seconds:m.seconds,rate:m.rate});send({type:'RECORD_SAVED',id:m.id});}).catch(error=>{send({type:'STOP_CAPTURE'});emit({capture:false,error:'录音保存失败，已停止采集：'+error.message});});
        }
        if (m.type === 'CAPTURE_STATUS' && state.connected) emit({ captureInfo: { level: Number(m.level) || 0, buffered: Number(m.buffered) || 0 } });
        if (m.type === 'CAPTURE_STARTED' && state.connected) emit({capture:true});
        if (m.type === 'CAPTURE_STOPPED') { emit({ capture: false, captureInfo: null }); captions(); }
        if (m.type === 'ERROR') emit({ error: m.error });
        if (m.type === 'DISCONNECTED') await finishConnection();
        if (m.type === 'FAVORITE' && state.episode) { const c = m.cueId ? state.episode.cues.find(c => c.id === m.cueId && state.episode.seen[c.id]) : activeCues(state.episode, state.player.time)[0]; if (c) this.favorite(c); }
        if (m.type === 'OVERLAY_SETTINGS' && state.episode) this.update(overlaySettings(m.settings));
        if (['LOOKUP_WORD','FAVORITE_WORD'].includes(m.type) && state.episode) void this.overlayAction(m);
      }).catch((e) => emit({ error: e.message })); });
      p.onDisconnect.addListener(() => {
        const error = chrome.runtime.lastError?.message;
        // Chrome may deliver this event while earlier onMessage handlers await storage.
        messageChain = messageChain.then(() => finishConnection(error ? '连接失效，请回到视频标签页，通过扩展重新连接。' : '')).catch(e => emit({error:e.message}));
      });
      p.postMessage({ type: 'HELLO', session });
    } catch (e) { emit({ error: e.message }); }
    finally { connecting = false; }
  },
  player(p) {
    if (!Number.isFinite(p.time) || p.time < 0) return;
    if (p.advertising) { if (!state.player.advertising) emit({player:{...state.player,paused:true,advertising:true}}); return; }
    const now = performance.now(), old = state.player;
    if (!replay && now-lastPlayerEmit<80 && Math.abs(p.time-old.time)<.08 && p.paused===old.paused && p.rate===old.rate && p.seeking===old.seeking && p.duration===old.duration && !p.native?.length && !old.advertising) return;
    lastPlayerEmit=now;
    const review = replayTick(replay, p); p = review.player;
    if(review.clear){replay=null;emit({replayCueId:null});}
    if(review.seek != null){if(state.connected)send({type:'COMMAND',command:'seek',value:review.seek});else localPlayer?.seek(review.seek);}
    let e = state.episode, cues = e.cues;
    // Offline local playback auto-pause at sentence end (mirrors extension content.js).
    if (!state.connected && localPlayer && e.autoPause && !p.paused && !replay && p.time > lastLocalTime && p.time - lastLocalTime < 1.5 && cues.some((c) => mediaEnd(c, e) > lastLocalTime && mediaEnd(c, e) <= p.time)) {
      localPlayer.pause();
      p = { ...p, paused: true };
    }
    if (!state.connected) lastLocalTime = p.time;
    if (!e.imported && !state.capture && !state.asr.running && !state.asr.pending && Array.isArray(p.native) && p.native.length) {
      const source = e.language === 'en-fr' ? 'en' : e.language;
      const incoming = p.native.filter(c=>source==='auto'||c.language?.split('-')[0]===source).map((c) => ({ ...c, text: cleanText(c.text), id: `n-${c.start}-${c.end}`, source: 'native' }));
      cues = mergeTimedCues(cues, incoming);
    }
    let seen = e.seen; const active = activeCues({ ...e, cues }, p.time);
    let dirty = cues.length !== e.cues.length;
    const unplayedOrigin = p.paused && !p.seeking && p.time === 0 && !Object.keys(e.seen).length;
    if (!unplayedOrigin) {
      for (const c of active) { if (!seen[c.id]) {dirty=true;if(seen===e.seen)seen={...seen};seen[c.id]=true;} if (e.autoTranslate && needsWatchTranslation(c, e.target)) trQueue?.add(c.id); }
    }
    const jumped = p.seeking || p.time < state.player.time - .5 || Math.abs(p.time - state.player.time) > 3 * (p.rate || 1);
    if (dirty || p.time !== e.position || p.duration !== e.duration) needsSave = true;
    emit({ player: p, ...(jumped ? { liveSince: p.time } : {}), episode: { ...e, cues, seen, position: p.time, duration: p.duration }, ...(p.missing ? { error: '没有找到播放器，请回到视频页重新连接' } : {}) });
    if (Date.now() - lastPersist > 5000) persist(true); else if (dirty) persist();
    if (jumped || cues !== e.cues || Math.abs(p.time-captionCenter)>30) captions();
  },
  update(p) {
    change(p);
    if('language' in p)asrQueue?.setLanguage(p.language);
    if ('target' in p || 'autoTranslate' in p || 'language' in p) {
      queues({ keepASR: true }); emit({ pending: 0, translationError: '' });
      if (state.episode.autoTranslate) for (const c of state.episode.cues) if (state.episode.seen[c.id] && needsWatchTranslation(c, state.episode.target)) trQueue.add(c.id);
    }
    captions();
  },
  command(command, args = {}) {
    if(command==='play'||command==='seek'){replay=null;emit({replayCueId:null});}
    if(state.connected){send({type:'COMMAND',command,...args,...(command==='seek'?{value:args.time??args.value??0}:{})});return;}
    if(!localPlayer)return;
    if(command==='play'){localPlayer.clearLoop();localPlayer.play();}if(command==='pause')localPlayer.pause();if(command==='seek'){const t=Math.max(0,args.time??args.value??0);lastLocalTime=t;localPlayer.seek(t);}if(command==='rate')localPlayer.setRate(args.value);
    if(command==='replay')localPlayer.playRange(args.start,args.end,{count:1});
  },
  async prepareLocal(){
    await archiveWrites;
    const e=state.episode;if(!e||state.connected||micSession)return;
    localPlayer?.dispose();localPlayer=null;
    const recording=await getRecording(e.recordingId);const audio=e.audioKey?await db.get('audio',e.audioKey):null;
    if(state.episode?.id!==e.id||state.connected)return;
    if(!recording?.segments.length&&!audio?.blob){emit({localReady:false});return;}
    localPlayer=new Player();const p=localPlayer;
    await p.load({cues:e.cues,duration:e.duration||e.cues.at(-1)?.end||0,recordingId:recording?.segments.length?e.recordingId:null,blob:audio?.blob,tts:{mode:'off'}});
    const tick=()=>{if(state.episode?.id===e.id&&!state.connected&&localPlayer===p)this.player({time:p.time,duration:p.duration,paused:!p.engine?.playing,rate:p.rate});};
    p.on('time',tick);p.on('state',tick);lastLocalTime=e.position||0;p.seek(e.position||0);emit({localReady:true});
  },
  async startMic(){
    if(state.connected)throw new Error('请先断开原视频，再录制外部设备声音');if(micSession)return;
    claimRecording('watch');
    let created = null;
    try {
      created = await this.create({title:'外部设备录音 '+new Date().toLocaleDateString()});
      const e=state.episode,cloud=!!byok.get('groq')?.key;
      micSession=new LiveSession({source:'mic',lang:e.language==='auto'?'en':e.language==='en-fr'?'en':e.language,recordingId:e.recordingId,recognize:!cloud,
        onFinal:c=>{
          const cur=state.episode; if(!cur)return;
          const prev=cur.cues;
          const cue={...c,id:c.replace&&prev.length?prev.at(-1).id:uid('a_'),source:'asr'};
          const next=c.replace&&prev.length?[...prev.slice(0,-1),cue]:[...prev,cue];
          change({cues:next,seen:{...cur.seen,[cue.id]:true}});
          if(cur.autoTranslate)trQueue?.add(cue.id);
        },
        onAudioBlock:async s=>{if(!cloud)return;const bytes=new Uint8Array(await s.blob.arrayBuffer());let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));asrQueue.add({id:s.key,start:s.start,seconds:s.seconds,rate:1,data:btoa(text)});},
        onError:error=>emit({error})});
      await micSession.start();
      navigate('/watch?id='+state.episode.id);
      emit({microphone:true,capture:true,localReady:false});
      micTimer=setInterval(()=>{if(micSession){const time=micSession.elapsed();this.player({time,duration:time,paused:micSession.paused,rate:1});}},500);
    }catch(error){
      await micSession?.stop().catch(()=>{});micSession=null;releaseRecording('watch');
      if(created)await this.remove(created.id).catch(()=>{});
      throw error;
    }
  },
  async stopMic(){if(!micSession)return;clearInterval(micTimer);const session=micSession;await session.stop();micSession=null;releaseRecording('watch');change({duration:session.elapsed()},true);emit({microphone:false,capture:false});await this.flush();await this.prepareLocal();},
  replay(c) { if(!c||!state.episode)return;replay=replayTarget(c,state.episode);emit({replayCueId:c.id});this.command('replay',{start:replay.start,end:replay.end}); },
  async openCue(episode, cueId) {
    if(state.episode?.id!==episode.id){if(state.connected)throw new Error('请先断开当前视频，再打开另一份素材');await this.select(episode);}
    const cue=state.episode.cues.find(c=>c.id===cueId);
    if(cue&&(state.connected||state.localReady)){this.command('pause');this.command('seek',{time:Math.max(0,mediaStart(cue,state.episode))+.001});}
    navigate('/watch?id='+episode.id+(cue?'&cue='+encodeURIComponent(cue.id):''));
  },
  async prepareSpeakers(){const e=state.episode;if(!e?.audioKey)return;const audio=await db.get('audio',e.audioKey);if(audio?.blob)await importRecordingFile(e.recordingId,audio.blob);},
  async attachAudio(file){
    if(reprocessCtl)throw new Error('请先暂停重新听写');
    if(state.capture||micSession)throw new Error('请先结束录制');
    if(!state.episode)await this.create({title:file.name.replace(/\.[^.]+$/,'')});
    const oldRecordingId=state.episode.recordingId;
    const key='watch-audio-'+state.episode.id;await db.put('audio',{lessonId:key,blob:file,mime:file.type});const recordingId=uid('r_');change({audioKey:key,recordingId},true);await subscribeSpeakers(recordingId);await this.flush();
    if(oldRecordingId&&oldRecordingId!==recordingId)await removeRecording(oldRecordingId).catch(()=>{});
    if(!state.connected)await this.prepareLocal();void importRecordingFile(recordingId,file).then(()=>{if(!state.connected&&state.episode?.recordingId===recordingId)this.prepareLocal();}).catch(error=>emit({error:'音频已保存，可本地播放。说话人分析待启动本地服务：'+error.message}));
  },
  async import(file, translation = false) {
    if(reprocessCtl)throw new Error('请先暂停重新听写');
    if (file.size > 8 * 1024 * 1024) throw new Error('字幕文件超过 8 MB');
    const cues = parseSubtitles(await file.text());
    if (!state.episode) await this.create({ title: file.name.replace(/\.[^.]+$/, '') });
    const e = state.episode;
    if (translation) {
      if (!e.cues.length) throw new Error('请先导入原文字幕');
      let matched = 0;
      const mapped = e.cues.map((c) => {
        const found = cues.filter((t) => {
          const ov = Math.min(t.end, c.end) - Math.max(t.start, c.start);
          const minDur = Math.min(t.end - t.start, c.end - c.start);
          return ov > 0 && ov >= Math.min(0.15, minDur * 0.3);
        });
        if (!found.length) return c; matched++; return { ...c, tr: { ...c.tr, [e.target]: found.map((t) => t.text).join('\n') } };
      });
      if (!matched) throw new Error('译文字幕与原文时间轴没有重叠，请先检查字幕版本');
      change({ cues: mapped }, true); toast(`已匹配 ${matched} 句译文`);
    } else {
      queues(); change({ cues, ...(e.title==='未命名视频'?{title:file.name.replace(/\.[^.]+$/,'')}:{}), imported: file.name, seen: {}, offset: 0 }, true); toast(`已导入 ${cues.length} 句字幕`);
    }
    captions();
  },
  favorite(c) {
    const e = state.episode, found = e.favorites.find((x) => x.id === c.id);
    change({ favorites: found ? e.favorites.filter((x) => x.id !== c.id) : [...e.favorites, { ...structuredClone(c), savedAt: Date.now() }] }, true);
    toast(found ? '已取消收藏' : '已收藏台词');
    captions();
  },
  async overlayAction(m) {
    const e=state.episode, connection=port;
    const reply=p=>{if(state.episode?.id===e?.id&&port===connection)send({type:'OVERLAY_RESULT',requestId:m.requestId,...p});};
    try {
      const cue=e?.cues.find(c=>c.id===m.cueId&&e.seen[c.id]);
      if(!cue)throw new Error('请先播放到这句字幕');
      const word=overlayWord(cue,m.word);
      if(m.type==='FAVORITE_WORD') {
        await this.saveWord(word,cue,String(m.gloss||'').slice(0,2000));reply({saved:true});return;
      }
      overlayLookup?.abort();overlayLookup=new AbortController();const ctl=overlayLookup;
      const saved=e.wordFavorites?.find(w=>w.text===word);
      if(saved?.gloss){reply({gloss:saved.gloss,saved:true});return;}
      const r=await lookupGloss(word,{source:cue.language||(e.language==='en-fr'?'en':e.language),context:[cue.text],signal:ctl.signal,wordCard:true});
      if(!ctl.signal.aborted)reply({gloss:r.gloss||'',error:r.err||'',saved:!!saved});
    }catch(error){reply({error:error.message});}
  },
  async saveWord(word, cue, gloss) {
    const e = state.episode, item = wordFavorite(word, cue, gloss);
    if (!e?.seen[cue.id]) throw new Error('请先播放到这句台词');
    change({ wordFavorites: upsertWord(e.wordFavorites, item) }, true);
    await this.flush(); if (state.saveError) throw new Error(state.saveError);
  },
  async retranscribeSaved(){
    if(state.capture||state.connected||micSession||reprocessCtl)throw new Error('请先结束采集并断开原视频');
    if(!byok.get('groq')?.key)throw new Error('请先配置 Groq 听写密钥');
    const e=state.episode,recording=await getRecording(e?.recordingId);
    if(!recording?.segments.length)throw new Error('没有已保存的分段录音');
    if(state.episode?.id!==e.id||reprocessCtl||state.capture||state.connected)throw new Error('素材状态已变化，请重试');
    claimRecording('watch');
    const ctl=new AbortController();reprocessCtl=ctl;
    const saveProgress=async()=>{await this.flush();if(state.saveError)throw new Error(state.saveError);};
    try{
      this.command('pause');queues();
      if(!e.retranscribe)change({transcriptBackup:{cues:e.cues,seen:e.seen,transcribed:e.transcribed||[],imported:e.imported||'',savedAt:Date.now()},cues:[],seen:{},transcribed:[],imported:'',retranscribe:{next:0,total:recording.segments.length}},true);
      // Resuming replaces the queues; restore translations for already saved
      // speech too, including a run whose remaining audio is fully covered.
      if(state.episode.autoTranslate)for(const c of state.episode.cues)if(state.episode.seen[c.id]&&needsWatchTranslation(c,state.episode.target))trQueue.add(c.id);
      emit({reprocessing:true,error:''});await saveProgress();
      await reprocessRecording({segments:recording.segments,readAudio:key=>db.get('audio',key),queue:asrQueue,signal:ctl.signal,next:state.episode.retranscribe.next,onProgress:async(next,total)=>{change({retranscribe:{next,total}},true);await saveProgress();}});
      change({retranscribe:null},true);await saveProgress();toast('重新听写完成，旧字幕仍可恢复');
    }catch(error){if(!ctl.signal.aborted)emit({error:error.message});}
    finally{if(reprocessCtl===ctl)reprocessCtl=null;releaseRecording('watch');emit({reprocessing:false});}
  },
  pauseRetranscribe(){if(!reprocessCtl)return;reprocessCtl.abort();asrGeneration++;asrQueue?.close();emit({asr:{}});},
  async restoreTranscript(){
    if(state.capture||state.connected||reprocessCtl)throw new Error('请先结束采集或暂停重新听写');
    const backup=state.episode?.transcriptBackup;if(!backup)return;
    queues();change({cues:backup.cues,seen:backup.seen,transcribed:backup.transcribed,imported:backup.imported,retranscribe:null},true);
    if(state.episode.autoTranslate)for(const c of state.episode.cues)if(state.episode.seen[c.id]&&needsWatchTranslation(c,state.episode.target))trQueue.add(c.id);
    await this.flush();toast('已恢复重新听写前的字幕');
  },
  async explain(c) {
    const e = state.episode;
    const context = safeContext(e, c);
    if (c.explanations?.[e.target]) return c.explanations[e.target];
    explainCtl?.abort(); const ctl = new AbortController(); explainCtl = ctl; emit({ explaining: c.id });
    try {
      const result = await aiWatch({ mode: 'explain', items: [{ i: 0, t: c.text }], context, source: c.language || (e.language === 'en-fr' ? 'en' : e.language), target: e.target, accent: e.language === 'en-fr' ? 'fr' : '' }, { signal: ctl.signal });
      if (ctl.signal.aborted || state.episode?.id !== e.id) return;
      change({ cues: state.episode.cues.map((x) => x.id === c.id ? { ...x, explanations: { ...x.explanations, [e.target]: result } } : x) }, true);
      return result;
    } finally { if (explainCtl === ctl) emit({ explaining: null }); }
  },
  retry() {
    emit({ translationError: '', error: '' });
    if (skippedTranslations.size && state.episode?.autoTranslate) {
      const retryIds = [...skippedTranslations]; skippedTranslations.clear();
      retryIds.forEach((id) => trQueue?.add(id));
    }
    trQueue?.resume(); asrQueue?.resume();
  },
  stopCapture() { if(micSession)return this.stopMic(); send({ type: 'STOP_CAPTURE' }); emit({ capture: false, captureInfo: null }); captions(); },
  async flush() { persist(true); await persistChain; await archiveWrites; },
  disconnect() {
    replay=null; emit({replayCueId:null});
    explainCtl?.abort(); persist(true);
    if (port) {
      if (state.disconnecting) return;
      emit({disconnecting:true});
      try { port.postMessage({type:'DISCONNECT'}); return; }
      catch { try { port.disconnect(); } catch {} port=null; }
    }
    emit({ connected: false, disconnecting:false, capture: false, captureInfo: null }); token = '';
    this.prepareLocal().catch(e=>emit({error:e.message}));
  },
  async remove(id) {
    if(reprocessCtl&&state.episode?.id===id)throw new Error('请先暂停重新听写，再删除素材');
    if (state.episode?.id === id) {
      if (micSession) await this.stopMic().catch(() => {});
      asrQueue?.close();
      const oldPort = port; port = null;
      try { oldPort?.postMessage({ type: 'DISCONNECT' }); } catch {}
      try { oldPort?.disconnect(); } catch {}
      trQueue?.close(); explainCtl?.abort();
      clearTimeout(persistTimer); await persistChain;
      localPlayer?.dispose(); localPlayer = null;
      emit({ episode: null, connected: false, disconnecting: false, capture: false, localReady: false, captureInfo: null });
    }
    const record=(await db.get('kv',KEY+id))?.value||state.episodes.find(e=>e.id===id);
    await removeRecording(record?.recordingId);
    if(record?.audioKey)await db.del('audio',record.audioKey);
    await db.del('kv', KEY + id);
    emit({ episodes: state.episodes.filter((e) => e.id !== id) });
  },
};
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload',event=>{if(micSession){event.preventDefault();event.returnValue='';}});
  window.addEventListener('pagehide', () => { persist(true); send({ type: 'STOP_CAPTURE' }); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') persist(true); });
}
