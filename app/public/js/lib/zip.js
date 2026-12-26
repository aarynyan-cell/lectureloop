// 迷你 ZIP 读取 + docx 段落提取：无需 JSZip/mammoth，依赖 DecompressionStream('deflate-raw')（浏览器与 Node ≥18 均有）。

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);

async function inflateRaw(u8) {
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 读取 zip 中某个文件，返回 Uint8Array；找不到返回 null */
export async function unzipEntry(buf, wanted) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  // 从尾部找 End Of Central Directory
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (u32(v, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip/docx 文件');
  const count = u16(v, eocd + 10);
  let p = u32(v, eocd + 16);
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (u32(v, p) !== 0x02014b50) break;
    const method = u16(v, p + 10);
    const csize = u32(v, p + 20);
    const nlen = u16(v, p + 28), elen = u16(v, p + 30), clen = u16(v, p + 32);
    const lho = u32(v, p + 42);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nlen));
    if (name === wanted) {
      const lnlen = u16(v, lho + 26), lelen = u16(v, lho + 28);
      const data = u8.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
      if (method === 0) return data;
      if (method === 8) return inflateRaw(data);
      throw new Error(`不支持的压缩方式 ${method}`);
    }
    p += 46 + nlen + elen + clen;
  }
  return null;
}

const decodeXml = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** .docx → 段落文本数组（保留段落边界；空段落丢弃） */
export async function readDocxParagraphs(buf) {
  const data = await unzipEntry(buf, 'word/document.xml');
  if (!data) throw new Error('docx 中没有 word/document.xml');
  const xml = new TextDecoder('utf-8').decode(data);
  const paras = [];
  for (const pm of xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)) {
    let t = '';
    for (const tm of pm[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
      t += tm[1] !== undefined ? decodeXml(tm[1]) : ' ';
    }
    t = t.replace(/\s+/g, ' ').trim();
    if (t) paras.push(t);
  }
  return paras;
}

// ---------------------------------------------------------------------------------------------
// ZIP 写入 / 按需读取（备份用）。录音是大文件：写入时不压缩（音频本来就是压缩过的），按 Blob 拼接，不把整个备份读进内存；
// 读取时只读目录和需要的那一段（Blob.slice）。限制：单个备份不超过 4GB（没有实现 ZIP64）。
// ---------------------------------------------------------------------------------------------
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crcUpdate = (crc, u8) => { let c = crc; for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8); return c; };

/** CRC-32（Uint8Array / Blob / 字符串）。Blob 按流读取，不整块进内存 */
export async function crc32(data) {
  let crc = 0xffffffff;
  if (typeof data === 'string') data = new TextEncoder().encode(data);
  if (data instanceof Uint8Array) return (crcUpdate(crc, data) ^ 0xffffffff) >>> 0;
  const reader = data.stream().getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; crc = crcUpdate(crc, value); }
  return (crc ^ 0xffffffff) >>> 0;
}

const MAX_ZIP = 0xffffffff;
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return [time & 0xffff, date & 0xffff];
}

/**
 * 打包成 zip（不压缩）。entries: [{ name, data: Blob | Uint8Array | string }]，返回 Blob。
 * onProgress(done, total)：每处理完一个文件调用一次（算 CRC 需要读一遍内容）。
 */
