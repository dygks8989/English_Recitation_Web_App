/**
 * document 모듈 공개 인터페이스: 원문 등록·구조화·조회.
 */
import { transaction, getAll, get, newId, now, promisify, KeyedError, STORES, saveFile } from '../data/index.js';
import { normalizeWhitespace, splitParagraphs } from './normalize.js';
import { splitSentences } from './segment.js';

export { normalizeWhitespace, splitParagraphs } from './normalize.js';
export { splitSentences, ABBREVIATIONS } from './segment.js';
export { extractFile, summarize, DocError, extOf, SUPPORTED, IMAGE_PDF } from './extract/index.js';

/** 입력·메타 필드 길이 제한(SRS-DOC-001, SRS-DOC-006). */
export const LIMITS = Object.freeze({
  textMax: 500_000, title: 200, author: 100, description: 2000, category: 50, source: 500,
});

/**
 * 원문 텍스트를 문단·문장 구조로 변환한다(저장 없음).
 * @param {string} text
 * @returns {{ paragraphs: { text: string, sentences: string[] }[], sentenceCount: number }}
 */
export function structureText(text) {
  const paragraphs = splitParagraphs(normalizeWhitespace(text)).map((p) => ({ text: p, sentences: splitSentences(p) }));
  return { paragraphs, sentenceCount: paragraphs.reduce((n, p) => n + p.sentences.length, 0) };
}

/**
 * 제목 자동 제안: 첫 줄(최대 60자, 단어 경계에서 자름).
 * @param {string} text
 */
export function suggestTitle(text) {
  const first = text.trim().split('\n')[0]?.trim() || '';
  if (first.length <= 60) return first;
  const cut = first.slice(0, 60);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).trim() + '…';
}

/**
 * 입력 검증. 문제가 있으면 ko.json 키와 치환값을 반환한다.
 * @param {{ text: string, title: string, author?: string, description?: string, category?: string, source?: string }} input
 * @returns {{ key: string, params?: Record<string, string|number> } | null}
 */
export function validateRegistration(input) {
  if (!input.text || !input.text.trim()) return { key: 'register.err.empty' };
  if (input.text.length > LIMITS.textMax) return { key: 'register.err.tooLong', params: { max: LIMITS.textMax.toLocaleString() } };
  if (!input.title || !input.title.trim()) return { key: 'register.err.title' };
  for (const k of ['title', 'author', 'description', 'category', 'source']) {
    if ((input[k] || '').length > LIMITS[k]) return { key: 'register.err.field', params: { field: k, max: LIMITS[k] } };
  }
  return null;
}

/**
 * @typedef {{ block_type: 'heading'|'paragraph'|'list'|'table', level?: number, text: string, sentences: string[] }} StructParagraph
 */

/**
 * 추출 블록을 문단·문장 구조로 바꾼다(저장 없음). 미리보기 선택(표·머리글/바닥글·각주 포함, 제거 후보 제외)을 반영한다.
 * 제목 블록은 문장을 만들지 않고(구조 정보), 표는 행 하나를 문단 하나로, 셀마다 문장을 나눈다.
 * @param {import('./extract/blocks.js').Block[]} blocks
 * @param {{ includeTables?: boolean, includeHeaderFooter?: boolean, includeFootnotes?: boolean, removeCandidates?: boolean }} [opt]
 * @returns {{ paragraphs: StructParagraph[], sentenceCount: number }}
 */
export function structureBlocks(blocks, opt = {}) {
  const o = { includeTables: true, includeHeaderFooter: false, includeFootnotes: false, removeCandidates: true, ...opt };
  /** @type {StructParagraph[]} */
  const paragraphs = [];
  const sentencesOf = (t) => splitParagraphs(normalizeWhitespace(t)).flatMap(splitSentences);
  for (const b of blocks) {
    if (b.candidate && o.removeCandidates) continue;
    if ((b.origin === 'header' || b.origin === 'footer') && !o.includeHeaderFooter) continue;
    if (b.origin === 'footnote' && !o.includeFootnotes) continue;
    if (b.type === 'table') {
      if (!o.includeTables) continue;
      for (const row of b.rows || []) {
        const cells = row.filter(Boolean);
        const sentences = cells.flatMap(sentencesOf);
        if (sentences.length) paragraphs.push({ block_type: 'table', text: cells.join('\t'), sentences });
      }
      continue;
    }
    const text = normalizeWhitespace(b.text).trim();
    if (!text) continue;
    if (b.type === 'heading') paragraphs.push({ block_type: 'heading', level: b.level || 1, text, sentences: [] });
    else {
      const sentences = sentencesOf(text);
      if (sentences.length) paragraphs.push({ block_type: b.type === 'list' ? 'list' : 'paragraph', text, sentences });
    }
  }
  return { paragraphs, sentenceCount: paragraphs.reduce((n, p) => n + p.sentences.length, 0) };
}

