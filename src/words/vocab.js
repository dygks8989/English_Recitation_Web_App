/**
 * 단어장·레이블 저장소(SRS-WBK-001~010, Repository 계층: 쓰기는 한 트랜잭션, 참조 무결성은 여기서 보장).
 *
 * 레코드
 * - vocabulary: { id, lemma(소문자 원형·원형 구, UNIQUE), display(표시 표제어), entry_kind('word'|'idiom'|'phrase'),
 *   senses[{ pos, ko, en, examples[], mine?(사용자가 더하거나 고친 뜻 — 사전 팝업 "내 뜻") }], phonetic, memo(0~500자), source('dict'|'manual'), mastery(0~5), next_review_at(등록 즉시 복습 대상, 이후 학습 결과로 산출 — SRS-STA-006), created_at, updated_at }
 * - vocabulary_contexts: { id, vocabulary_id, sentence_id, document_id, sentence_snapshot(등록 시점 텍스트), created_at } — 단어당 최대 20개
 * - vocabulary_labels: { id, name(1~30자, 중복 불가), description(0~200자), color(12색), created_at } — 최대 100개
 * - vocabulary_label_map: { vocabulary_id, label_id } — 단어당 최대 20개
 * - word_quiz_results: 즐겨찾기를 해제해도 지우지 않는다(SRS-WBK-002 이력 보존).
 */
import { STORES, transaction, promisify, newId, now, KeyedError, getAll } from '../data/index.js';

/** 단어장 한도(P-20, SRS-WBK-003~005/008). */
export const VOCAB_LIMITS = Object.freeze({ contexts: 20, labels: 100, labelsPerWord: 20, labelName: 30, labelDesc: 200, memo: 500, meaning: 200 });

/** 레이블 색 12종(SRS-WBK-005). 점·테두리로만 쓰고 글자색은 본문색을 쓴다(대비 확보). */
export const LABEL_COLORS = Object.freeze(['#E5484D', '#F76B15', '#FFC53D', '#46A758', '#12A594', '#0090FF',
  '#3E63DD', '#8E4EC6', '#D6409F', '#A18072', '#8B8D98', '#2B2B2B']);

const V = STORES.vocabulary, C = STORES.vocabularyContexts, L = STORES.vocabularyLabels, M = STORES.vocabularyLabelMap, R = STORES.wordQuizResults;

/** 표제어 키: 소문자·공백 하나. */
export const lemmaKey = (term) => String(term || '').trim().replace(/\s+/g, ' ').toLowerCase();

const req = (r) => promisify(r);

/**
 * 뜻 목록 정리: 뜻·풀이가 빈 줄은 빼고, 예문은 3개까지, 사용자 뜻 표시(mine)는 참일 때만 둔다.
 * @param {any[]} senses
 */
export function cleanSenses(senses) {
  return senses.filter((s) => String(s.ko || s.en || '').trim()).map((s) => ({
    pos: s.pos || 'other', ko: String(s.ko || '').trim().slice(0, VOCAB_LIMITS.meaning), en: String(s.en || ''), examples: [...(s.examples || [])].slice(0, 3),
    ...(s.mine ? { mine: true } : {}) }));
}

/**
 * 원형으로 단어 조회.
 * @param {string} term
 */
export async function findVocab(term) {
  const key = lemmaKey(term);
  if (!key) return null;
  return transaction([V, C], 'readonly', async (tx) => {
    const v = await req(tx.objectStore(V).index('lemma').get(key));
    if (!v) return null;
    const contexts = await req(tx.objectStore(C).index('vocabulary_id').getAll(v.id));
    return { ...v, contexts };
  });
}

/**
 * 즐겨찾기 등록(SRS-WBK-001/003/004). 같은 원형이 있으면 새 레코드를 만들지 않고 문맥 문장만 더한다.
 * @param {{ term: string, display?: string, kind?: 'word'|'idiom'|'phrase', senses?: any[], phonetic?: string, memo?: string, source?: 'dict'|'manual',
 *           context?: { sentenceId?: string|null, documentId?: string|null, text: string } | null }} input
 * @returns {Promise<{ vocab: any, created: boolean, contextAdded: boolean, contextFull: boolean }>}
 */