export async function buildZip(entries, { onProgress, date = new Date() } = {}) {
  const enc = new TextEncoder();
  const [dtime, ddate] = dosDateTime(date);
  const parts = [];
  const central = [];
  let offset = 0;
  for (let n = 0; n < entries.length; n++) {
    const e = entries[n];
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const size = data instanceof Uint8Array ? data.length : data.size;
    const crc = await crc32(data);
    const name = enc.encode(e.name);
    if (size > MAX_ZIP || offset + size > MAX_ZIP) throw new Error('备份超过 4GB，请先删除一些录音或分批备份');
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dtime, true); lh.setUint16(12, ddate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(lh.buffer, name, data);
    central.push({ name, crc, size, offset, dtime, ddate });
    offset += 30 + name.length + size;
    onProgress?.(n + 1, entries.length);
  }
  const cdStart = offset;
  for (const c of central) {
    const h = new DataView(new ArrayBuffer(46));
    h.setUint32(0, 0x02014b50, true); h.setUint16(4, 20, true); h.setUint16(6, 20, true); h.setUint16(8, 0x0800, true); h.setUint16(10, 0, true);
    h.setUint16(12, c.dtime, true); h.setUint16(14, c.ddate, true); h.setUint32(16, c.crc, true);
    h.setUint32(20, c.size, true); h.setUint32(24, c.size, true); h.setUint16(28, c.name.length, true);
    h.setUint32(42, c.offset, true);
    parts.push(h.buffer, c.name);
    offset += 46 + c.name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, central.length, true); end.setUint16(10, central.length, true);
  end.setUint32(12, offset - cdStart, true); end.setUint32(16, cdStart, true);
  parts.push(end.buffer);
  return new Blob(parts, { type: 'application/zip' });
}

/**
 * 打开一个 zip（File / Blob），只读目录。返回 { entries: [{name,size,csize,method,crc}], has(name), blob(name, type?), text(name), verify(name) }。
 * 读取内容时用 Blob.slice，大文件不会整个进内存。method 0（不压缩）直接切片；method 8（deflate）需要解压，仅用于小文件。
 */
export async function openZip(file) {
  const total = file.size;
  if (total < 22) throw new Error('不是有效的 zip 文件');
  const tailLen = Math.min(total, 65557);
  const tail = new Uint8Array(await file.slice(total - tailLen, total).arrayBuffer());
  const tv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('不是有效的 zip 文件（找不到目录）');
  const count = tv.getUint16(eocd + 10, true), cdSize = tv.getUint32(eocd + 12, true), cdOff = tv.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff) throw new Error('不支持超过 4GB 的 zip（ZIP64）');
  if (cdOff + cdSize > total) throw new Error('zip 文件不完整（可能没有下载完）');
  const cd = new Uint8Array(await file.slice(cdOff, cdOff + cdSize).arrayBuffer());
  const v = new DataView(cd.buffer);
  const dec = new TextDecoder();
  const entries = [];
  for (let p = 0, n = 0; n < count && p + 46 <= cd.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('zip 目录损坏');
    const e = { method: v.getUint16(p + 10, true), crc: v.getUint32(p + 16, true), csize: v.getUint32(p + 20, true), size: v.getUint32(p + 24, true), lho: v.getUint32(p + 42, true) };
    const nlen = v.getUint16(p + 28, true), elen = v.getUint16(p + 30, true), clen = v.getUint16(p + 32, true);
    e.name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
    entries.push(e);
    p += 46 + nlen + elen + clen;
  }
  const find = (name) => entries.find((e) => e.name === name);
  const dataStart = async (e) => {
    const lh = new DataView(await file.slice(e.lho, e.lho + 30).arrayBuffer());
    if (lh.getUint32(0, true) !== 0x04034b50) throw new Error('zip 文件损坏：' + e.name);
    return e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
  };
  const api = {
    entries,
    has: (name) => !!find(name),
    async blob(name, type = '') {
      const e = find(name);
      if (!e) throw new Error('备份里没有 ' + name);
      const s = await dataStart(e);
      if (s + e.csize > total) throw new Error('zip 文件不完整：' + name);
      const raw = file.slice(s, s + e.csize, type);
      if (e.method === 0) return raw;
      if (e.method === 8) return new Blob([await inflateRaw(new Uint8Array(await raw.arrayBuffer()))], { type });
      throw new Error(`不支持的压缩方式 ${e.method}`);
    },
    async text(name) { return new TextDecoder().decode(await (await api.blob(name)).arrayBuffer()); },
    /** 校验内容与目录里的 CRC 一致（会读一遍这个文件） */
    async verify(name) { const e = find(name); return !!e && (await crc32(await api.blob(name))) === e.crc; },
  };
  return api;
}