/**
 * 직접 입력 원문을 등록한다.
 * @param {{ text: string, title: string, author?: string, description?: string, category?: string, source?: string }} input
 * @returns {Promise<{ documentId: string, packageId: string, sentenceCount: number }>}
 */
export async function registerText(input) {
  const problem = validateRegistration(input);
  if (problem) throw new KeyedError(problem.key, problem.params);
  const { paragraphs } = structureText(input.text);
  return registerDocument(input, paragraphs.map((p) => ({ block_type: 'paragraph', text: p.text, sentences: p.sentences })));
}

/**
 * 문서를 등록한다. 원본 파일이 있으면 OPFS originals/에 먼저 저장하고(SRS-DAT-009),
 * 문서·문단·문장·패키지는 단일 트랜잭션으로 저장한다(SRS-TXT-014, SRS-PKG-001).
 * @param {{ title: string, author?: string, description?: string, category?: string, source?: string }} meta
 * @param {StructParagraph[]} paragraphs
 * @param {{ file?: Blob, fileName?: string, fileHash?: string }} [origin]
 * @returns {Promise<{ documentId: string, packageId: string, sentenceCount: number }>}
 */
export async function registerDocument(meta, paragraphs, origin = {}) {
  const problem = validateMeta(meta);
  if (problem) throw new KeyedError(problem.key, problem.params);
  const sentenceCount = paragraphs.reduce((n, p) => n + p.sentences.length, 0);
  if (sentenceCount === 0) throw new KeyedError('register.err.noSentence');
  const t = now();
  const doc = {
    id: newId(), title: meta.title.trim(), author: meta.author?.trim() || '', description: meta.description?.trim() || '',
    category: meta.category?.trim() || '', source: meta.source?.trim() || '', file_name: origin.fileName || null, file_hash: origin.fileHash || null,
    original_path: null, original_file_id: null, sentence_count: sentenceCount, created_at: t, updated_at: t,
  };
  if (origin.file) {
    try {
      const f = await saveFile('originals', origin.file, { ownerType: 'document', ownerId: doc.id });
      doc.original_path = f.opfs_path;
      doc.original_file_id = f.id;
    } catch { /* OPFS 미지원·실패: 원본 없이 텍스트만 등록 */ }
  }
  const pkg = { id: newId(), document_id: doc.id, name: doc.title, description: '', category: doc.category, tags: [], settings_json: {}, created_at: t, updated_at: t, last_studied_at: null };
  await transaction([STORES.documents, STORES.paragraphs, STORES.sentences, STORES.packages], 'readwrite', async (tx) => {
    tx.objectStore(STORES.documents).put(doc);
    let order = 0;
    paragraphs.forEach((p, pi) => {
      const para = { id: newId(), document_id: doc.id, parent_id: null, parent_type: null, order_no: pi, block_type: p.block_type || 'paragraph', level: p.level ?? null, content: p.text };
      tx.objectStore(STORES.paragraphs).put(para);
      for (const text of p.sentences) {
        tx.objectStore(STORES.sentences).put({ id: newId(), document_id: doc.id, paragraph_id: para.id, order_no: order++, text, deleted_at: null, merged_from: null });
      }
    });
    await promisify(tx.objectStore(STORES.packages).put(pkg));
  });
  return { documentId: doc.id, packageId: pkg.id, sentenceCount };
}

/** 문서 정보 필드 검증(SRS-DOC-006). */
export function validateMeta(meta) {
  if (!meta.title || !meta.title.trim()) return { key: 'register.err.title' };
  for (const k of ['title', 'author', 'description', 'category', 'source']) {
    if ((meta[k] || '').length > LIMITS[k]) return { key: 'register.err.field', params: { field: k, max: LIMITS[k] } };
  }
  return null;
}

