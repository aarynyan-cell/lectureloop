(() => {
  if (globalThis.__lectureloopWatch) return;
  globalThis.__lectureloopWatch = true;
  let video, timer, overlay, shadow, cues = [], autoPause = false, blind = false, live = false, liveSince = 0, replayEnd = null, replaySeek = null, lastTime = 0, lastActive = '', attached = false;
  const findVideo = () => [...document.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width > 20).sort((a, b) => Number(b === video) - Number(a === video) || (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0];
  const msg = (m) => {
    try {
      if (!globalThis.chrome?.runtime?.id) { remove(); return false; }
      Promise.resolve(chrome.runtime.sendMessage(m)).catch(() => remove());
      return true;
    } catch { remove(); return false; }
  };
  const remove = () => { clearInterval(timer); timer = null; attached = false; overlay?.remove(); overlay = null; cues = []; replayEnd = replaySeek = null; live = false; liveSince = 0; lastActive = ''; lastTime = 0; };
  function makeOverlay() {
    if (overlay) return;
    overlay = document.createElement('div'); overlay.dataset.lectureloop = 'captions';
    overlay.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none';
    shadow = overlay.attachShadow({ mode: 'closed' });
    const style = document.createElement('style'); style.textContent = ':host{font:18px/1.4 system-ui;color:white}section{background:rgba(22,25,26,.94);border:1px solid #ffffff30;border-radius:10px;padding:10px 16px;text-align:center;box-shadow:0 6px 24px #0005}p{margin:2px 0;white-space:pre-line}small{display:block;color:#e9c46a;font-size:15px}nav{display:flex;justify-content:center;gap:8px;margin-top:8px;pointer-events:auto}button{font:12px system-ui;color:white;background:#ffffff20;border:1px solid #ffffff40;border-radius:5px;padding:4px 10px;cursor:pointer}';
    const box = document.createElement('section'), status = document.createElement('small'), orig = document.createElement('p'), tr = document.createElement('small'), nav = document.createElement('nav');
    status.id = 'status'; orig.id = 'original'; tr.id = 'translation';
    for (const [label, fn] of [['重播', () => replay(displayed()[0])], ['收藏', () => msg({ type: 'FAVORITE', cueId: displayed()[0]?.id })], ['继续 / 暂停', () => video.paused ? video.play().catch(() => msg({type:'PLAYER_ERROR',error:'浏览器阻止了自动播放，请先在原视频页面点一次播放，再重播这句。'})) : video.pause()]]) { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; nav.append(b); }
    box.append(status, orig, tr, nav); shadow.append(style, box); document.documentElement.append(overlay);
  }
  const current = () => cues.filter((c) => c.start <= video.currentTime && c.end > video.currentTime);
  const displayed = () => {
    const active = current();
    if (active.length || !live || video.seeking || replayEnd != null) return active;
    const c = cues.filter(c => c.source === 'asr' && c.start >= liveSince - 1 && c.end <= video.currentTime + .15 && video.currentTime - c.end <= 45 * (video.playbackRate || 1)).at(-1);
    return c ? [c] : [];
  };
  function replay(c) { if (!c || !video) return; replaySeek = Math.max(0, c.start); video.currentTime = replaySeek; replayEnd = c.end; lastTime = replaySeek; video.play().catch(() => msg({type:'PLAYER_ERROR',error:'浏览器阻止了自动播放，请先在原视频页面点一次播放，再重播这句。'})); }
  function tick() {
    if (!video?.isConnected) video = findVideo();
    if (!video) { msg({ type: 'PLAYER', url: location.href, missing: true, time: 0, paused: true }); return; }
    const time = video.currentTime, native = [];
    const ownSeek = replaySeek != null && Math.abs(time - replaySeek) < .25;
    if (video.seeking || time < lastTime - .5 || Math.abs(time - lastTime) > 3 * (video.playbackRate || 1)) {
      liveSince = time;
      if (!ownSeek) replayEnd = replaySeek = null;
    }
    if (!video.seeking) replaySeek = null;
    const active = displayed(), delayed = !!active.length && !current().length;
    for (const track of video.textTracks || []) for (const c of track.activeCues || []) native.push({ start: c.startTime, end: c.endTime, text: c.text });
    if (replayEnd != null && time >= replayEnd) { video.pause(); replayEnd = null; }
    else if (replayEnd == null && autoPause && !video.paused && time > lastTime && time - lastTime < 1.5 && cues.some((c) => c.end > lastTime && c.end <= time)) video.pause();
    lastTime = time;
    if (!msg({ type: 'PLAYER', url: location.href, time, duration: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused, seeking: video.seeking, rate: video.playbackRate, native: native.slice(0, 4) })) return;
    makeOverlay();
    const parent = document.fullscreenElement || document.documentElement;
    if (overlay.parentElement !== parent && !(parent instanceof HTMLVideoElement)) parent.append(overlay);
    const r = video.getBoundingClientRect();
    overlay.style.display = active.length && r.width > 20 ? 'block' : 'none';
    overlay.style.left = `${Math.max(8, r.left + r.width * .1)}px`; overlay.style.top = `${Math.max(8, r.bottom - Math.min(150, r.height * .45))}px`; overlay.style.width = `${Math.max(100, r.width * .8)}px`;
    const key = JSON.stringify([active.map((c) => [c.id, c.text, c.translation,c.speaker]), blind, delayed]);
    if (key !== lastActive) { lastActive = key; shadow.getElementById('status').textContent = delayed ? '实时听写 · 最近识别' : ''; shadow.getElementById('original').textContent = blind ? '先听，再揭示' : active.map((c) => (c.speaker?c.speaker+' · ':'')+c.text).join('\n'); shadow.getElementById('translation').textContent = blind ? '' : active.map((c) => c.translation || '').filter(Boolean).join('\n'); }
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!globalThis.chrome?.runtime?.id || sender.id !== chrome.runtime.id) return;
    if (m.type === 'PROBE') { video = findVideo(); reply({ video: !!video, url: location.href, title: document.title.slice(0, 180) }); return; }
    if (m.type === 'ATTACH') { remove(); attached = true; video = findVideo(); timer = setInterval(tick, 150); tick(); }
    if (m.type === 'DETACH') remove();
    if (m.type === 'CAPTIONS') { cues = m.cues.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start).map((c) => ({ ...c, speaker:String(c.speaker||'').slice(0,200), text: String(c.text || '').slice(0, 4000), translation: String(c.translation || '').slice(0, 4000) })); autoPause = !!m.autoPause; blind = !!m.blind; live = !!m.live;
      // Reconnecting can briefly deliver the workspace's old saved position.
      // A seek floor in the video's future must not suppress all new live ASR.
      if (video && Number.isFinite(video.currentTime)) liveSince = Math.min(video.currentTime, Math.max(liveSince, Number(m.since) || 0));
    }
    if (m.type === 'COMMAND' && video && attached) {
      if (m.command === 'play') { replayEnd = null; video.play().catch(() => msg({type:'PLAYER_ERROR',error:'浏览器阻止了自动播放，请先在原视频页面点一次播放，再重播这句。'})); }
      if (m.command === 'pause') video.pause();
      if (m.command === 'rate' && Number.isFinite(m.value)) video.playbackRate = Math.min(3, Math.max(.25, m.value));
      if (m.command === 'seek' && Number.isFinite(m.value)) { replayEnd = null; video.currentTime = Math.max(0, m.value); }
      if (m.command === 'replay' && Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start) replay(m);
    }
    reply({ ok: true });
  });
})();
