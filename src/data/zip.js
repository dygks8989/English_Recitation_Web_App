/**
 * ZIP 쓰기·Blob 읽기와 ZIP 보안 한도(SRS-REL-004/005, SRS-SEC-005/006). 외부 라이브러리 없음.
 *
 * 쓰기 처리 로직(스트리밍):
 * 1. 항목마다 CRC-32를 구하고, 압축 대상이면 CompressionStream('deflate-raw')로 압축한다.
 *    압축 결과가 원본 이상이거나 압축비가 한도(100:1)에 가까우면 저장(방식 0)으로 둔다(자기 백업이 읽기 한도에 걸리지 않게).
 * 2. 로컬 헤더(크기·CRC를 미리 아는 형식, 데이터 설명자 없음) + 데이터를 곧바로 sink에 쓴다. 메모리에는 항목 1개만 둔다.
 * 3. 끝에 중앙 디렉터리와 EOCD를 쓴다. 이름은 UTF-8(플래그 bit 11). ZIP64는 쓰지 않으므로 4GB 미만만 허용한다.
 *
 * 읽기 처리 로직(Blob 임의 접근, 전체를 메모리에 올리지 않음):
 * 1. 끝 64KB+22바이트에서 EOCD를 찾고 중앙 디렉터리만 읽는다.
 * 2. 항목 수·이름(상위 경로·절대 경로)·압축비·선언된 해제 총량을 한도와 비교한다(SEC-006).
 * 3. 항목을 읽을 때 로컬 헤더 뒤 데이터를 slice로 읽어 풀고, 선언 크기 초과(폭탄)와 CRC 불일치를 거부한다.
 */

/**
 * 앱 파일(.rbak·.rpkg)을 내려받을 때 쓰는 MIME 형식. application/zip으로 내려받으면 Android(MediaStore)가
 * 확장자와 형식이 맞지 않는다며 이름 끝에 .zip을 붙여(…rbak.zip) 저장하므로 일반 이진 형식으로 둔다.
 */
export const APP_FILE_TYPE = 'application/octet-stream';

/**
 * 가져올 앱 파일 이름의 확장자 검사(SEC-005). 기기·앱이 붙이는 꼬리는 허용한다:
 * 확장자 뒤 중복 번호(`….rbak (1)`)와 Android가 붙인 `.zip`(`….rbak.zip`). 내용은 시그니처·manifest로 다시 검증한다.
 * @param {string} name
 * @param {string} ext 'rbak' | 'rpkg'
 */
export function hasAppExtension(name, ext) {
  return new RegExp(`\\.${ext}(\\s*\\(\\d+\\))?(\\.zip)?$`, 'i').test(String(name || '').trim());
}

/** ZIP 보안 한도(SRS-SEC-005/006). */
export const ZIP_LIMITS = Object.freeze({
  maxEntries: 10000,
  maxTotal: 2 * 1024 ** 3,
  maxRatio: 100,
  maxArchive: 1024 ** 3,
});

