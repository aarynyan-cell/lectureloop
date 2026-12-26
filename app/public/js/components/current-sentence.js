// Shared MulTape-style reading surface. Only cue changes rerender local players.
import { html, useState, useEffect, useRef, useMemo } from '../h.js';
import { Modal } from './ui.js';
import { SpeakerBadge } from './speakers.js';
import { copiedGloss } from '../lib/gloss-result.js';
import { lookupGloss } from '../lib/gloss.js';
import { tokenize, groupWords, lookupText, wordKey } from '../lib/reading.js';
import { fmtTime } from '../lib/util.js';

function WordSheet({ selection, source, course, settings, saved, onSave, onClose }) {
  const stored=saved?.gloss || saved?.def?.zh || saved?.reason || '';
  const [gloss, setGloss] = useState(copiedGloss(selection.word,stored)?'':stored);
  const [saving, setSaving] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [done, setDone] = useState(!!saved);
  const dirty = useRef(false), panel = useRef(), close = useRef(), speaking = useRef(false);
  useEffect(() => {
    const ctl = new AbortController(), previous = document.activeElement;
    close.current?.focus();
    if (!stored.trim() || copiedGloss(selection.word,stored)) {
      setBusy(true);
      lookupGloss(selection.word, { source, context: [selection.cue.text], course, settings, signal: ctl.signal, wordCard: true }).then(r => {
        if (ctl.signal.aborted) return;
        if (!dirty.current) { setGloss(r.gloss); if(saved && r.gloss)dirty.current=true; }
        setError(r.err || ''); setBusy(false);
      });
    }
    return () => { ctl.abort(); if (speaking.current) window.speechSynthesis?.cancel(); previous?.focus?.(); };
  }, []);
  const trap = ev => {
    if (ev.key !== 'Tab') return;
    const nodes = [...panel.current.querySelectorAll('button:not(:disabled), textarea, input')];
    const first = nodes[0], last = nodes.at(-1);
    if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last?.focus(); }
    else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first?.focus(); }
  };
  const save = async () => {
    try { setSaving(true); await onSave(selection.word, selection.cue, gloss.trim()); dirty.current = false; setDone(true); setError(''); }
    catch (e) { setError(e.message || '收藏失败，请重试'); } finally { setSaving(false); }
  };
  return html`<${Modal} title="词卡" onClose=${onClose}>
    <div class="word-sheet" ref=${panel} onKeyDown=${trap}>
      <div class="row"><h3 class="grow">${selection.word}</h3><button ref=${close} class="btn sm ghost" aria-label="关闭词卡" onClick=${onClose}>关闭 ✕</button></div>
      <blockquote>${selection.cue.text}</blockquote>
      <label class="field">释义${busy ? html`<span class="tiny muted" role="status">正在结合这句上下文查词…</span>` : ''}
        <textarea rows="3" aria-label="词语释义" placeholder="也可以填写自己的理解，稍后补充释义。" value=${gloss} onInput=${ev => { dirty.current = true; setGloss(ev.target.value); }}/></label>
      ${error ? html`<p class="small muted" role="status">${error}。可以先收藏，或手动补充释义。</p>` : ''}
      <div class="row wrap"><button class="btn" disabled=${!window.speechSynthesis} onClick=${() => { const u = new SpeechSynthesisUtterance(selection.word); u.lang = source === 'fr' ? 'fr-FR' : 'en-US'; u.rate = .85; speaking.current = true; speechSynthesis.cancel(); speechSynthesis.speak(u); }}>听发音</button><button class="btn primary right" disabled=${saving || (done && !dirty.current)} onClick=${save}>${saving ? '保存中…' : done ? dirty.current ? '保存释义' : '★ 已收藏' : '☆ 收藏词语'}</button></div>
      <p class="tiny muted">保留原句，便于回听复习。关闭词卡后，点播放继续。</p>
    </div>
  </${Modal}>`;
}

