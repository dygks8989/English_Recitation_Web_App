/**
 * PDF 추출(SRS-EXT-002, SRS-EXT-005): PDF.js(vendor/pdfjs, 필요할 때만 불러옴)로 페이지 순서대로 글자 조각을 읽고
 * pdfLayout.js로 줄·문단·제거 후보를 만든다.
 */
import { layoutPdf } from './pdfLayout.js';
import { DocError } from './sniff.js';

const VENDOR = new URL('../../../vendor/pdfjs/', import.meta.url);
// Node 시험에서는 PDF.js가 file: URL 대신 경로로 자원을 읽는다.
const res = (path) => {
  const u = new URL(path, VENDOR);
  return u.protocol === 'file:' ? decodeURIComponent(u.pathname) : u.href;
};
let pdfjsPromise = null;

/** PDF.js를 한 번만 불러온다. */
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(new URL('pdf.min.mjs', VENDOR).href).then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.min.mjs', VENDOR).href;
      return m;
    });
  }
  return pdfjsPromise;
}

/**
 * @param {Uint8Array} bytes
 * @param {{ onProgress?: (done: number, total: number) => void }} [opts]
 * @returns {Promise<{ blocks: import('./blocks.js').Block[], pages: number, pageChars: number[] }>}
 */
export async function extractPdf(bytes, opts = {}) {
  const pdfjs = await loadPdfjs();
  let doc;
  const task = pdfjs.getDocument({
    data: bytes.slice(), // PDF.js가 버퍼를 넘겨받아 비우므로 사본을 준다.
    cMapUrl: res('cmaps/'), cMapPacked: true,
    standardFontDataUrl: res('standard_fonts/'),
    isEvalSupported: false, useSystemFonts: false,
  });
  try {
    doc = await task.promise;
  } catch (e) {
    task.destroy();
    if (e?.name === 'PasswordException') throw new DocError('E-DOC-003', 'encrypted');
    throw new DocError('E-DOC-003', 'corrupt');
  }
  try {
    const pageItems = [];
    const heights = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      heights.push(vp.height);
      const tc = await page.getTextContent();
      pageItems.push(tc.items.filter((it) => 'str' in it).map((it) => {
        const [a, b, , , e, f] = it.transform;
        const size = Math.hypot(a, b) || it.height || 10;
        return { str: it.str, x: e, y: vp.height - f, w: it.width, size };
      }));
      page.cleanup();
      opts.onProgress?.(p, doc.numPages);
    }
    const { blocks, pageChars } = layoutPdf(pageItems, heights);
    return { blocks, pages: doc.numPages, pageChars };
  } catch (e) {
    if (e instanceof DocError) throw e;
    throw new DocError('E-DOC-003', 'corrupt');
  } finally {
    task.destroy();
  }
}