export class ZipError extends Error {
  /** @param {'corrupt'|'encrypted'|'unsupported'|'tooMany'|'bomb'|'path'|'tooLarge'} cause */
  constructor(cause) { super('zip ' + cause); this.cause = cause; }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/**
 * CRC-32(ZIP 다항식). 이어 계산하려면 앞 결과를 prev로 넘긴다.
 * @param {Uint8Array} bytes
 * @param {number} [prev]
 */
export function crc32(bytes, prev = 0) {
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 항목 이름 검사(SEC-006): 빈 이름, 절대 경로(/·\\·드라이브 문자), 상위 경로(..) 구성 요소, NUL을 거부한다.
 * @param {string} name
 */
export function safeEntryName(name) {
  if (!name || name.includes('\0') || name.includes('\\')) return false;
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return false;
  return !name.split('/').some((p) => p === '..');
}

/**
 * 중앙 디렉터리 항목 목록을 한도와 비교한다(SEC-006). 위반 시 ZipError.
 * @param {{ name: string, csize: number, size: number }[]} entries
 * @param {typeof ZIP_LIMITS} [limits]
 */
export function checkZipEntries(entries, limits = ZIP_LIMITS) {
  if (entries.length > limits.maxEntries) throw new ZipError('tooMany');
  let total = 0;
  for (const e of entries) {
    if (!safeEntryName(e.name)) throw new ZipError('path');
    total += e.size;
    if (e.size > 0 && (e.csize === 0 || e.size / e.csize > limits.maxRatio)) throw new ZipError('bomb');
  }
  if (total > limits.maxTotal) throw new ZipError('bomb');
}

/** deflate-raw 압축/해제(웹 표준 압축 스트림). @param {Uint8Array} bytes @param {'compress'|'decompress'} dir */
async function deflateRaw(bytes, dir) {
  const S = dir === 'compress' ? CompressionStream : DecompressionStream;
  const stream = new Blob([bytes]).stream().pipeThrough(new S('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * 항목 1개 인코딩(워커에서도 쓰는 순수 계산): CRC-32와 압축 데이터.
 * @param {Uint8Array} bytes
 * @param {boolean} compress
 * @returns {Promise<{ method: 0|8, crc: number, size: number, data: Uint8Array }>}
 */
export async function encodeEntry(bytes, compress) {
  const crc = crc32(bytes);
  if (compress && bytes.length > 0) {
    const data = await deflateRaw(bytes, 'compress');
    // 한도의 절반을 넘는 압축비는 저장으로 둔다(복원 때 SEC-006 압축비 검사를 넉넉히 통과하도록).
    if (data.length < bytes.length && bytes.length / data.length <= ZIP_LIMITS.maxRatio / 2) return { method: 8, crc, size: bytes.length, data };
  }
  return { method: 0, crc, size: bytes.length, data: bytes };
}

/**
 * 항목 1개 해제와 검증: 선언 크기와 다르거나 CRC가 틀리면 ZipError('corrupt'|'bomb').
 * @param {Uint8Array} data 압축 데이터
 * @param {{ method: number, size: number, crc: number }} e
 * @returns {Promise<Uint8Array>}
 */
export async function decodeEntry(data, e) {
  let out;
  if (e.method === 0) out = data;
  else if (e.method === 8) {
    try { out = await deflateRaw(data, 'decompress'); } catch { throw new ZipError('corrupt'); }
  } else throw new ZipError('unsupported');
  if (out.length > e.size) throw new ZipError('bomb');
  if (out.length !== e.size || crc32(out) !== e.crc) throw new ZipError('corrupt');
  return out;
}

const enc = new TextEncoder();

/** 현재 시각의 DOS 날짜·시간. */
function dosTime(d = new Date()) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * 스트리밍 ZIP 작성기.
 * sink.write(bytes)는 받은 바이트를 순서대로 기록한다(OPFS 쓰기 스트림, 메모리 배열 등).
 * encoder를 주면 CRC·압축을 그쪽(Web Worker)에서 한다(SRS-PRF-004).
 */
export class ZipWriter {
  /**
   * @param {{ write: (bytes: Uint8Array) => Promise<void> | void }} sink
   * @param {{ encoder?: typeof encodeEntry }} [opt]
   */
  constructor(sink, opt = {}) {
    this.sink = sink;
    this.encoder = opt.encoder || encodeEntry;
    this.offset = 0;
    /** @type {{ name: Uint8Array, method: number, crc: number, csize: number, size: number, offset: number }[]} */
    this.central = [];
    this.names = new Set();
    this.stamp = dosTime();
  }

  async #write(bytes) {
    await this.sink.write(bytes);
    this.offset += bytes.length;
  }

  /**
   * 항목 추가.
   * @param {string} name
   * @param {Uint8Array | string} content
   * @param {{ compress?: boolean, encoded?: { method: 0|8, crc: number, size: number, data: Uint8Array } }} [opt] encoded = 미리 인코딩한 결과
   */
  async add(name, content, opt = {}) {
    if (!safeEntryName(name) || this.names.has(name)) throw new ZipError('path');
    this.names.add(name);
    const bytes = typeof content === 'string' ? enc.encode(content) : content;
    const e = opt.encoded || await this.encoder(bytes, opt.compress ?? true);
    const nameB = enc.encode(name);
    if (this.offset + 30 + nameB.length + e.data.length > 0xffffffff) throw new ZipError('tooLarge');
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, e.method, true);
    h.setUint16(10, this.stamp.time, true);
    h.setUint16(12, this.stamp.date, true);
    h.setUint32(14, e.crc, true);
    h.setUint32(18, e.data.length, true);
    h.setUint32(22, e.size, true);
    h.setUint16(26, nameB.length, true);
    h.setUint16(28, 0, true);
    this.central.push({ name: nameB, method: e.method, crc: e.crc, csize: e.data.length, size: e.size, offset: this.offset });
    await this.#write(new Uint8Array(h.buffer));
    await this.#write(nameB);
    await this.#write(e.data);
  }

  /** 중앙 디렉터리·EOCD를 쓰고 전체 크기를 돌려준다. */
  async finish() {
    if (this.central.length > 0xffff) throw new ZipError('tooMany');
    const start = this.offset;
    for (const c of this.central) {
      const h = new DataView(new ArrayBuffer(46));
      h.setUint32(0, 0x02014b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(6, 20, true);
      h.setUint16(8, 0x0800, true);
      h.setUint16(10, c.method, true);
      h.setUint16(12, this.stamp.time, true);
      h.setUint16(14, this.stamp.date, true);
      h.setUint32(16, c.crc, true);
      h.setUint32(20, c.csize, true);
      h.setUint32(24, c.size, true);
      h.setUint16(28, c.name.length, true);
      h.setUint32(42, c.offset, true);
      await this.#write(new Uint8Array(h.buffer));
      await this.#write(c.name);
    }
    const size = this.offset - start;
    const e = new DataView(new ArrayBuffer(22));
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, this.central.length, true);
    e.setUint16(10, this.central.length, true);
    e.setUint32(12, size, true);
    e.setUint32(16, start, true);
    await this.#write(new Uint8Array(e.buffer));
    return this.offset;
  }
}

/** @param {Blob} blob @param {number} start @param {number} end */
const sliceBytes = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

/**
 * Blob(File)의 ZIP을 연다. 중앙 디렉터리만 읽고 SEC-006 한도를 검사한다.
 * @param {Blob} blob
 * @param {typeof ZIP_LIMITS} [limits]
 * @returns {Promise<{ names: string[], entries: Map<string, { name: string, method: number, flags: number, crc: number, csize: number, size: number, offset: number }>,
 *   raw: (name: string) => Promise<Uint8Array | null>, bytes: (name: string) => Promise<Uint8Array | null>, text: (name: string) => Promise<string | null> }>}
 */
export async function openZipBlob(blob, limits = ZIP_LIMITS) {
  if (blob.size > limits.maxArchive) throw new ZipError('tooLarge');
  const tailStart = Math.max(0, blob.size - 22 - 0xffff);
  const tail = await sliceBytes(blob, tailStart, blob.size);
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('corrupt');
  const count = tv.getUint16(eocd + 10, true);
  const cdSize = tv.getUint32(eocd + 12, true);
  const cdStart = tv.getUint32(eocd + 16, true);
  if (count > limits.maxEntries) throw new ZipError('tooMany');
  if (cdStart + cdSize > tailStart + eocd) throw new ZipError('corrupt');
  const cd = await sliceBytes(blob, cdStart, cdStart + cdSize);
  const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const dec = new TextDecoder();
  /** @type {Map<string, any>} */
  const entries = new Map();
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || dv.getUint32(p, true) !== 0x02014b50) throw new ZipError('corrupt');
    const nameLen = dv.getUint16(p + 28, true);
    const e = {
      name: dec.decode(cd.subarray(p + 46, p + 46 + nameLen)),
      flags: dv.getUint16(p + 8, true),
      method: dv.getUint16(p + 10, true),
      crc: dv.getUint32(p + 16, true),
      csize: dv.getUint32(p + 20, true),
      size: dv.getUint32(p + 24, true),
      offset: dv.getUint32(p + 42, true),
    };
    if (entries.has(e.name)) throw new ZipError('corrupt');
    entries.set(e.name, e);
    p += 46 + nameLen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  checkZipEntries([...entries.values()], limits);

  /** 압축 데이터 그대로 읽기(검증 없음). */
  async function raw(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.flags & 1) throw new ZipError('encrypted');
    const h = await sliceBytes(blob, e.offset, e.offset + 30);
    if (h.length < 30) throw new ZipError('corrupt');
    const hv = new DataView(h.buffer, h.byteOffset, h.byteLength);
    if (hv.getUint32(0, true) !== 0x04034b50) throw new ZipError('corrupt');
    const start = e.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    if (start + e.csize > blob.size) throw new ZipError('corrupt');
    return sliceBytes(blob, start, start + e.csize);
  }
  async function bytes(name) {
    const data = await raw(name);
    return data && decodeEntry(data, entries.get(name));
  }
  return {
    names: [...entries.keys()],
    entries,
    raw,
    bytes,
    text: async (name) => {
      const b = await bytes(name);
      return b ? dec.decode(b) : null;
    },
  };
}

/** SHA-256 16진 문자열. @param {Uint8Array} bytes */
export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
