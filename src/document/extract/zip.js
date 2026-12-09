/**
 * 최소 ZIP 리더(DOCX·HWPX용, 외부 라이브러리 없음).
 *
 * 처리 로직:
 * 1. 파일 끝에서 중앙 디렉터리 끝 레코드(EOCD, 서명 0x06054b50)를 찾는다(주석 최대 64KB까지 역탐색).
 * 2. EOCD가 가리키는 중앙 디렉터리를 읽어 항목 이름·압축 방식·크기·로컬 헤더 위치를 얻는다.
 * 3. 항목을 읽을 때 로컬 헤더(0x04034b50)의 이름·추가 필드 길이를 건너뛰어 데이터 위치를 구한다.
 * 4. 압축 방식 0(저장)은 그대로, 8(deflate)은 DecompressionStream('deflate-raw')로 푼다.
 * 암호화 플래그(bit 0)가 있으면 'encrypted', 구조가 깨졌으면 'corrupt' 오류를 낸다(SRS-ERR-002).
 * 항목 수·이름(상위·절대 경로)·압축비·해제 총량은 data의 ZIP 한도(SRS-SEC-006)로 검사해 'unsafe'로 거부하고,
 * 실제 해제 크기가 선언보다 크면(압축 폭탄) 역시 'unsafe'로 거부한다.
 */
import { checkZipEntries } from '../../data/index.js';

export class ZipError extends Error {
  /** @param {'corrupt'|'encrypted'|'unsupported'|'unsafe'} cause */
  constructor(cause) { super('zip ' + cause); this.cause = cause; }
}

/** ZIP 로컬 헤더 서명(PK\x03\x04)으로 시작하는지. */
export function isZip(bytes) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * ZIP을 연다.
 * @param {Uint8Array} bytes
 * @returns {{ names: string[], has: (name: string) => boolean, bytes: (name: string) => Promise<Uint8Array|null>, text: (name: string) => Promise<string|null> }}
 */
export function openZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipError('corrupt');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  /** @type {Map<string, { method: number, flags: number, csize: number, size: number, offset: number }>} */
  const entries = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== 0x02014b50) throw new ZipError('corrupt');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method, flags, csize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  try {
    checkZipEntries([...entries].map(([name, e]) => ({ name, csize: e.csize, size: e.size })));
  } catch {
    throw new ZipError('unsafe');
  }

  async function read(name) {
    const e = entries.get(name);
    if (!e) return null;
    if (e.flags & 1) throw new ZipError('encrypted');
    if (e.offset + 30 > bytes.length || dv.getUint32(e.offset, true) !== 0x04034b50) throw new ZipError('corrupt');
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    if (start + e.csize > bytes.length) throw new ZipError('corrupt');
    const data = bytes.subarray(start, start + e.csize);
    if (e.method === 0) return data;
    if (e.method !== 8) throw new ZipError('unsupported');
    let out;
    try {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      out = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      throw new ZipError('corrupt');
    }
    if (out.length > e.size) throw new ZipError('unsafe');
    return out;
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    bytes: read,
    text: async (name) => {
      const b = await read(name);
      return b ? new TextDecoder().decode(b) : null;
    },
  };
}
