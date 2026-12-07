/**
 * document 모듈 공개 인터페이스: 원문 등록·구조화·조회.
 */
import { transaction, getAll, get, newId, now, promisify, KeyedError, STORES } from '../data/index.js';
import { normalizeWhitespace, splitParagraphs } from './normalize.js';
import { splitSentences } from './segment.js';

export { normalizeWhitespace, splitParagraphs } from './normalize.js';
export { splitSentences, ABBREVIATIONS } from './segment.js';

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
 * 직접 입력 원문을 등록한다. 문서·문단·문장·패키지를 단일 트랜잭션으로 저장한다(SRS-TXT-014, SRS-PKG-001).
 * @param {{ text: string, title: string, author?: string, description?: string, category?: string, source?: string }} input
 * @returns {Promise<{ documentId: string, packageId: string, sentenceCount: number }>}
 */
export async function registerText(input) {
  const problem = validateRegistration(input);
  if (problem) throw new KeyedError(problem.key, problem.params);
  const { paragraphs, sentenceCount } = structureText(input.text);
  if (sentenceCount === 0) throw new KeyedError('register.err.noSentence');
  const t = now();
  const doc = {
    id: newId(), title: input.title.trim(), author: input.author?.trim() || '', description: input.description?.trim() || '',
    category: input.category?.trim() || '', source: input.source?.trim() || '', file_name: null, file_hash: null,
    original_path: null, sentence_count: sentenceCount, created_at: t, updated_at: t,
  };
  const pkg = { id: newId(), document_id: doc.id, name: doc.title, description: '', category: doc.category, tags: [], settings_json: {}, created_at: t, updated_at: t, last_studied_at: null };
  await transaction([STORES.documents, STORES.paragraphs, STORES.sentences, STORES.packages], 'readwrite', async (tx) => {
    tx.objectStore(STORES.documents).put(doc);
    let order = 0;
    paragraphs.forEach((p, pi) => {
      const para = { id: newId(), document_id: doc.id, parent_id: null, parent_type: null, order_no: pi, block_type: 'paragraph', content: p.text };
      tx.objectStore(STORES.paragraphs).put(para);
      for (const text of p.sentences) {
        tx.objectStore(STORES.sentences).put({ id: newId(), document_id: doc.id, paragraph_id: para.id, order_no: order++, text, deleted_at: null, merged_from: null });
      }
    });
    await promisify(tx.objectStore(STORES.packages).put(pkg));
  });
  return { documentId: doc.id, packageId: pkg.id, sentenceCount };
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
 * @returns {Promise<{ doc: any, paragraphs: { id: string, order_no: number, sentences: any[] }[], sentences: any[] } | null>}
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
    .map((p) => ({ id: p.id, order_no: p.order_no, sentences: live.filter((s) => s.paragraph_id === p.id) }));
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
