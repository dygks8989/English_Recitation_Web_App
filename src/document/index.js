/**
 * document 모듈 공개 인터페이스: 원문 등록·구조화·조회.
 */
import { transaction, getAll, get, newId, now, promisify, KeyedError, STORES, saveFile, log } from '../data/index.js';
import { normalizeWhitespace, splitParagraphs, splitParagraphBlocks } from './normalize.js';
import { splitSentences } from './segment.js';
import { detectHeadings, normalizeLevels, matchPattern, titleScore } from './headings.js';
import { fromStructure, fromRecords, toRecords, chapterTree } from './structure.js';

export { normalizeWhitespace, splitParagraphs, fixPunctSpacing } from './normalize.js';
export { splitSentences, ABBREVIATIONS } from './segment.js';
export { extractFile, summarize, DocError, extOf, SUPPORTED, IMAGE_PDF } from './extract/index.js';
export { detectHeadings, matchPattern, looksLikeTitle } from './headings.js';
export * as structure from './structure.js';
export { listNotes, updateNotes, listHighlightSets, removeHighlightSet, HIGHLIGHT_COLORS, NOTE_MAX } from './notes.js';
export {
  listTranslations, translatedCounts, pickTranslation, saveMachineTranslations, saveUserTranslation,
  buildTranslationText, buildPlainText, USER_TRANSLATION_MAX,
} from './translations.js';
import { reconcileTranslationsInTx } from './translations.js';
export { readRate, isFinished, getReading, listReading, setBookmark, getSummary, saveSummary, summaryIds, SUMMARY_MAX } from './reading.js';
export { searchSentences, searchRegex, matchSentences, QUERY_MAX } from './search.js';
import { searchRegex as _searchRegex, matchSentences as _matchSentences } from './search.js';

/**
 * 모든 패키지 본문에서 찾기(SRS-PKG-017). 문장 저장소를 커서로 한 번 훑는다(휴지통·병합 문장 제외).
 * @param {string} query
 * @param {{ wholeWord?: boolean, caseSensitive?: boolean, limit?: number }} [opt]
 */
export async function searchAllText(query, opt = {}) {
  const re = _searchRegex(query, opt);
  if (!re) return { hits: [], perDoc: new Map(), total: 0 };
  const rows = await transaction([STORES.sentences], 'readonly', (tx) => promisify(tx.objectStore(STORES.sentences).getAll()));
  return _matchSentences(rows.filter((s) => !s.deleted_at && !s.merged_into), re, opt.limit ?? 300);
}

/** 입력·메타 필드 길이 제한(SRS-DOC-001, SRS-DOC-006). */
export const LIMITS = Object.freeze({
  textMax: 500_000, title: 200, author: 100, description: 2000, category: 50, source: 500,
});

/**
 * 원문 텍스트를 문단·문장 구조로 변환한다(저장 없음). 제목·장·절을 자동 인식한다(SRS-TXT-007/008).
 * @param {string} text
 * @param {{ detect?: boolean }} [opt] detect: false면 장·절 인식 없이 문단·문장만 나눈다(구조 편집 본문 추가)
 * @returns {{ paragraphs: StructParagraph[], sentenceCount: number, paragraphCount: number }}
 */
export function structureText(text, opt = {}) {
  if (opt.detect === false) return withCounts(splitParagraphs(normalizeWhitespace(text)).map((p) => ({ block_type: 'paragraph', text: p, sentences: splitSentences(p) })));
  // 제목 인식 단서: 본문 위에 붙은 제목 줄은 떼어 내고(split), 앞 빈 줄 수(gapBefore)를 넘긴다.
  const blocks = splitParagraphBlocks(normalizeWhitespace(text));
  const paragraphs = blocks.map((b) => ({ block_type: 'paragraph', text: b.text, sentences: splitSentences(b.text) }));
  return withCounts(applyDetection(paragraphs, true, blocks.map((b) => ({ gapBefore: b.gapBefore, split: b.split }))));
}

const withCounts = (paragraphs) => ({
  paragraphs,
  sentenceCount: paragraphs.reduce((n, p) => n + p.sentences.length, 0),
  paragraphCount: paragraphs.filter((p) => p.block_type !== 'heading').length,
});