export async function addFavorite(input) {
  const key = lemmaKey(input.term);
  if (!key) throw new KeyedError('wbk.err.term');
  const memo = String(input.memo || '');
  if (memo.length > VOCAB_LIMITS.memo) throw new KeyedError('wbk.err.memo', { max: VOCAB_LIMITS.memo });
  return transaction([V, C], 'readwrite', async (tx) => {
    const vs = tx.objectStore(V), cs = tx.objectStore(C);
    let vocab = await req(vs.index('lemma').get(key));
    let created = false;
    if (!vocab) {
      const at = now();
      vocab = {
        id: newId(), lemma: key, display: String(input.display || input.term).trim(), entry_kind: input.kind || (key.includes(' ') ? 'idiom' : 'word'),
        senses: cleanSenses(input.senses || []),
        phonetic: input.phonetic || '', memo, source: input.source || 'dict', mastery: 0, next_review_at: at, created_at: at, updated_at: at,
      };
      await req(vs.add(vocab));
      created = true;
    }
    let contextAdded = false, contextFull = false;
    const c = input.context;
    if (c?.text) {
      const existing = await req(cs.index('vocabulary_id').getAll(vocab.id));
      const dup = existing.some((x) => (c.sentenceId ? x.sentence_id === c.sentenceId : x.sentence_snapshot === c.text));
      if (!dup) {
        if (existing.length >= VOCAB_LIMITS.contexts) contextFull = true;
        else {
          await req(cs.add({ id: newId(), vocabulary_id: vocab.id, sentence_id: c.sentenceId || null, document_id: c.documentId || null, sentence_snapshot: c.text, created_at: now() }));
          contextAdded = true;
        }
      }
    }
    return { vocab, created, contextAdded, contextFull };
  });
}

/**
 * 즐겨찾기 해제(SRS-WBK-002): 단어·문맥·레이블 연결 삭제, 단어 학습 결과는 보존.
 * @param {string[]} ids
 */
export async function removeFavorites(ids) {
  await transaction([V, C, M], 'readwrite', async (tx) => {
    for (const id of ids) {
      await req(tx.objectStore(V).delete(id));
      for (const k of await req(tx.objectStore(C).index('vocabulary_id').getAllKeys(id))) await req(tx.objectStore(C).delete(k));
      for (const k of await req(tx.objectStore(M).index('vocabulary_id').getAllKeys(id))) await req(tx.objectStore(M).delete(k));
    }
  });
}

/**
 * 뜻·메모 수정(SRS-WBK-003).
 * @param {string} id
 * @param {{ senses?: any[], memo?: string }} patch
 */
export async function updateVocab(id, patch) {
  if (patch.memo !== undefined && patch.memo.length > VOCAB_LIMITS.memo) throw new KeyedError('wbk.err.memo', { max: VOCAB_LIMITS.memo });
  return transaction([V], 'readwrite', async (tx) => {
    const v = await req(tx.objectStore(V).get(id));
    if (!v) throw new KeyedError('wbk.err.notFound');
    const next = { ...v, updated_at: now() };
    if (patch.memo !== undefined) next.memo = patch.memo;
    if (patch.senses) next.senses = cleanSenses(patch.senses);
    await req(tx.objectStore(V).put(next));
    return next;
  });
}

/** 단어 문맥 문장 삭제. */
export async function removeContext(contextId) {
  await transaction([C], 'readwrite', (tx) => req(tx.objectStore(C).delete(contextId)));
}

// ---------- 레이블 ----------

/** 레이블 입력 검증(SRS-WBK-005/006). */
function checkLabel(input, labels, selfId) {
  const name = String(input.name || '').trim();
  if (!name || name.length > VOCAB_LIMITS.labelName) throw new KeyedError('wbk.err.labelName', { max: VOCAB_LIMITS.labelName });
  if (labels.some((l) => l.id !== selfId && l.name.toLowerCase() === name.toLowerCase())) throw new KeyedError('wbk.err.labelDup', { name });
  const description = String(input.description || '').trim();
  if (description.length > VOCAB_LIMITS.labelDesc) throw new KeyedError('wbk.err.labelDesc', { max: VOCAB_LIMITS.labelDesc });
  const color = LABEL_COLORS.includes(input.color) ? input.color : LABEL_COLORS[0];
  return { name, description, color };
}

