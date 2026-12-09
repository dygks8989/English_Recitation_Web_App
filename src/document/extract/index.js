/**
 * 파일 텍스트 추출 진입점(SRS-DOC-002~005, SRS-EXT-001~008).
 * 검증 순서: 크기·확장자(내용 읽기 전) → 시그니처 → 형식별 파서. 파서는 시그니처 검증을 통과한 뒤에만 부른다.
 */
import { precheck, verifySignature, DocError, extOf, SUPPORTED } from './sniff.js';
import { decodeText } from './txt.js';
import { extractDocx } from './docx.js';
import { extractHwpx } from './hwpx.js';
import { extractPdf } from './pdf.js';
import { ZipError } from './zip.js';
import { normalizeWhitespace, splitParagraphs } from '../normalize.js';

export { DocError, extOf, SUPPORTED } from './sniff.js';

/** 이미지 PDF 판정 기준(SRS-EXT-005): 페이지당 20자 미만 페이지가 80% 이상. */
export const IMAGE_PDF = Object.freeze({ minChars: 20, ratio: 0.8 });
/** 추출 시간 한도(처리 시간 초과 E-EXT-001). */
export const EXTRACT_TIMEOUT_MS = 120_000;

/**
 * @typedef {{
 *   format: 'txt'|'pdf'|'docx'|'hwpx', encoding?: string, blocks: import('./blocks.js').Block[],
 *   pages: number|null, emptyPages: number[], bytes: Uint8Array,
 * }} Extracted
 */

/**
 * 파일 하나를 검증하고 텍스트를 추출한다. 실패하면 DocError를 던진다(code·cause로 안내 문구를 고른다).
 * @param {File|{ name: string, size: number, arrayBuffer: () => Promise<ArrayBuffer> }} file
 * @param {{ maxBytes: number, onProgress?: (done: number, total: number) => void, timeoutMs?: number }} opts
 * @returns {Promise<Extracted>}
 */
export async function extractFile(file, opts) {
  const format = precheck(file, opts.maxBytes);
  let bytes;
  try { bytes = new Uint8Array(await file.arrayBuffer()); } catch { throw new DocError('E-DOC-003', 'unreadable'); }
  if (bytes.length !== file.size) throw new DocError('E-DOC-003', 'truncated');
  const { zip } = await verifySignature(format, bytes);

  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new DocError('E-EXT-001', 'timeout')), opts.timeoutMs ?? EXTRACT_TIMEOUT_MS); });
  try {
    const result = await Promise.race([parse(format, bytes, zip, opts), timeout]);
    if (!result.blocks.some((b) => !b.origin && !b.candidate)) throw new DocError('E-EXT-001', 'empty');
    return { format, bytes, ...result };
  } catch (e) {
    if (e instanceof DocError) throw e;
    if (e instanceof ZipError) throw new DocError('E-DOC-003', ['encrypted', 'unsafe'].includes(e.cause) ? e.cause : 'corrupt');
    throw new DocError('E-DOC-003', 'corrupt');
  } finally {
    clearTimeout(timer);
  }
}

async function parse(format, bytes, zip, opts) {
  if (format === 'txt') {
    const dec = decodeText(bytes);
    if (!dec) throw new DocError('E-EXT-001', 'encoding');
    const blocks = splitParagraphs(normalizeWhitespace(dec.text)).map((text) => ({ type: 'paragraph', text }));
    return { encoding: dec.encoding, blocks, pages: null, emptyPages: [] };
  }
  if (format === 'docx') return { blocks: await extractDocx(zip), pages: null, emptyPages: [] };
  if (format === 'hwpx') return { blocks: await extractHwpx(zip), pages: null, emptyPages: [] };
  const pdf = await extractPdf(bytes, opts);
  const empty = pdf.pageChars.map((n, i) => (n < IMAGE_PDF.minChars ? i + 1 : 0)).filter(Boolean);
  if (pdf.pages > 0 && empty.length / pdf.pages >= IMAGE_PDF.ratio) throw new DocError('E-EXT-002', 'imagePdf');
  return { blocks: pdf.blocks, pages: pdf.pages, emptyPages: empty };
}

/**
 * 미리보기 요약(SRS-EXT-007): 추출 문자 수·블록 수·페이지 수.
 * @param {Extracted} x
 */
export function summarize(x) {
  return {
    chars: x.blocks.reduce((n, b) => n + b.text.length, 0),
    blocks: x.blocks.length,
    pages: x.pages,
    candidates: x.blocks.filter((b) => b.candidate).length,
    tables: x.blocks.filter((b) => b.type === 'table').length,
    headerFooter: x.blocks.filter((b) => b.origin === 'header' || b.origin === 'footer').length,
    footnotes: x.blocks.filter((b) => b.origin === 'footnote').length,
  };
}
