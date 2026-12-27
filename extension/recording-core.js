// Fixed-size archival PCM blocks retain silence and the final fraction of a second.
export class PCMBlocks {
  constructor(onBlock, seconds = 12, rate = 16000) { this.onBlock = onBlock; this.rate = rate; this.size = Math.round(seconds * rate); this.reset(); }
  reset(start = 0, speed = 1) { this.flush(); this.start = start; this.speed = speed; this.buffer = new Float32Array(this.size); this.used = 0; }
  feed(samples) { let offset = 0; while (offset < samples.length) { const n = Math.min(this.size - this.used, samples.length - offset); this.buffer.set(samples.subarray(offset, offset + n), this.used); this.used += n; offset += n; if (this.used === this.size) this.flush(); } }
  flush() { if (!this.used) return; const start = this.start, seconds = this.used / this.rate, samples = this.buffer.slice(0, this.used); this.start += seconds * this.speed; this.used = 0; this.onBlock({ samples, start, seconds, rate: this.speed }); }
}
export function segmentAt(segments, time) { return segments.filter(s => s.start <= time + .025 && s.end > time).sort((a,b) => b.savedAt - a.savedAt)[0]; }
export function nextSegment(segments, time) { return segments.filter(s => s.end > time + .025).sort((a,b) => a.start - b.start || b.savedAt - a.savedAt)[0]; }
export function speakerLetter(index) { let s = ''; do { s = String.fromCharCode(65 + index % 26) + s; index = Math.floor(index / 26) - 1; } while (index >= 0); return s; }
const cosine = (a,b) => { if (!a?.length || a.length !== b?.length) return -1; let dot=0,aa=0,bb=0; for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}return dot/Math.sqrt(aa*bb||1); };
const normalizeVec = (v) => { let norm = 0; for (let i = 0; i < v.length; i++) norm += v[i] * v[i]; norm = Math.sqrt(norm) || 1; return v.map((x) => x / norm); };
// Match only within this material. Never infer identity, gender, nationality or names.
export function matchSpeakers(profiles = [], incoming = [], threshold = .58, aliases = {}) {
  const out = structuredClone(profiles), mapping = {}, usedProfiles = new Set(), usedIncoming = new Set();
  const valid = incoming.filter((p) => Array.isArray(p.embedding) && p.embedding.length && p.embedding.every(Number.isFinite));
  const pairs = [];
  for (let vi = 0; vi < valid.length; vi++) {
    for (let pi = 0; pi < out.length; pi++) {
      if (aliases?.[out[pi].id]) continue;
      const score = cosine(out[pi].embedding, valid[vi].embedding);
      if (score >= threshold) pairs.push({ vi, pi, score });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  for (const { vi, pi } of pairs) {
    if (usedIncoming.has(vi) || usedProfiles.has(pi)) continue;
    usedIncoming.add(vi); usedProfiles.add(pi);
    const old = out[pi], n = Math.min(old.count || 0, 20), emb = valid[vi].embedding;
    old.embedding = normalizeVec(old.embedding.map((x, i) => (x * n + emb[i]) / (n + 1)));
    old.count = n + 1;
    mapping[valid[vi].speaker] = old.id;
  }
  for (let vi = 0; vi < valid.length; vi++) {
    if (usedIncoming.has(vi) || out.length >= 32) continue;
    const p = valid[vi], id = speakerLetter(out.length);
    out.push({ id, name: '', embedding: normalizeVec(p.embedding), count: 1 });
    mapping[p.speaker] = id;
  }
  return { profiles: out, mapping };
}
export const cueKey = c => String(c.id ?? `${c.start}:${c.end}`);
export function cueSpeakers(record, cue) {
  const resolve=id=>record?.aliases?.[id]||id;
  const manual = record?.overrides?.[cueKey(cue)]; if(manual !== undefined) return manual ? [resolve(manual)] : [];
  const scores = new Map();
  for(const s of record?.intervals || []) { const overlap=Math.min(cue.end,s.end)-Math.max(cue.start,s.start);if(overlap>0)scores.set(resolve(s.speaker),(scores.get(resolve(s.speaker))||0)+overlap); }
  const rows=[...scores].sort((a,b)=>b[1]-a[1]); const best=rows[0]?.[1]||0;
  return rows.filter(x=>x[1]>=Math.min(.4,Math.max(.05,(cue.end-cue.start)*.15))&&x[1]>=best*.35).map(x=>x[0]);
}