/**
 * 레이블 생성·수정. 수정해도 연결된 단어는 그대로다.
 * @param {{ id?: string, name: string, description?: string, color?: string }} input
 */
export async function saveLabel(input) {
  return transaction([L], 'readwrite', async (tx) => {
    const ls = tx.objectStore(L);
    const labels = await req(ls.getAll());
    const fields = checkLabel(input, labels, input.id);
    if (input.id) {
      const old = labels.find((l) => l.id === input.id);
      if (!old) throw new KeyedError('wbk.err.notFound');
      const next = { ...old, ...fields };
      await req(ls.put(next));
      return next;
    }
    if (labels.length >= VOCAB_LIMITS.labels) throw new KeyedError('wbk.err.labelMax', { max: VOCAB_LIMITS.labels });
    const label = { id: newId(), ...fields, created_at: now() };
    await req(ls.add(label));
    return label;
  });
}

/** 레이블 삭제(SRS-WBK-007): 레이블과 연결만 지우고 단어는 유지. */
export async function deleteLabel(id) {
  await transaction([L, M], 'readwrite', async (tx) => {
    await req(tx.objectStore(L).delete(id));
    for (const k of await req(tx.objectStore(M).index('label_id').getAllKeys(id))) await req(tx.objectStore(M).delete(k));
  });
}

/** 레이블 목록 + 연결 단어 수. */
export async function listLabels() {
  return transaction([L, M], 'readonly', async (tx) => {
    const labels = await req(tx.objectStore(L).getAll());
    const maps = await req(tx.objectStore(M).getAll());
    const count = new Map();
    for (const m of maps) count.set(m.label_id, (count.get(m.label_id) || 0) + 1);
    return labels.sort((a, b) => a.name.localeCompare(b.name)).map((l) => ({ ...l, count: count.get(l.id) || 0 }));
  });
}

/**
 * 여러 단어에 레이블 하나를 붙이거나 뗀다(SRS-WBK-008 일괄 지정). 단어당 20개를 넘기면 그 단어만 건너뛴다.
 * @param {string[]} vocabIds
 * @param {string} labelId
 * @param {boolean} on
 * @returns {Promise<{ changed: number, skipped: number }>}
 */
export async function setLabelFor(vocabIds, labelId, on) {
  return transaction([M], 'readwrite', async (tx) => {
    const ms = tx.objectStore(M);
    let changed = 0, skipped = 0;
    for (const vid of vocabIds) {
      const has = await req(ms.get([vid, labelId]));
      if (on && !has) {
        const n = await req(ms.index('vocabulary_id').count(vid));
        if (n >= VOCAB_LIMITS.labelsPerWord) { skipped++; continue; }
        await req(ms.add({ vocabulary_id: vid, label_id: labelId }));
        changed++;
      } else if (!on && has) { await req(ms.delete([vid, labelId])); changed++; }
    }
    return { changed, skipped };
  });
}

/**
 * 한 단어의 레이블을 목록대로 맞춘다(0~20개).
 * @param {string} vocabId
 * @param {string[]} labelIds
 */
export async function setWordLabels(vocabId, labelIds) {
  const ids = [...new Set(labelIds)];
  if (ids.length > VOCAB_LIMITS.labelsPerWord) throw new KeyedError('wbk.err.labelsPerWord', { max: VOCAB_LIMITS.labelsPerWord });
  await transaction([M], 'readwrite', async (tx) => {
    const ms = tx.objectStore(M);
    for (const k of await req(ms.index('vocabulary_id').getAllKeys(vocabId))) await req(ms.delete(k));
    for (const lid of ids) await req(ms.add({ vocabulary_id: vocabId, label_id: lid }));
  });
}

// ---------- 조회 ----------

/**
 * 단어 학습 통계(누적 정답률, SRS-WQZ-011): 단어별 { total, correct, rate(0~100|null), last_at }.
 * @param {any[]} results word_quiz_results
 */
export function statsByWord(results) {
  const m = new Map();
  for (const r of results) {
    if (r.round > 0) continue; // 세션 말미 재출제는 누적 정답률에 넣지 않는다(같은 단어를 맞힐 때까지 다시 내므로)
    const s = m.get(r.vocabulary_id) || { total: 0, correct: 0, rate: null, last_at: null };
    s.total++;
    if (r.is_correct) s.correct++;
    if (!s.last_at || r.created_at > s.last_at) s.last_at = r.created_at;
    m.set(r.vocabulary_id, s);
  }
  for (const s of m.values()) s.rate = Math.round((s.correct / s.total) * 100);
  return m;
}