/** SHA-256 16진 문자열. */
export async function sha256Hex(bytes) {
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 중복 판정 기준(SRS-DOC-007). */
export const SIMILAR_THRESHOLD = 0.9;

/**
 * 단어 5-gram 집합(정규화: 소문자, 영숫자·아포스트로피만). 5단어 미만이면 전체를 하나로 본다.
 * @param {string} text
 * @returns {Set<string>}
 */
export function shingles(text, n = 5) {
  const w = text.toLowerCase().match(/[a-z0-9']+/g) || [];
  const out = new Set();
  if (w.length && w.length < n) out.add(w.join(' '));
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/** Jaccard 유사도. */
export function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  let inter = 0;
  for (const x of small) if (big.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/**
 * 기존 문서와의 중복 판정(SRS-DOC-007). 같은 SHA-256이면 'same', 5-gram Jaccard ≥ 0.90이면 'similar'.
 * @param {{ hash?: string|null, text: string }} input text = 등록할 문장들을 이은 정규화 텍스트
 * @returns {Promise<{ doc: any, kind: 'same'|'similar', similarity: number }[]>} 유사도 높은 순
 */
export async function findDuplicates(input) {
  const [docs, sents] = await Promise.all([getAll(STORES.documents), getAll(STORES.sentences)]);
  const byDoc = new Map();
  for (const s of sents) {
    if (s.deleted_at) continue;
    if (!byDoc.has(s.document_id)) byDoc.set(s.document_id, []);
    byDoc.get(s.document_id).push(s);
  }
  const mine = shingles(input.text);
  const out = [];
  for (const doc of docs) {
    if (input.hash && doc.file_hash === input.hash) { out.push({ doc, kind: 'same', similarity: 1 }); continue; }
    const text = (byDoc.get(doc.id) || []).sort((a, b) => a.order_no - b.order_no).map((s) => s.text).join(' ');
    const sim = jaccard(mine, shingles(text));
    if (sim >= SIMILAR_THRESHOLD) out.push({ doc, kind: 'similar', similarity: sim });
  }
  return out.sort((a, b) => b.similarity - a.similarity);
}

/** 기존 분류 목록(SRS-DOC-006 분류 선택). */
export async function listCategories() {
  const docs = await getAll(STORES.documents);
  return [...new Set(docs.map((d) => d.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

/**
 * 패키지 목록(최근 수정순)과 원문 정보.
 * @returns {Promise<{ pkg: any, doc: any }[]>}
 */
export async function listPackages() {
  const [pkgs, docs] = await Promise.all([getAll(STORES.packages), getAll(STORES.documents)]);
  const byId = new Map(docs.map((d) => [d.id, d]));
  return pkgs
    .map((pkg) => ({ pkg, doc: byId.get(pkg.document_id) }))
    .filter((x) => x.doc)
    .sort((a, b) => (b.pkg.last_studied_at || b.pkg.updated_at).localeCompare(a.pkg.last_studied_at || a.pkg.updated_at));
}

/**
 * 뷰어용 문서 구조를 읽는다.
 * @param {string} documentId
 * @returns {Promise<{ doc: any, paragraphs: { id: string, order_no: number, block_type: string, level: number|null, content: string, sentences: any[] }[], sentences: any[] } | null>}
 */
export async function loadDocument(documentId) {
  const doc = await get(STORES.documents, documentId);
  if (!doc) return null;
  const [paras, sents] = await Promise.all([
    getAll(STORES.paragraphs, { index: 'document_id', query: documentId }),
    getAll(STORES.sentences, { index: 'document_id', query: documentId }),
  ]);
  const live = sents.filter((s) => !s.deleted_at).sort((a, b) => a.order_no - b.order_no);
  const paragraphs = paras.sort((a, b) => a.order_no - b.order_no)
    .map((p) => ({ id: p.id, order_no: p.order_no, block_type: p.block_type || 'paragraph', level: p.level ?? null, content: p.content, sentences: live.filter((s) => s.paragraph_id === p.id) }));
  return { doc, paragraphs, sentences: live };
}

/**
 * 문서의 학습 패키지를 찾는다(원문 1:1, SRS-PKG-002).
 * @param {string} documentId
 */
export async function getPackageByDocument(documentId) {
  const [pkg] = await getAll(STORES.packages, { index: 'document_id', query: documentId });
  return pkg || null;
}

/**
 * 마지막 열람·재생 위치(문장 단위)를 저장한다(SRS-VWR-001). 자동 저장(SRS-REL-008)에서 호출한다.
 * @param {string} documentId
 * @param {string} sentenceId
 */
export async function saveReadingPosition(documentId, sentenceId) {
  await transaction([STORES.packages], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.packages);
    const [pkg] = await promisify(os.index('document_id').getAll(documentId));
    if (!pkg) return;
    pkg.last_position = { sentence_id: sentenceId };
    pkg.last_studied_at = now();
    await promisify(os.put(pkg));
  });
}

/**
 * 학습 패키지 조회.
 * @param {string} packageId
 */
export async function getPackage(packageId) {
  return (await get(STORES.packages, packageId)) || null;
}

/**
 * 패키지와 원문 구조를 함께 읽는다(콘텐츠 편집·학습 화면용).
 * @param {string} packageId
 * @returns {Promise<{ pkg: any, doc: any, sentences: any[], order: Map<string, number>, byId: Map<string, any> } | null>}
 */
export async function loadPackageText(packageId) {
  const pkg = await getPackage(packageId);
  if (!pkg) return null;
  const data = await loadDocument(pkg.document_id);
  if (!data) return null;
  return {
    pkg, doc: data.doc, sentences: data.sentences,
    order: new Map(data.sentences.map((s, i) => [s.id, i])),
    byId: new Map(data.sentences.map((s) => [s.id, s])),
  };
}
