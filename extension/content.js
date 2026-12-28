(() => {
  if (globalThis.__lectureloopWatch) return;
  globalThis.__lectureloopWatch = true;
  let video, timer, overlay, shadow, cues = [], autoPause = false, blind = false, live = false, liveSince = 0, replayEnd = null, replaySeek = null, lastTime = 0, lastActive = '', attached = false;
  let settings = {captionOpacity:.35,captionDisplay:'both',language:'auto',target:'zh'}, selection=null, phrase='', controls={}, request=0, lastOriginal='';
  const findVideo = () => [...document.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width > 20).sort((a, b) => Number(b === video) - Number(a === video) || (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0];
  const msg = (m) => {
    try {
      if (!globalThis.chrome?.runtime?.id) { remove(); return false; }
      Promise.resolve(chrome.runtime.sendMessage(m)).catch(() => remove());
      return true;
    } catch { remove(); return false; }
  };
  const remove = () => { clearInterval(timer); timer = null; attached = false; overlay?.remove(); overlay = null; cues = []; replayEnd = replaySeek = null; live = false; liveSince = 0; lastActive = '';lastOriginal=''; lastTime = 0; selection=null;phrase='';controls={}; };
  function button(label, fn) { const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b; }
  function selector(label, key, values) {
    const wrap=document.createElement('label'), select=document.createElement('select');wrap.textContent=label+' ';
    select.setAttribute('aria-label',label);
    for(const [value,text] of values){const o=document.createElement('option');o.value=String(value);o.textContent=text;select.append(o);}
    select.value=String(settings[key]);select.onchange=()=>{
      settings[key]=key==='captionOpacity'?Number(select.value):select.value;
      applySettings();lastActive='';msg({type:'OVERLAY_SETTINGS',settings:{[key]:settings[key]}});
    };
    controls[key]=select;wrap.append(select);return wrap;
  }
  function applySettings(){
    if(!shadow)return;
    const box=shadow.getElementById('box');box.style.backgroundColor=`rgba(22,25,26,${settings.captionOpacity})`;
    box.style.boxShadow=settings.captionOpacity===0?'none':'0 4px 18px #0003';
    for(const [key,control] of Object.entries(controls))if(control.value!==String(settings[key]))control.value=String(settings[key]);
  }
  const selectedText=()=>shadow?.getSelection?.()||window.getSelection?.();
  function openWord(word,cue){
    if(!cue||blind||!word.trim()||word.length>80||!cue.text.includes(word.trim()))return;
    video.pause();selection={word:word.trim(),cue:{...cue},requestId:String(++request)};
    selectedText()?.removeAllRanges?.();phrase='';
    shadow.getElementById('phrase').hidden=true;
    shadow.getElementById('word-card').hidden=false;
    shadow.getElementById('word-title').value=selection.word;
    shadow.getElementById('word-quote').textContent=cue.text;
    shadow.getElementById('word-gloss').value='';
    shadow.getElementById('word-status').textContent='正在查义，也可以先收藏';
    shadow.getElementById('word-save').disabled=false;shadow.getElementById('word-save').textContent='收藏词语 / 词组';
    msg({type:'LOOKUP_WORD',cueId:cue.id,word:selection.word,requestId:selection.requestId});
  }
  function renderOriginal(element,active){
    element.replaceChildren();
    for(const [i,c] of active.entries()){
      if(i)element.append(document.createTextNode('\n'));
      if(c.speaker)element.append(document.createTextNode(c.speaker+' · '));
      let end=0;
      for(const m of c.text.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’\-][\p{L}\p{M}]+)*/gu)){
        element.append(document.createTextNode(c.text.slice(end,m.index)));
        // Native buttons swallow text-selection drags in Chromium. Selectable
        // inline text retains button semantics and explicit keyboard activation.
        const b=document.createElement('span');b.textContent=m[0];b.setAttribute('role','button');b.tabIndex=0;
        b.onclick=()=>{if(!selectedText()?.toString().trim())openWord(m[0],c);};
        b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openWord(m[0],c);}};
        b.className='word';b.title='查词：'+m[0];element.append(b);end=m.index+m[0].length;
      }
      element.append(document.createTextNode(c.text.slice(end)));
    }
  }
  function makeOverlay() {
    if (overlay) return;
    overlay = document.createElement('div'); overlay.dataset.lectureloop = 'captions';
    overlay.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;display:none;transform:translateY(-100%)';
    shadow = overlay.attachShadow({ mode: 'closed' });
    const style = document.createElement('style'); style.textContent = ':host{font:18px/1.5 system-ui;color:white;color-scheme:dark}*{box-sizing:border-box}[hidden]{display:none!important}section{border-radius:8px;padding:8px 12px;text-align:center;pointer-events:auto;text-shadow:0 1px 3px #000,0 0 5px #000;max-height:70vh;overflow:auto}p{margin:2px 0;white-space:pre-line}small{display:block;color:#f5dc9a;font-size:15px}nav,.options{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:6px;margin-top:6px}button,select{font:12px system-ui;color:#fff;background:#232323b3;border:1px solid #ffffff40;border-radius:5px;padding:4px 8px;cursor:pointer}button:focus-visible,select:focus-visible{outline:2px solid #edcd84}.word{display:inline;padding:0;border:0;border-radius:2px;font:inherit;color:inherit;background:transparent;text-shadow:inherit;user-select:text;cursor:text}.word:hover,.word:focus-visible{color:#ffe0a0;text-decoration:underline}details{font:12px system-ui}summary{cursor:pointer;padding:4px}.options{padding:8px;background:#1f1d1be8;border-radius:5px}.options label{white-space:nowrap}.word-card{margin:8px auto 0;padding:12px;text-align:left;background:#f4ede0;color:#302921;text-shadow:none;border:1px solid #a48b5d;border-radius:7px;max-width:560px;font:14px/1.5 system-ui}.word-card p{font-size:12px;color:#665d50;margin:6px 0}.word-card input{max-width:70%;padding:5px 7px;margin-right:6px;border:1px solid #b7a993;background:#fffcf5;color:#302921;font:inherit;font-weight:600}.word-card textarea{display:block;width:100%;margin:8px 0;background:#fffcf5;color:#302921;border:1px solid #b7a993;border-radius:4px;padding:6px;font:14px system-ui}.word-card button{background:#e2c481;color:#302921;border-color:#ab936a}.word-card small{color:#665d50;font-size:12px}';
    const box = document.createElement('section'), status = document.createElement('small'), orig = document.createElement('p'), tr = document.createElement('small'), nav = document.createElement('nav');
    box.id='box';status.id = 'status'; orig.id = 'original'; tr.id = 'translation';
    const favorite=button('☆ 收藏句子',()=>msg({type:'FAVORITE',cueId:displayed()[0]?.id}));favorite.id='sentence-save';
    const phraseButton=button('收藏选中词组',()=>{const c=displayed().find(c=>c.text.includes(phrase));if(c)openWord(phrase,c);});phraseButton.id='phrase';phraseButton.hidden=true;phraseButton.onmousedown=e=>e.preventDefault();
    orig.onmouseup=()=>{
      const s=selectedText(),value=s?.toString().trim()||'';
      phrase=value&&value.length<=80&&orig.contains(s.anchorNode)&&orig.contains(s.focusNode)?value:'';
      phraseButton.hidden=!phrase;if(phrase)video.pause();
    };
    nav.append(button('↻ 重播',()=>replay(displayed()[0])),favorite,phraseButton,button('继续 / 暂停',()=>video.paused?video.play().catch(()=>msg({type:'PLAYER_ERROR',error:'请先在原视频页面点播放'})):video.pause()));
    const options=document.createElement('details'),summary=document.createElement('summary'),fields=document.createElement('div');summary.textContent='字幕设置';fields.className='options';
    fields.append(selector('字幕显示','captionDisplay',[['both','双语'],['original','原文'],['translation','译文']]),selector('语音语言','language',[['auto','自动识别'],['fr','法语'],['en','英语'],['en-fr','英语（法语口音）']]),selector('译文语言','target',[['zh','中文'],['en','英语'],['fr','法语']]),selector('字幕背景','captionOpacity',[[0,'透明'],[.35,'半透明'],[.65,'深色半透明'],[.9,'深色']]));
    options.append(summary,fields);
    const card=document.createElement('div');card.className='word-card';card.id='word-card';card.hidden=true;
    const title=document.createElement('input'),quote=document.createElement('p'),gloss=document.createElement('textarea'),notice=document.createElement('small');
    title.id='word-title';title.maxLength=80;title.setAttribute('aria-label','要收藏的词语或词组');title.title='可以改成原句中的词组，再查询或收藏';
    title.oninput=()=>{if(!selection)return;selection.word=title.value.trim();selection.requestId=String(++request);selection.edited=true;selection.saved=false;gloss.value='';notice.textContent='可改成原句中的词组，查询释义或直接收藏';save.disabled=false;save.textContent='收藏词语 / 词组';};
    quote.id='word-quote';gloss.id='word-gloss';gloss.rows=2;gloss.setAttribute('aria-label','词语释义');notice.id='word-status';
    gloss.oninput=()=>{if(selection)selection.edited=true;};
    const valid=()=>{const ok=selection?.word&&selection.word.length<=80&&selection.cue.text.includes(selection.word);if(!ok)notice.textContent='请填写原句中连续的词语或词组';return ok;};
    const save=button('收藏词语 / 词组',()=>{if(!valid())return;save.disabled=true;msg({type:'FAVORITE_WORD',requestId:selection.requestId,cueId:selection.cue.id,word:selection.word,gloss:gloss.value});});save.id='word-save';
    card.append(title,button('查询释义',()=>{if(valid())openWord(selection.word,selection.cue);}),quote,gloss,save,button('关闭词卡',()=>{card.hidden=true;selection=null;}),notice);
    box.append(status, orig, tr, nav,options,card); shadow.append(style, box); document.documentElement.append(overlay);applySettings();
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
    if (!video?.isConnected || video.getBoundingClientRect().width <= 20) video = findVideo();
    if (!video) { msg({ type: 'PLAYER', url: location.href, missing: true, time: 0, paused: true }); return; }
    const time = video.currentTime, native = [], advertising = !!document.querySelector?.('#movie_player.ad-showing, #movie_player.ad-interrupting');
    if(advertising){if(overlay)overlay.style.display='none';msg({type:'PLAYER',url:location.href,time,duration:0,paused:true,advertising:true,rate:video.playbackRate});return;}
    const ownSeek = replaySeek != null && Math.abs(time - replaySeek) < .25;
    if (video.seeking || time < lastTime - .5 || Math.abs(time - lastTime) > 3 * (video.playbackRate || 1)) {
      liveSince = time;
      if (!ownSeek) replayEnd = replaySeek = null;
    }
    if (!video.seeking) replaySeek = null;
    const active = displayed(), delayed = !!active.length && !current().length;
    for (const track of video.textTracks || []) if(track.mode==='showing') for (const c of track.activeCues || []) native.push({ start: c.startTime, end: c.endTime, text: c.text, language:track.language||'' });
    if (replayEnd != null && time >= replayEnd) { video.pause(); replayEnd = null; }
    else if (replayEnd == null && autoPause && !video.paused && time > lastTime && time - lastTime < 1.5 && cues.some((c) => c.end > lastTime && c.end <= time)) video.pause();
    lastTime = time;
    if (!msg({ type: 'PLAYER', url: location.href, time, duration: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused, seeking: video.seeking, rate: video.playbackRate, native: native.slice(0, 4) })) return;
    makeOverlay();
    const parent = document.fullscreenElement || document.documentElement;
    if (overlay.parentElement !== parent && !(parent instanceof HTMLVideoElement)) parent.append(overlay);
    const r = video.getBoundingClientRect();
    overlay.style.display = (active.length||selection||live) && r.width > 20 ? 'block' : 'none';
    overlay.style.left = `${Math.max(8, r.left + r.width * .06)}px`; overlay.style.top = `${Math.max(8, r.bottom - Math.min(60, r.height * .15))}px`; overlay.style.width = `${Math.max(100, r.width * .88)}px`;
    const key = JSON.stringify([active.map((c) => [c.id, c.text, c.translation,c.speaker,c.favorite]), blind, delayed,settings.captionDisplay]);
    if (key !== lastActive) {
      lastActive = key;shadow.getElementById('status').textContent=delayed?'实时听写 · 最近识别':!active.length&&live?'正在听写 · 原文先显示，译文随后补上':'';
      const original=shadow.getElementById('original'),translation=shadow.getElementById('translation');
      const originalKey=JSON.stringify([active.map(c=>[c.id,c.text,c.speaker]),blind]);
      if(originalKey!==lastOriginal){lastOriginal=originalKey;phrase='';shadow.getElementById('phrase').hidden=true;if(blind)original.textContent='先听，再揭示';else renderOriginal(original,active);}
      original.hidden=!blind&&settings.captionDisplay==='translation';translation.hidden=blind||settings.captionDisplay==='original';
      translation.textContent=active.map(c=>c.translation||'').filter(Boolean).join('\n');
      const saved=shadow.getElementById('sentence-save');saved.textContent=active[0]?.favorite?'★ 已收藏句子':'☆ 收藏句子';saved.disabled=blind||!active.length;
    }
  }
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!globalThis.chrome?.runtime?.id || sender.id !== chrome.runtime.id) return;
    if (m.type === 'PROBE') { video = findVideo(); reply({ video: !!video, url: location.href, title: document.title.slice(0, 180) }); return; }
    if (m.type === 'ATTACH') { remove(); attached = true; video = findVideo(); timer = setInterval(tick, 150); tick(); }
    if (m.type === 'DETACH') remove();
    if (m.type === 'CAPTIONS') { cues = m.cues.filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start).map((c) => ({ ...c, speaker:String(c.speaker||'').slice(0,200), text: String(c.text || '').slice(0, 4000), translation: String(c.translation || '').slice(0, 4000) })); autoPause = !!m.autoPause; blind = !!m.blind; live = !!m.live;
      if(Number.isFinite(m.captionOpacity))settings.captionOpacity=Math.min(1,Math.max(0,m.captionOpacity));
      if(['both','original','translation'].includes(m.captionDisplay))settings.captionDisplay=m.captionDisplay;
      if(['auto','fr','en','en-fr'].includes(m.language))settings.language=m.language;
      if(['zh','fr','en'].includes(m.target))settings.target=m.target;
      applySettings();
      // Reconnecting can briefly deliver the workspace's old saved position.
      // A seek floor in the video's future must not suppress all new live ASR.
      if (video && Number.isFinite(video.currentTime)) liveSince = Math.min(video.currentTime, Math.max(liveSince, Number(m.since) || 0));
    }
    if(m.type==='OVERLAY_RESULT'&&selection?.requestId===m.requestId){
      if(typeof m.gloss==='string'&&!selection.edited)shadow.getElementById('word-gloss').value=m.gloss;
      if(m.saved)selection.saved=true;
      shadow.getElementById('word-status').textContent=m.error||(selection.saved?'已保存到 LectureLoop 词句收藏':'可修改释义后收藏');
      shadow.getElementById('word-save').disabled=false;shadow.getElementById('word-save').textContent=selection.saved?'★ 已收藏 · 保存修改':'收藏词语 / 词组';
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