/**
 * 문단 목록에 장·절 인식을 적용한다. 패턴 제목은 제목 문단으로 바꾸고, 장:절 표기 문단 앞에는 장·절 제목을 넣는다.
 * @param {StructParagraph[]} paragraphs
 * @param {boolean} useTitleHeuristic 원본 제목 정보가 없을 때 true
 * @param {({ gapBefore?: number, split?: boolean, emph?: boolean } | undefined)[]} [meta] 문단별 제목 단서(앞 빈 줄 수·떼어 낸 줄·굵게/가운데)
 * @param {number} [levelBase] 찾은 제목 레벨에 더할 값(원본 제목 아래에 둘 때)
 * @returns {StructParagraph[]}
 */
function applyDetection(paragraphs, useTitleHeuristic, meta = [], levelBase = 0) {
  const plain = paragraphs.map((p) => (p.block_type === 'paragraph' ? p.text : ''));
  const { headings, verses } = detectHeadings(plain, { useTitleHeuristic, meta });
  const out = [];
  let chapter = null;
  paragraphs.forEach((p, i) => {
    // "Chapter 1. The Little Prince"처럼 번호 뒤 마침표로 문장이 둘로 나뉘어도, 장·절 패턴에 맞는 짧은 줄은 제목으로 본다.
    const titleLike = p.sentences.length <= 1 || (p.text.length <= 100 && !!matchPattern(p.text));
    const hd = p.block_type === 'paragraph' && titleLike ? headings[i] : null;
    if (hd?.skip) return; // 앞 장 번호 줄의 제목으로 합쳐졌다
    if (hd) { out.push({ block_type: 'heading', level: Math.min(hd.level + levelBase, 3), number: hd.number, text: hd.title, sentences: [] }); return; }
    const v = verses[i];
    if (v) {
      if (v.chapter !== chapter) { chapter = v.chapter; out.push({ block_type: 'heading', level: 1, number: v.chapter, text: '', sentences: [] }); }
      out.push({ block_type: 'heading', level: 2, number: v.number, text: '', sentences: [] });
    }
    out.push(p);
  });
  return out;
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
 * @typedef {{ block_type: 'heading'|'paragraph'|'list'|'table', level?: number, number?: string, text: string, sentences: string[] }} StructParagraph
 */

/**
 * 추출 블록을 문단·문장 구조로 바꾼다(저장 없음). 미리보기 선택(표·머리글/바닥글·각주 포함, 제거 후보 제외)을 반영한다.
 * 제목 블록은 문장을 만들지 않고(구조 정보), 표는 행 하나를 문단 하나로, 셀마다 문장을 나눈다.
 * @param {import('./extract/blocks.js').Block[]} blocks
 * @param {{ includeTables?: boolean, includeHeaderFooter?: boolean, includeFootnotes?: boolean, removeCandidates?: boolean }} [opt]
 * @returns {{ paragraphs: StructParagraph[], sentenceCount: number, paragraphCount: number }}
 */
export function structureBlocks(blocks, opt = {}) {
  const o = { includeTables: true, includeHeaderFooter: false, includeFootnotes: false, removeCandidates: true, ...opt };
  /** @type {StructParagraph[]} */
  const paragraphs = [];
  /** 문단별 제목 단서: 굵게·가운데(emph), 쪽이 바뀐 첫 문단(gapBefore 2) */
  const meta = [];
  let lastPage = null;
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
        if (sentences.length) { paragraphs.push({ block_type: 'table', text: cells.join('\t'), sentences }); meta.push(undefined); }
      }
      continue;
    }
    const text = normalizeWhitespace(b.text).trim();
    if (!text) continue;
    const pageBreak = b.page != null && lastPage != null && b.page !== lastPage;
    if (b.page != null) lastPage = b.page;
    if (b.type === 'heading') { paragraphs.push({ block_type: 'heading', level: b.level || 1, text, sentences: [] }); meta.push(undefined); }
    else {
      const sentences = sentencesOf(text);
      if (sentences.length) { paragraphs.push({ block_type: b.type === 'list' ? 'list' : 'paragraph', text, sentences }); meta.push({ emph: !!b.emph, gapBefore: pageBreak ? 2 : 0 }); }
    }
  }
  // 번호만 있는 원본 제목("UNIT 1") 바로 다음의 짧은 제목 줄("Meeting People")은 한 제목으로 합친다(v0.34.0 교재 점검).
  for (let i = paragraphs.length - 2; i >= 0; i--) {
    const p = paragraphs[i], q = paragraphs[i + 1];
    if (p.block_type !== 'heading' || q.block_type !== 'paragraph' || q.sentences.length !== 1) continue;
    const m = matchPattern(p.text);
    const x = m && !m.title && q.text.split(/\s+/).length <= 8 ? titleScore(q.text, meta[i + 1], paragraphs[i + 2]?.text) : null;
    if (x && x.score >= 3) { p.text = `${p.text} ${x.text}`; paragraphs.splice(i + 1, 1); meta.splice(i + 1, 1); }
  }
  // 원본 제목 레벨(1~6)을 1~3 위계로 맞추고, 패턴 제목(Chapter 1 등)은 항상, 텍스트 특징 제목은 원본에 제목이 없을 때만 인식한다.
  // PDF의 글자 크기 제목은 큰 제목만 잡으므로, PDF는 원본 제목이 있어도 텍스트 특징 제목을 찾아 그 아래 레벨로 둔다.
  const hasHeadings = paragraphs.some((p) => p.block_type === 'heading');
  const map = normalizeLevels(paragraphs.filter((p) => p.block_type === 'heading').map((p) => p.level || 1));
  for (const p of paragraphs) if (p.block_type === 'heading') p.level = map.get(p.level || 1);
  const isPdf = blocks.some((b) => b.page != null);
  const base = hasHeadings && isPdf ? Math.max(...map.values()) : 0;
  return withCounts(applyDetection(paragraphs, !hasHeadings || isPdf, meta, base));
}

