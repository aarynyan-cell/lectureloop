export const OVERLAY_DEFAULTS = { captionOpacity: 0.35, captionDisplay: 'both' };
export function overlaySettings(value = {}) {
  const out = {};
  if (typeof value.captionOpacity === 'number' && Number.isFinite(value.captionOpacity)) out.captionOpacity = Math.min(1, Math.max(0, value.captionOpacity));
  if (['both', 'original', 'translation'].includes(value.captionDisplay)) out.captionDisplay = value.captionDisplay;
  if (['auto', 'en', 'fr', 'en-fr'].includes(value.language)) out.language = value.language;
  if (['zh', 'en', 'fr'].includes(value.target)) out.target = value.target;
  return out;
}
// Only send a moving time window to the video. A three-hour transcript must not
// be cloned/serialized for every new word, speaker result or player update.
export function captionWindow(cues, time, startOf, endOf, radius = 75) {
  return cues.filter(c => endOf(c) >= time - radius && startOf(c) <= time + radius).slice(0, 600);
}
export function overlayWord(cue, text) {
  const value = typeof text === 'string' ? text.normalize('NFC').trim() : '';
  if (!value || value.length > 80 || !/[\p{L}\p{N}]/u.test(value)) throw new Error('请选择最多 80 字的词语或短语');
  if (!cue?.text.normalize('NFC').includes(value)) throw new Error('所选词语不属于这句字幕');
  return value;
}