/**
 * 단어 목록 항목(필터·정렬 전): 단어 + 레이블 ID + 통계.
 * @returns {Promise<{ vocab: any, labelIds: string[], stats: { total: number, correct: number, rate: number|null, last_at: string|null } }[]>}
 */
export async function listVocabulary() {
  const [vocab, maps, results] = await Promise.all([getAll(V), getAll(M), getAll(R)]);
  const byWord = new Map();
  for (const m of maps) { if (!byWord.has(m.vocabulary_id)) byWord.set(m.vocabulary_id, []); byWord.get(m.vocabulary_id).push(m.label_id); }
  const stats = statsByWord(results);
  const none = { total: 0, correct: 0, rate: null, last_at: null };
  return vocab.map((v) => ({ vocab: v, labelIds: byWord.get(v.id) || [], stats: stats.get(v.id) || none }));
}

/**
 * 레이블 필터·정렬(SRS-WBK-009). 순수 함수(5,000단어 ≤ 0.5초 시험 대상).
 * - labels가 비면 전체. mode 'or'(하나라도)·'and'(모두).
 * - sort 'alpha'(표제어 A→Z), 'date'(등록 최신순), 'wrong'(오답률 높은 순, 학습 기록 없는 단어는 뒤).
 * @param {{ vocab: any, labelIds: string[], stats: any }[]} items
 * @param {{ labels?: string[], mode?: 'and'|'or', sort?: 'alpha'|'date'|'wrong', query?: string }} opt
 */
export function filterSortVocab(items, opt = {}) {
  const labels = opt.labels || [];
  const q = lemmaKey(opt.query || '');
  let out = items;
  if (labels.length) {
    out = out.filter((x) => {
      const set = new Set(x.labelIds);
      return opt.mode === 'and' ? labels.every((l) => set.has(l)) : labels.some((l) => set.has(l));
    });
  }
  if (q) out = out.filter((x) => x.vocab.lemma.includes(q) || x.vocab.senses.some((s) => s.ko.includes(q)));
  const wrong = (x) => (x.stats.total ? 100 - x.stats.rate : -1);
  const cmp = {
    alpha: (a, b) => a.vocab.lemma.localeCompare(b.vocab.lemma),
    date: (a, b) => (a.vocab.created_at < b.vocab.created_at ? 1 : a.vocab.created_at > b.vocab.created_at ? -1 : 0),
    wrong: (a, b) => wrong(b) - wrong(a) || a.vocab.lemma.localeCompare(b.vocab.lemma),
  }[opt.sort || 'date'];
  return [...out].sort(cmp);
}

/** 모든 문맥 문장(단어 학습 문맥 문제용). */
export async function listAllContexts() {
  return getAll(C);
}

/**
 * 단어 상세(SRS-WBK-010): 단어, 문맥, 레이블, 통계.
 * @param {string} id
 */
export async function getVocabDetail(id) {
  return transaction([V, C, M, L, R, STORES.sentences], 'readonly', async (tx) => {
    const vocab = await req(tx.objectStore(V).get(id));
    if (!vocab) return null;
    const contexts = (await req(tx.objectStore(C).index('vocabulary_id').getAll(id))).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    // 원문 문장이 지금도 있는지(패키지를 지우면 문맥 사본만 남는다. 다시 가져오면 같은 ID로 연결이 살아난다).
    for (const c of contexts) c.source_exists = !!(c.sentence_id && await req(tx.objectStore(STORES.sentences).count(c.sentence_id)));
    const labelIds = (await req(tx.objectStore(M).index('vocabulary_id').getAll(id))).map((m) => m.label_id);
    const labels = (await req(tx.objectStore(L).getAll())).filter((l) => labelIds.includes(l.id));
    const results = await req(tx.objectStore(R).index('vocabulary_id').getAll(id));
    return { vocab, contexts, labels, stats: statsByWord(results).get(id) || { total: 0, correct: 0, rate: null, last_at: null } };
  });
}