/**
 * 직접 입력 원문을 등록한다.
 * @param {{ text: string, title: string, author?: string, description?: string, category?: string, source?: string }} input
 * @returns {Promise<{ documentId: string, packageId: string, sentenceCount: number }>}
 */
export async function registerText(input) {
  const problem = validateRegistration(input);
  if (problem) throw new KeyedError(problem.key, problem.params);
  return registerDocument(input, structureText(input.text).paragraphs);
}

/**
 * 문서를 등록한다. 원본 파일이 있으면 OPFS originals/에 먼저 저장하고(SRS-DAT-009),
 * 문서·문단·문장·패키지는 단일 트랜잭션으로 저장한다(SRS-TXT-014, SRS-PKG-001).
 * @param {{ title: string, author?: string, description?: string, category?: string, source?: string, categories?: string[] }} meta
 *   categories: 패키지 카테고리 ID(복수, SRS-PKG-015). category(문서 분류 문자열)는 화면이 카테고리 이름을 이어 채운다.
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
  const pkg = { id: newId(), document_id: doc.id, name: doc.title, description: '', category: doc.category, categories: cleanCategoryIds(meta.categories),
    tags: [], settings_json: {}, created_at: t, updated_at: t, last_studied_at: null };
  const rec = toRecords(fromStructure(doc.id, paragraphs));
  await transaction([STORES.documents, STORES.chapters, STORES.paragraphs, STORES.sentences, STORES.packages], 'readwrite', async (tx) => {
    tx.objectStore(STORES.documents).put(doc);
    for (const c of rec.chapters) tx.objectStore(STORES.chapters).put(c);
    for (const p of rec.paragraphs) tx.objectStore(STORES.paragraphs).put(p);
    for (const x of rec.sentences) tx.objectStore(STORES.sentences).put(x);
    await promisify(tx.objectStore(STORES.packages).put(pkg));
  });
  log('INFO', 'op', 'document registered', { document_id: doc.id, sentences: sentenceCount, file_type: origin.fileName ? origin.fileName.split('.').pop() : 'text' });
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

/** 카테고리 ID 배열 정리(문자열만, 중복 제거, 최대 20개). */
export const cleanCategoryIds = (ids) => [...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === 'string' && x))].slice(0, 20);

