// Keep valid translations and retry only missing/invalid lines once, on the same model.
export function needsWatchTranslation(cue, target) {
  const text = cue.tr?.[target]?.trim();
  if (!text) return true;
  // Repair the source-copying bug in previously saved ASR translations without
  // erasing cached text. A validated replacement is committed only on success.
  return cue.source === 'asr' && target === 'zh' && text === cue.text.trim() && !/\p{Script=Han}/u.test(text) && (text.match(/[a-z]+/gi) || []).length >= 3 && !/https?:|\b[\w-]+\.[a-z]{2,}\b/i.test(text);
}
export async function translateWatch(p, request, { signal, onPartial = () => {} } = {}) {
  const completed = new Map();
  let missing = p.items;
  for (let attempt = 0; attempt < 2 && missing.length; attempt++) {
    if (signal?.aborted) throw signal.reason || new Error('已取消');
    const data = await request({ ...p, items: missing });
    if (signal?.aborted) throw signal.reason || new Error('已取消');
    const list = Array.isArray(data?.translations) ? data.translations : [];
    const added = [];
    for (const item of missing) {
      const matches = list.filter(x => x?.i === item.i);
      const text = matches.length === 1 && typeof matches[0].t === 'string' ? matches[0].t.trim().slice(0, 4000) : '';
      const copiedEnglish = p.target === 'zh' && p.source !== 'zh' && !/\p{Script=Han}/u.test(text) && (item.t.match(/[a-z]+/gi) || []).length >= 3 && !/https?:|\b[\w-]+\.[a-z]{2,}\b/i.test(item.t);
      if (!text || copiedEnglish) continue;
      const translated = { i: item.i, t: text }; completed.set(item.i, translated); added.push(translated);
    }
    if (added.length) await onPartial({ translations: added });
    missing = p.items.filter(item => !completed.has(item.i));
  }
  return { translations: p.items.filter(item => completed.has(item.i)).map(item => completed.get(item.i)), missing: missing.map(item => item.i) };
}
