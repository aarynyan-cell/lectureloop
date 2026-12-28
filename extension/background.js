// No host permissions or keys. One explicitly selected source tab + one bound workspace tab.
const APPS = ['https://lt.multape.workers.dev/', 'http://127.0.0.1:8787/'];
function isVideoPage(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    const workspace = APPS.find((app) => { const root = new URL(app); return url.origin === root.origin && url.pathname.startsWith(root.pathname); });
    // Workers canonicalizes /watch-demo.html to /watch-demo. Match the pathname,
    // not query/hash text, so a workspace URL cannot masquerade as the demo.
    return !workspace || /^watch-demo(?:\.html)?\/?$/.test(url.pathname.slice(new URL(workspace).pathname.length));
  } catch { return false; }
}
function sameVideoUrl(a, b) {
  if (a === b) return true;
  try {
    const ua = new URL(a), ub = new URL(b);
    if (ua.origin !== ub.origin || ua.pathname !== ub.pathname) return false;
    // Ignore hash fragments and playback-timestamp query params (&t=, &start=) on the same video.
    for (const k of ['t', 'start', 'feature', 'si']) { ua.searchParams.delete(k); ub.searchParams.delete(k); }
    return ua.searchParams.toString() === ub.searchParams.toString();
  } catch { return false; }
}
let session = null, port = null;
const recordingAcks=new Set();
let startupAudio = [], waitingForWorkspace = false;
const ready = chrome.storage.session.get('watchSession').then((r) => { session = r.watchSession || null; });
const save = () => chrome.storage.session.set({ watchSession: session });
const send = (msg) => { try { port?.postMessage(msg); } catch { port = null; } };
const source = (msg) => session ? chrome.tabs.sendMessage(session.sourceTab, msg, { frameId: 0 }).catch(() => {}) : Promise.resolve();
async function offscreen(msg) { return chrome.runtime.sendMessage({ ...msg, target: 'offscreen' }).catch(() => {}); }
async function stop() {
  await offscreen({ type: 'STOP_CAPTURE', flush: !!port });
  await source({ type: 'DETACH' });
  send({ type: 'DISCONNECTED' });
  startupAudio = []; recordingAcks.clear(); waitingForWorkspace = false;
  port?.disconnect(); port = null; session = null; await save();
  await chrome.action.setBadgeText({ text: '' });
}
async function connect(m) {
  if (!APPS.includes(m.app)) throw new Error('工作区地址不受支持');
  const tab = await chrome.tabs.get(m.tabId);
  if (!isVideoPage(tab.url)) throw new Error('请切换到视频所在的网页再连接');
  await stop();
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  const info = await chrome.tabs.sendMessage(tab.id, { type: 'PROBE' }, { frameId: 0 });
  if (!info?.video) throw new Error('没有找到 HTML5 视频。请先开始播放；嵌入式播放器请在其原网站打开。');
  session = { sourceTab: tab.id, app: m.app, token: crypto.randomUUID(), url: info.url, title: info.title, language:['auto','en','fr','en-fr'].includes(m.language)?m.language:'auto', capture: false };
  waitingForWorkspace = true;
  try {
    // Obtain stream ID before activating another tab: Chrome requires the user's source-tab gesture.
    let streamId;
    if (m.audio) streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    const appTab = await chrome.tabs.create({ url: `${m.app}#/watch?extension=${chrome.runtime.id}&session=${session.token}`, active: true });
    session.appTab = appTab.id; await save();
    await source({ type: 'ATTACH' });
    if (streamId) {
      if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Process the user-selected tab audio in bounded speech segments and preserve tab playback.' });
      const r = await offscreen({ type: 'START_CAPTURE', streamId });
      if (!r?.ok) throw new Error(r?.error || '无法采集标签页音频');
      session.capture = true; await save(); send({ type: 'CAPTURE_STARTED' });
    }
    await chrome.action.setBadgeText({ text: m.audio ? 'REC' : 'ON' });
    await chrome.action.setBadgeBackgroundColor({ color: '#8a5f00' });
    return { ok: true };
  } catch (e) { await stop(); throw e; }
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.target === 'offscreen') return;
  (async () => {
    await ready;
    const popup = sender.url === chrome.runtime.getURL('popup.html');
    if (popup && m.type === 'CONNECT') return connect(m);
    if (popup && m.type === 'STOP') { await stop(); return { ok: true }; }
    if (sender.tab?.id === session?.sourceTab && sender.frameId === 0) {
      if (m.type === 'PLAYER') {
        if (!sameVideoUrl(m.url, session.url)) { send({ type: 'ERROR', error: '视频网页已改变，请用扩展重新连接这一集' }); await stop(); return; }
        session.player = m; send(m); await offscreen({ type: 'PLAYER', player: m });
      }
      if (m.type === 'FAVORITE') send({ type: 'FAVORITE', cueId: typeof m.cueId === 'string' ? m.cueId.slice(0, 200) : '' });
      if (m.type === 'OVERLAY_SETTINGS' && m.settings && typeof m.settings === 'object') {
        const settings={};for(const key of ['captionOpacity','captionDisplay','language','target'])if(key in m.settings)settings[key]=m.settings[key];
        send({type:'OVERLAY_SETTINGS',settings});
      }
      if(['LOOKUP_WORD','FAVORITE_WORD'].includes(m.type))send({type:m.type,cueId:String(m.cueId||'').slice(0,200),requestId:String(m.requestId||'').slice(0,100),word:String(m.word||'').slice(0,80),gloss:String(m.gloss||'').slice(0,2000)});
      if (m.type === 'PLAYER_ERROR') send({ type: 'ERROR', error: String(m.error || '').slice(0, 300) });
    }
    if (sender.url === chrome.runtime.getURL('offscreen.html') && session) {
      if (m.type === 'CAPTURE_STATUS') send({ type: 'CAPTURE_STATUS', level: Math.min(1, Math.max(0, Number(m.level) || 0)), buffered: Math.min(20, Math.max(0, Number(m.buffered) || 0)) });
      if (m.type === 'AUDIO' || m.type === 'RECORD_AUDIO') {
        if (port) {
          if(m.type==='RECORD_AUDIO'){if(recordingAcks.size>=8){await offscreen({type:'STOP_CAPTURE'});session.capture=false;await save();send({type:'CAPTURE_STOPPED'});send({type:'ERROR',error:'录音保存积压，采集已停止。请检查浏览器存储空间后重新开始。'});return;}recordingAcks.add(m.id);}
          send(m);
        }
        else if (waitingForWorkspace && startupAudio.length < 4 && startupAudio.filter(x=>x.type===m.type).length<2) startupAudio.push(m);
        else { await offscreen({ type: 'STOP_CAPTURE' }); session.capture = false; session.captureError = '字幕页连接超时，听写已停止。请回视频页通过扩展重新开始。'; await save(); }
      }
      if (m.type === 'CAPTURE_ERROR') { session.capture = false; session.captureError = String(m.error || '音频采集已结束'); await save(); send({ type: 'CAPTURE_STOPPED' }); send({ type: 'ERROR', error: session.captureError }); await chrome.action.setBadgeText({ text: 'ON' }); }
    }
    return { ok: true };
  })().then(reply, (e) => reply({ ok: false, error: e.message }));
  return true;
});
chrome.runtime.onConnectExternal.addListener((p) => {
  let authorized = false;
  const timer = setTimeout(() => { if (!authorized) p.disconnect(); }, 5000);
  p.onMessage.addListener(async (m) => {
    await ready;
    if (!authorized) {
      if (m.type !== 'HELLO' || !session || p.sender?.tab?.id !== session.appTab || new URL(p.sender.url).origin !== new URL(session.app).origin || m.session !== session.token) { p.disconnect(); return; }
      clearTimeout(timer); authorized = true; if (port && port !== p) port.disconnect(); port = p;
      await source({ type: 'ATTACH' });
      send({ type: 'CONNECTED', title: session.title, url: session.url, language:session.language, capture: session.capture });
      if (session.player) send(session.player);
      waitingForWorkspace = false;
      for (const audio of startupAudio) {if(audio.type==='RECORD_AUDIO')recordingAcks.add(audio.id);send(audio);}
      startupAudio = [];
      if (session.captureError) send({ type: 'ERROR', error: session.captureError });
      return;
    }
    if (port !== p || !session) return;
    if(m.type==='RECORD_SAVED'&&typeof m.id==='string')recordingAcks.delete(m.id);
    if (m.type === 'COMMAND' && ['play', 'pause', 'seek', 'replay', 'rate'].includes(m.command)) {
      try { await chrome.tabs.sendMessage(session.sourceTab, m, { frameId: 0 }); }
      catch { send({ type: 'ERROR', error: '播放器未收到操作，请回到视频页通过扩展重新连接。' }); }
    }
    if (m.type === 'CAPTIONS' && Array.isArray(m.cues) && m.cues.length <= 15000) await source(m);
    if (m.type === 'OVERLAY_RESULT') await source({type:m.type,requestId:String(m.requestId||'').slice(0,100),gloss:typeof m.gloss==='string'?m.gloss.slice(0,2000):undefined,error:String(m.error||'').slice(0,300),saved:!!m.saved});
    if (m.type === 'STOP_CAPTURE') { await offscreen({ ...m, flush: true }); if (!session) return; session.capture = false; await save(); send({ type: 'CAPTURE_STOPPED' }); await chrome.action.setBadgeText({ text: 'ON' }); }
    if (m.type === 'DISCONNECT') await stop();
  });
  p.onDisconnect.addListener(() => { clearTimeout(timer); if (port === p) { port = null; startupAudio = []; recordingAcks.clear(); waitingForWorkspace = false; offscreen({ type: 'STOP_CAPTURE' }); if (session) { session.capture = false; save(); } source({ type: 'DETACH' }); chrome.action.setBadgeText({ text: '' }).catch(() => {}); } });
});
chrome.tabs.onRemoved.addListener(async (id) => { await ready; if (session && [session.sourceTab, session.appTab].includes(id)) await stop(); });