/**
 * 패키지 카테고리 설정(SRS-PKG-015, 복수). 문서·패키지의 분류 문자열(category)은 카테고리 이름을 이은 값으로 맞춘다.
 * @param {string} packageId
 * @param {string[]} ids
 * @param {string} [label] 카테고리 이름을 ", "로 이은 문자열(검색·표시용)
 */
export async function setPackageCategories(packageId, ids, label = '') {
  return transaction([STORES.packages, STORES.documents], 'readwrite', async (tx) => {
    const ps = tx.objectStore(STORES.packages);
    const pkg = await promisify(ps.get(packageId));
    if (!pkg) throw new KeyedError('viewer.notFound');
    const t = now();
    const next = { ...pkg, categories: cleanCategoryIds(ids), category: label.slice(0, LIMITS.category), updated_at: t };
    ps.put(next);
    const ds = tx.objectStore(STORES.documents);
    const doc = await promisify(ds.get(pkg.document_id));
    if (doc) ds.put({ ...doc, category: next.category, updated_at: t });
    return next;
  });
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
 * 뷰어용 문서 구조를 읽는다. items는 장·절과 문단을 문서 순서로 늘어놓은 목록이다.
 * @param {string} documentId
 * @returns {Promise<{ doc: any, items: any[], tree: any[], paragraphs: any[], sentences: any[] } | null>}
 */
export async function loadDocument(documentId) {
  const doc = await get(STORES.documents, documentId);
  if (!doc) return null;
  const rec = await readDocumentRecords(documentId);
  const model = fromRecords(documentId, rec);
  const byId = new Map(rec.sentences.map((s) => [s.id, s]));
  const items = model.items.map((it) => (it.kind === 'chapter' ? it : { ...it, sentences: it.sentences.map((s) => byId.get(s.id)) }));
  const paragraphs = items.filter((i) => i.kind === 'para');
  const sentences = paragraphs.flatMap((p) => p.sentences);
  return { doc, items, tree: chapterTree(model), paragraphs, sentences };
}

/** 문서의 장·절·문단·문장(삭제·흡수 포함) 레코드. */
async function readDocumentRecords(documentId) {
  return transaction([STORES.chapters, STORES.paragraphs, STORES.sentences], 'readonly', async (tx) => {
    const q = (store) => promisify(tx.objectStore(store).index('document_id').getAll(documentId));
    const [chapters, paragraphs, sentences] = await Promise.all([q(STORES.chapters), q(STORES.paragraphs), q(STORES.sentences)]);
    return { chapters, paragraphs, sentences };
  });
}

/**
 * 구조 편집용 모델을 읽는다. saved는 저장 비교용 레코드 사본이다.
 * @param {string} documentId
 */
export async function loadStructure(documentId) {
  const doc = await get(STORES.documents, documentId);
  if (!doc) return null;
  const rec = await readDocumentRecords(documentId);
  return { doc, model: fromRecords(documentId, rec), saved: indexRecords(toRecords(fromRecords(documentId, rec))) };
}

const indexRecords = (rec) => ({
  chapters: new Map(rec.chapters.map((r) => [r.id, JSON.stringify(r)])),
  paragraphs: new Map(rec.paragraphs.map((r) => [r.id, JSON.stringify(r)])),
  sentences: new Map(rec.sentences.map((r) => [r.id, JSON.stringify(r)])),
});

/** 참조 저장소(콘텐츠 문장·단계 문장·퀴즈 문항). */
const REF_STORES = [STORES.contentSentences, STORES.stepSentences, STORES.quizzes];

/**
 * 구조 편집 결과를 저장한다(SRS-TXT-014): 바뀐 레코드만 단일 트랜잭션으로 쓰고, 실패하면 전부 롤백한다.
 * 병합으로 흡수된 문장 ID를 가리키던 콘텐츠 참조는 남은 문장 ID로 옮기고 중복은 지운다.
 * @param {import('./structure.js').StructModel} model
 * @param {ReturnType<typeof indexRecords>} saved 직전 저장 상태(성공하면 갱신됨)
 * @returns {Promise<number>} 쓴 레코드 수
 */
export async function saveStructure(model, saved) {
  const rec = toRecords(model);
  const next = indexRecords(rec);
  const changes = [];
  for (const kind of ['chapters', 'paragraphs', 'sentences']) {
    for (const r of rec[kind]) if (saved[kind].get(r.id) !== next[kind].get(r.id)) changes.push(['put', kind, r]);
    for (const id of saved[kind].keys()) if (!next[kind].has(id)) changes.push(['delete', kind, id]);
  }
  const newlyGone = rec.sentences.filter((r) => r.merged_into && !(saved.sentences.get(r.id) || '').includes('"merged_into":"'));
  const revisions = model.revisions.splice(0);
  if (!changes.length && !revisions.length) return 0;
  const store = { chapters: STORES.chapters, paragraphs: STORES.paragraphs, sentences: STORES.sentences };
  // 번역: 글이 바뀐 문장은 기계 번역을 지우고, 휴지통·병합·영구 삭제로 빠진 문장은 번역 레코드를 지운다(번역률 = 레코드 수).
  const trChanged = new Map();
  const trRemoved = [];
  for (const [op, kind, r] of changes) {
    if (kind !== 'sentences') continue;
    if (op === 'delete') trRemoved.push(r);
    else if (r.deleted_at || r.merged_into) trRemoved.push(r.id);
    else trChanged.set(r.id, r.text);
  }
  await transaction([STORES.documents, STORES.chapters, STORES.paragraphs, STORES.sentences, STORES.sentenceRevisions, STORES.sentenceNotes, STORES.translations, ...REF_STORES], 'readwrite', async (tx) => {
    await reconcileTranslationsInTx(tx, trChanged, trRemoved);
    for (const [op, kind, r] of changes) {
      if (op === 'put') tx.objectStore(store[kind]).put(r);
      else {
        tx.objectStore(store[kind]).delete(r);
        if (kind === 'sentences') tx.objectStore(STORES.sentenceNotes).delete(r); // 영구 삭제한 문장의 하이라이트·메모
      }
    }
    for (const rv of revisions) tx.objectStore(STORES.sentenceRevisions).put(rv);
    if (newlyGone.length) await remapReferences(tx, new Map(newlyGone.map((g) => [g.id, g.merged_into])));
    const doc = await promisify(tx.objectStore(STORES.documents).get(model.documentId));
    if (doc) {
      doc.sentence_count = rec.sentences.filter((x) => !x.deleted_at).length;
      doc.updated_at = now();
      await promisify(tx.objectStore(STORES.documents).put(doc));
    }
  }).catch((e) => { model.revisions.unshift(...revisions); throw e; });
  for (const k of ['chapters', 'paragraphs', 'sentences']) saved[k] = next[k];
  return changes.length + revisions.length;
}

/** 흡수된 문장 참조를 남은 문장으로 옮긴다(같은 목록 안 중복은 첫 번째만 남기고 순번을 다시 매긴다). */
async function remapReferences(tx, map) {
  for (const [storeName, parent] of [[STORES.contentSentences, 'content_id'], [STORES.stepSentences, 'step_id']]) {
    const os = tx.objectStore(storeName);
    const parents = new Set();
    for (const old of map.keys()) {
      const rows = await promisify(os.index('sentence_id').getAll(old));
      for (const r of rows) parents.add(r[parent]);
    }
    for (const pid of parents) {
      const rows = (await promisify(os.index(parent).getAll(pid))).sort((a, b) => a.order_no - b.order_no);
      const seen = new Set();
      const ids = [];
      for (const r of rows) { const id = map.get(r.sentence_id) || r.sentence_id; if (!seen.has(id)) { seen.add(id); ids.push(id); } }
      for (const r of rows) os.delete([pid, r.order_no]);
      ids.forEach((id, i) => os.put({ ...rows.find((r) => (map.get(r.sentence_id) || r.sentence_id) === id), [parent]: pid, order_no: i, sentence_id: id }));
    }
  }
  const qs = tx.objectStore(STORES.quizzes);
  const all = await promisify(qs.getAll());
  for (const q of all) {
    if (q.step_id) continue; // ⑨ 빈칸 문제는 문장별 ID라 옮기지 않는다(편집 저장 때 다시 맞춰짐).
    const ids = q.sentence_ids_json || [];
    if (!ids.some((id) => map.has(id))) continue;
    const next = [...new Set(ids.map((id) => map.get(id) || id))];
    qs.put({ ...q, sentence_ids_json: next });
  }
}

/**
 * 문장들을 참조하는 콘텐츠 수(SRS-TXT-012 삭제 확인). 편집본(draft)은 원본과 같은 콘텐츠로 센다.
 * @param {string[]} sentenceIds
 */
export async function countReferences(sentenceIds) {
  return transaction([STORES.contents, STORES.contentSentences, STORES.stepSentences, STORES.contentSteps, STORES.quizzes], 'readonly', async (tx) => {
    const ids = new Set();
    for (const sid of sentenceIds) {
      for (const r of await promisify(tx.objectStore(STORES.contentSentences).index('sentence_id').getAll(sid))) ids.add(r.content_id);
      for (const r of await promisify(tx.objectStore(STORES.stepSentences).index('sentence_id').getAll(sid))) {
        const step = await promisify(tx.objectStore(STORES.contentSteps).get(r.step_id));
        if (step) ids.add(step.content_id);
      }
    }
    for (const q of await promisify(tx.objectStore(STORES.quizzes).getAll())) if ((q.sentence_ids_json || []).some((id) => sentenceIds.includes(id))) ids.add(q.content_id);
    const top = new Set();
    for (const id of ids) {
      const c = await promisify(tx.objectStore(STORES.contents).get(id));
      if (c) top.add(c.draft_of || c.id);
    }
    return top.size;
  });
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
    pkg.last_activity = { kind: 'read' };
    await promisify(os.put(pkg));
  });
}

