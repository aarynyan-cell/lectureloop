export const validChineseGloss = value => typeof value === 'string' && /\p{Script=Han}/u.test(value);
export const copiedGloss = (word, gloss) => String(word || '').trim().toLowerCase() === String(gloss || '').trim().toLowerCase();
// One bounded retry, on the same selected model, only for missing definitions.
export async function resolveGloss(p, request, { signal } = {}) {
  const found = new Map(); let missing = p.items;
  for (let attempt = 0; attempt < 2 && missing.length; attempt++) {
    if (signal?.aborted) throw signal.reason || new Error('已取消');
    const data = await request({ ...p, items: missing, retry: attempt > 0 });
    if (signal?.aborted) throw signal.reason || new Error('已取消');
    const rows = Array.isArray(data?.glosses) ? data.glosses : [];
    for (const item of missing) {
      const matches = rows.filter(r => r?.i === item.i);
      if (matches.length === 1 && validChineseGloss(matches[0].meaning)) found.set(item.i, { i: item.i, t: matches[0].meaning.trim().slice(0, 500) });
    }
    missing = p.items.filter(item => !found.has(item.i));
  }
  if (missing.length) throw new Error('模型未返回有效中文释义，请重试或手动填写');
  return p.items.map(item => found.get(item.i));
}