export function CurrentSentence({ cue, index = 0, total = 0, recordingId, source = 'en', translation = '', blind = false, savedWords = [], course, settings, onPause, onReplay, onSaveWord, onSaveSentence, sentenceSaved, onExplain, empty = '点击播放，当前句会显示在这里。', children }) {
  const [selection, setSelection] = useState(null), [phrase, setPhrase] = useState(''), [textMode, setTextMode] = useState('both');
  const text = useRef(), groups = useMemo(() => groupWords(tokenize(cue?.text || '')), [cue?.text]);
  useEffect(() => setPhrase(''), [cue?.id, cue?.i]);
  const open = word => { if (!cue || !word.trim()) return; onPause?.(); setSelection({ word: word.trim(), cue: { ...cue }, source: cue.language || source }); setPhrase(''); };
  const selectPhrase = () => {
    const s = window.getSelection(), value = s?.toString().trim() || '';
    if (value && value.length <= 80 && text.current?.contains(s.anchorNode) && text.current?.contains(s.focusNode)) { onPause?.(); setPhrase(value); }
    else setPhrase('');
  };
  const saved = word => savedWords.find(w => wordKey(w.text || w.term) === wordKey(word));
  return html`<section class="current-sentence" aria-label="当前播放句">
    <div class="current-label row"><span class="eyebrow">NOW PLAYING</span><span class="tiny mono">${cue ? `${index + 1} / ${total} · ${fmtTime(cue.start)}` : '等待播放'}</span>${cue && recordingId ? html`<${SpeakerBadge} recordingId=${recordingId} cue=${cue}/>` : ''}<label class="right tiny">字幕 <select aria-label="当前句字幕显示" value=${textMode} onChange=${ev => setTextMode(ev.target.value)}><option value="both">双语</option><option value="original">原文</option><option value="translation">译文</option></select></label></div>
    <div class="current-reading">
      ${blind ? html`<p class="muted">先听，再揭示字幕</p>` : cue ? html`
        ${textMode !== 'translation' ? html`<p class="current-text" ref=${text} onMouseUp=${selectPhrase} onKeyUp=${selectPhrase}>${groups.map(group => html`<span class=${group[0].word ? 'word-group' : ''}>${group.map(t => t.word ? html`<button class=${'sentence-word' + (saved(lookupText(t)) ? ' saved' : '')} title=${'查词：' + lookupText(t)} onClick=${() => { if (!window.getSelection()?.toString().trim()) open(lookupText(t)); }}>${t.text}</button>` : t.text)}</span>`)}</p>` : ''}
        ${textMode !== 'original' ? html`<p class="current-translation">${translation || (textMode === 'translation' ? '这句还没有译文，可切换原文。' : '')}</p>` : ''}` : html`<p class="muted">${empty}</p>`}
    </div>
    ${cue ? html`<div class="current-actions row wrap">${onReplay ? html`<button class="btn sm" onClick=${onReplay}>↻ 重播这句</button>` : ''}${!blind && onExplain ? html`<button class="btn sm" onClick=${onExplain}>解释这句</button>` : ''}${!blind && onSaveSentence ? html`<button class="btn sm ghost" onClick=${onSaveSentence}>${sentenceSaved ? '★ 已收藏台词' : '☆ 收藏台词'}</button>` : ''}${phrase && !blind ? html`<button class="btn sm primary" onClick=${() => open(phrase)}>查选中短语</button>` : html`<span class="tiny muted right">${blind ? '' : '点词查义 · 拖选短语'}</span>`}</div>` : ''}
    ${children}
    ${selection ? html`<${WordSheet} key=${selection.word + ':' + (selection.cue.id || selection.cue.i)} selection=${selection} source=${selection.source === 'en-fr' ? 'en' : selection.source} course=${course} settings=${settings} saved=${saved(selection.word)} onSave=${onSaveWord} onClose=${() => setSelection(null)}/>` : ''}
  </section>`;
}

export function PlayerSentence({ player, cues, trLang = 'zh', showTr = true, ...props }) {
  const [index, setIndex] = useState(Math.max(0, player.curCue));
  useEffect(() => { setIndex(Math.max(0, player.curCue)); return player.on('cue', i => setIndex(Math.max(0, i))); }, [player]);
  const cue = cues[index];
  return html`<${CurrentSentence} ...${props} cue=${cue} index=${index} total=${cues.length} translation=${showTr ? cue?.tr?.[trLang] : ''} onPause=${() => player.pause()} onReplay=${cue ? () => player.playRange(cue.start, cue.end, { count: 1 }) : undefined}/>`;
}