/**
 * 학습 콘텐츠를 학습했음을 남긴다(홈 "이어하기"가 가장 최근 활동 — 독해 또는 학습 — 으로 바로 이어 가게).
 * @param {string} packageId
 * @param {string} contentId
 * @param {'study'|'quiz'} [kind]
 */
export async function markPackageStudied(packageId, contentId, kind = 'study') {
  await transaction([STORES.packages], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.packages);
    const pkg = await promisify(os.get(packageId));
    if (!pkg) return;
    pkg.last_studied_at = now();
    pkg.last_activity = { kind, content_id: contentId };
    await promisify(os.put(pkg));
  });
}

/**
 * 문서 정보 수정(SRS-DOC-006 ③). 학습 패키지 이름·분류가 문서와 같았으면 함께 바꾼다.
 * @param {string} documentId
 * @param {{ title: string, author?: string, description?: string, category?: string, source?: string, categories?: string[] }} meta
 *   categories가 있으면 패키지 카테고리도 바꾼다(SRS-PKG-015).
 * @returns {Promise<any>} 바뀐 문서
 */
export async function updateDocumentInfo(documentId, meta) {
  const err = validateMeta(meta);
  if (err) throw new KeyedError(err.key, err.params);
  return transaction([STORES.documents, STORES.packages], 'readwrite', async (tx) => {
    const ds = tx.objectStore(STORES.documents);
    const doc = await promisify(ds.get(documentId));
    if (!doc) throw new KeyedError('viewer.notFound');
    const next = { ...doc, title: meta.title.trim(), author: meta.author?.trim() || '', description: meta.description?.trim() || '',
      category: meta.category?.trim() || '', source: meta.source?.trim() || '', updated_at: now() };
    await promisify(ds.put(next));
    const ps = tx.objectStore(STORES.packages);
    for (const pkg of await promisify(ps.index('document_id').getAll(documentId))) {
      if (pkg.name === doc.title) pkg.name = next.title;
      if ((pkg.category || '') === (doc.category || '')) pkg.category = next.category;
      if (Array.isArray(meta.categories)) { pkg.categories = cleanCategoryIds(meta.categories); pkg.category = next.category; }
      pkg.updated_at = next.updated_at;
      await promisify(ps.put(pkg));
    }
    return next;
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
    pkg, doc: data.doc, sentences: data.sentences, items: data.items,
    order: new Map(data.sentences.map((s, i) => [s.id, i])),
    byId: new Map(data.sentences.map((s) => [s.id, s])),
  };
}

export { queryPackages, searchFields, categoryOf, categoriesOf, PACKAGE_SORTS, PACKAGE_PAGE_SIZES, PACKAGE_SEARCH_DEBOUNCE } from './packageQuery.js';
