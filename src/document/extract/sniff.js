/**
 * 파일 형식·크기 검증(SRS-DOC-003, SRS-DOC-004, SRS-DOC-005). 파서를 부르기 전에 실행한다.
 *
 * 판정 기준
 * - 확장자: .txt .pdf .docx .hwpx만 지원. .hwp .doc는 변환 안내(E-DOC-001), 그 밖은 미지원(E-DOC-001).
 * - 크기: 0바이트 거부, 한도 초과는 내용을 읽기 전에 File.size로 거부(E-DOC-004).
 * - 시그니처: PDF 선두 "%PDF-", DOCX = ZIP + [Content_Types].xml + word/document.xml,
 *   HWPX = ZIP + mimetype 값 application/hwp+zip, TXT = UTF-16 BOM·패턴이거나 NUL 바이트 비율 1% 미만.
 *   확장자와 어긋나면 E-DOC-002.
 */
import { isZip, openZip, ZipError } from './zip.js';
import { nulRatio } from './txt.js';

export const SUPPORTED = Object.freeze(['txt', 'pdf', 'docx', 'hwpx']);
const LEGACY = Object.freeze({ hwp: 'hwpx', doc: 'docx' });

/** 문서 오류. key는 ko.json의 'doc.err.*', code는 화면에 함께 보이는 오류 코드. */
export class DocError extends Error {
  /**
   * @param {string} code E-DOC-001 등
   * @param {string} cause ko.json 'doc.cause.*' 접미사
   * @param {Record<string, any>} [params]
   */
  constructor(code, cause, params = {}) { super(`${code} ${cause}`); this.code = code; this.cause = cause; this.params = params; }
}

/** 파일 이름의 소문자 확장자(점 제외). */
export function extOf(name) {
  const m = /\.([^./\\]+)$/.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

/**
 * 크기·확장자 검사(내용을 읽기 전).
 * @param {{ name: string, size: number }} file
 * @param {number} maxBytes
 * @returns {'txt'|'pdf'|'docx'|'hwpx'}
 */
export function precheck(file, maxBytes) {
  const ext = extOf(file.name);
  if (LEGACY[ext]) throw new DocError('E-DOC-001', 'legacy', { ext, target: LEGACY[ext].toUpperCase() });
  if (!SUPPORTED.includes(ext)) throw new DocError('E-DOC-001', 'unsupported', { ext: ext || '?' });
  if (file.size === 0) throw new DocError('E-DOC-004', 'empty');
  if (file.size > maxBytes) throw new DocError('E-DOC-004', 'tooBig', { max: Math.round(maxBytes / 1048576) });
  return /** @type {any} */ (ext);
}

const isUtf16 = (b) => (b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff) || utf16Pattern(b);
function utf16Pattern(b) {
  const n = Math.min(b.length, 4096) & ~1;
  if (n < 4) return false;
  let even = 0, odd = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) (i % 2 ? odd++ : even++);
  const half = n / 2;
  return (odd / half > 0.3 && even / half < 0.05) || (even / half > 0.3 && odd / half < 0.05);
}

/**
 * 시그니처 검사. 통과하면 ZIP 형식은 열어 둔 zip을 함께 돌려준다(다시 열지 않게).
 * @param {'txt'|'pdf'|'docx'|'hwpx'} ext
 * @param {Uint8Array} bytes
 * @returns {Promise<{ zip?: ReturnType<typeof openZip> }>}
 */
export async function verifySignature(ext, bytes) {
  const mismatch = () => new DocError('E-DOC-002', 'mismatch', { ext: ext.toUpperCase() });
  if (ext === 'pdf') {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
    if (!head.startsWith('%PDF-')) throw mismatch();
    return {};
  }
  if (ext === 'txt') {
    if (isZip(bytes) || new TextDecoder('latin1').decode(bytes.subarray(0, 5)) === '%PDF-') throw mismatch();
    if (!isUtf16(bytes) && nulRatio(bytes) >= 0.01) throw mismatch();
    return {};
  }
  if (!isZip(bytes)) throw mismatch();
  let zip;
  try { zip = openZip(bytes); } catch (e) { throw new DocError('E-DOC-003', e instanceof ZipError && ['encrypted', 'unsafe'].includes(e.cause) ? e.cause : 'corrupt'); }
  if (ext === 'docx') {
    if (!zip.has('[Content_Types].xml') || !zip.has('word/document.xml')) throw mismatch();
  } else {
    let mime;
    try { mime = (await zip.text('mimetype'))?.trim(); } catch (e) { throw new DocError('E-DOC-003', e instanceof ZipError && e.cause === 'encrypted' ? 'encrypted' : 'corrupt'); }
    if (mime !== 'application/hwp+zip') throw mismatch();
  }
  return { zip };
}
