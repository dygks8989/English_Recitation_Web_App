/**
 * 학습 콘텐츠 저장소(Repository). 콘텐츠·단계·연결 레코드는 항상 한 트랜잭션으로 쓴다(SRS-CNT-011, SRS-REL-002/003).
 *
 * 초안/완료 규칙(SRS-CNT-011/012):
 * - 새 콘텐츠는 status 'draft'로 만들고, "저장"(commitComposition)에서 검증 후 'done'이 된다.
 * - 완료본을 편집하면 편집본(status 'draft', draft_of = 완료본 ID)에 자동 저장되고, 저장 시 완료본 ID로 덮어쓴 뒤 편집본을 지운다.
 *   그 전까지 학습 모드는 완료본을 쓴다. 완료본의 진도(progress)와 생성일은 유지한다.
 */
import { transaction, promisify, now, KeyedError, STORES, log } from '../data/index.js';
import { applyMasteryInTx, addDailyInTx } from './review.js';
import { contentProgress } from './progress.js';
import {
  CONTENT_LIMITS, newComposition, draftFrom, duplicateComposition, validateComposition, contentSentenceIds, cleanStep,
} from './compose.js';

const CHILD_STORES = [STORES.contents, STORES.contentSentences, STORES.contentSteps, STORES.stepSentences, STORES.quizzes];
const READ_STORES = [STORES.contents, STORES.contentSteps, STORES.stepSentences, STORES.quizzes];

/** [id] ~ [id, []] 범위 = 복합키 첫 요소가 id인 모든 레코드(배열은 숫자보다 크다). */
const childRange = (id) => IDBKeyRange.bound([id], [id, []]);

/** 콘텐츠의 하위 레코드(문장 연결·단계·단계 문장·문항)를 모두 지운다. */
async function deleteChildren(tx, contentId) {
  const quizzes = await promisify(tx.objectStore(STORES.quizzes).index('content_id').getAllKeys(contentId));
  for (const id of quizzes) tx.objectStore(STORES.quizzes).delete(id);
  const steps = await promisify(tx.objectStore(STORES.contentSteps).index('content_id').getAllKeys(contentId));
  for (const sid of steps) {
    tx.objectStore(STORES.stepSentences).delete(childRange(sid));
    tx.objectStore(STORES.contentSteps).delete(sid);
  }
  tx.objectStore(STORES.contentSentences).delete(childRange(contentId));
}

/**
 * 구성 전체를 기록한다(기존 하위 레코드는 교체).
 * @param {IDBTransaction} tx
 * @param {{ content: any, steps: any[] }} comp
 * @param {Map<string, number>} docOrder
 */
async function writeComposition(tx, comp, docOrder) {
  const pkg = await promisify(tx.objectStore(STORES.packages).get(comp.content.package_id));
  if (!pkg) throw new KeyedError('editor.err.noPackage'); // 참조 무결성(SRS-DAT-004)
  await deleteChildren(tx, comp.content.id);
  tx.objectStore(STORES.contents).put(comp.content);
  contentSentenceIds(comp, docOrder).forEach((sid, i) => {
    tx.objectStore(STORES.contentSentences).put({ content_id: comp.content.id, sentence_id: sid, order_no: i });
  });
  comp.steps.forEach((s, i) => {
    const { sentence_ids: ids, settings, blank_items: _b, ...rest } = s;
    tx.objectStore(STORES.contentSteps).put({ ...rest, content_id: comp.content.id, order_no: i, settings_json: settings });
    ids.forEach((sid, k) => tx.objectStore(STORES.stepSentences).put({ step_id: s.id, sentence_id: sid, order_no: k }));
    // ⑨ 빈칸 문제(BLK-009): 문장별 1건, ID = 단계 ID:문장 ID(편집 후에도 결과 연결이 유지된다)
    ids.forEach((sid, k) => {
      const b = s.blank_items?.[sid];
      if (!b) return;
      tx.objectStore(STORES.quizzes).put({
        id: blankItemId(s.id, sid), content_id: comp.content.id, step_id: s.id, order_no: k, quiz_type: 'blank', answer_mode: null,
        difficulty: s.settings.blanks.difficulty, source: b.manual ? 'manual' : 'auto', sentence_ids_json: [sid],
        vocabulary_id: null, payload_json: { blanks: b.blanks, gen: b.gen }, answer: b.answer || '',
      });
    });
  });
  (comp.quizzes || []).forEach((q, i) => {
    const { sentence_ids: ids, payload, ...rest } = q;
    tx.objectStore(STORES.quizzes).put({ ...rest, content_id: comp.content.id, step_id: null, order_no: i, sentence_ids_json: ids, payload_json: payload, vocabulary_id: payload?.vocabulary_id || null });
  });
}

/** ⑨ 단계 빈칸 문제의 문항 ID. */
export const blankItemId = (stepId, sentenceId) => `${stepId}:${sentenceId}`;

/** 패키지의 최상위 콘텐츠 수(편집본 제외). */
async function countTop(tx, packageId) {
  const all = await promisify(tx.objectStore(STORES.contents).index('package_id').getAll(packageId));
  return all.filter((c) => !c.draft_of).length;
}

/**
 * 구성을 읽는다.
 * @param {string} contentId
 * @returns {Promise<{ content: any, steps: any[] } | null>}
 */
export async function loadComposition(contentId) {
  return transaction(READ_STORES, 'readonly', (tx) => readComposition(tx, contentId));
}

async function readComposition(tx, contentId) {
  const content = await promisify(tx.objectStore(STORES.contents).get(contentId));
  if (!content) return null;
  const rows = await promisify(tx.objectStore(STORES.contentSteps).index('content_id').getAll(contentId));
  rows.sort((a, b) => a.order_no - b.order_no);
  const steps = [];
  for (const r of rows) {
    const links = await promisify(tx.objectStore(STORES.stepSentences).getAll(childRange(r.id)));
    const { settings_json: settings, order_no: _o, content_id: _c, ...rest } = r;
    steps.push(cleanStep({ ...rest, settings, sentence_ids: links.sort((a, b) => a.order_no - b.order_no).map((l) => l.sentence_id) }));
  }
  const qrows = await promisify(tx.objectStore(STORES.quizzes).index('content_id').getAll(contentId));
  const quizzes = [];
  for (const q of qrows.sort((a, b) => a.order_no - b.order_no)) {
    const { sentence_ids_json: ids, payload_json: payload, order_no: _o, content_id: _c, step_id: stepId, vocabulary_id: _v, ...rest } = q;
    const step = stepId && steps.find((x) => x.id === stepId);
    if (step) {
      step.blank_items ||= {};
      step.blank_items[ids[0]] = { blanks: payload.blanks, manual: q.source === 'manual', gen: payload.gen, answer: q.answer };
    } else if (!stepId) quizzes.push({ ...rest, sentence_ids: ids, payload });
  }
  return { content, steps, quizzes };
}

/**
 * 편집할 구성을 연다. 완료본이면 기존 편집본을, 없으면 저장 전 편집본(메모리)을 돌려준다.
 * 편집본은 첫 자동 저장 때 만들어진다.
 * @param {string} contentId
 */
export async function loadEditable(contentId) {
  return transaction(READ_STORES, 'readonly', async (tx) => {
    const comp = await readComposition(tx, contentId);
    if (!comp || comp.content.status !== 'done') return comp;
    const [draft] = await promisify(tx.objectStore(STORES.contents).index('draft_of').getAll(contentId));
    return draft ? readComposition(tx, draft.id) : draftFrom(comp);
  });
}

/**
 * 새 콘텐츠(초안)를 만든다(SRS-CNT-001). 패키지당 200개 제한.
 * @param {{ packageId: string, type: 'recitation'|'quiz', name: string }} p
 */
export async function createContent(p) {
  const comp = newComposition(p);
  await transaction([...CHILD_STORES, STORES.packages], 'readwrite', async (tx) => {
    if (await countTop(tx, p.packageId) >= CONTENT_LIMITS.perPackage) throw new KeyedError('editor.err.limit', { max: CONTENT_LIMITS.perPackage });
    await writeComposition(tx, comp, new Map());
  });
  return comp;
}

/**
 * 자동 생성한 암송 콘텐츠들(SRS-CNT-020)을 완료 상태로 한 트랜잭션에 저장한다. 패키지당 200개 제한.
 * @param {{ content: any, steps: any[], quizzes: any[] }[]} comps autoCompositions 결과
 * @param {Map<string, number>} docOrder
 * @returns {Promise<string[]>} 만든 콘텐츠 ID
 */
export async function createAutoContents(comps, docOrder) {
  if (!comps.length) return [];
  for (const c of comps) {
    const problems = validateComposition(c);
    if (problems.length) throw new KeyedError('error.cnt001', { problems });
  }
  await transaction([...CHILD_STORES, STORES.packages], 'readwrite', async (tx) => {
    const n = await countTop(tx, comps[0].content.package_id);
    if (n + comps.length > CONTENT_LIMITS.perPackage) throw new KeyedError('editor.err.limit', { max: CONTENT_LIMITS.perPackage });
    for (const c of comps) await writeComposition(tx, c, docOrder);
  });
  log('INFO', 'op', 'contents auto-built', { count: comps.length });
  return comps.map((c) => c.content.id);
}

/**
 * 초안 자동 저장(SRS-REL-008). 상태는 항상 초안으로 기록한다.
 * @param {{ content: any, steps: any[] }} comp
 * @param {Map<string, number>} docOrder
 */
export async function saveDraft(comp, docOrder) {
  comp.content.status = 'draft';
  comp.content.updated_at = now();
  await transaction([...CHILD_STORES, STORES.packages], 'readwrite', (tx) => writeComposition(tx, comp, docOrder));
}

/**
 * "저장": 검증 후 완료본으로 확정한다(SRS-CNT-011/012). 검증 실패 시 E-CNT-001(params.problems에 문제 목록).
 * @param {{ content: any, steps: any[] }} comp
 * @param {Map<string, number>} docOrder
 * @returns {Promise<string>} 완료본 콘텐츠 ID
 */
export async function commitComposition(comp, docOrder) {
  const problems = validateComposition(comp);
  if (problems.length) throw new KeyedError('error.cnt001', { problems });
  return transaction([...CHILD_STORES, STORES.packages], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.contents);
    const target = comp.content.draft_of ? await promisify(os.get(comp.content.draft_of)) : null;
    const t = now();
    if (!target) {
      // 새 콘텐츠의 첫 저장(또는 완료본이 사라진 편집본): 그대로 완료로 바꾼다.
      const done = { content: { ...comp.content, status: 'done', draft_of: null, updated_at: t }, steps: comp.steps, quizzes: comp.quizzes };
      await writeComposition(tx, done, docOrder);
      return done.content.id;
    }
    const done = {
      content: { ...comp.content, id: target.id, status: 'done', draft_of: null, created_at: target.created_at, progress: target.progress ?? null, updated_at: t },
      steps: comp.steps.map((s) => ({ ...s, id: s.source_step_id || s.id, source_step_id: null })),
      quizzes: (comp.quizzes || []).map((q) => ({ ...q, id: q.source_quiz_id || q.id, source_quiz_id: null })),
    };
    await deleteChildren(tx, comp.content.id);
    os.delete(comp.content.id);
    await writeComposition(tx, done, docOrder);
    return target.id;
  });
}

/**
 * 콘텐츠 삭제(SRS-DAT-008): 콘텐츠·편집본·단계·연결 레코드 연쇄 삭제, 학습 이력은 보존.
 * @param {string} contentId
 */
export async function deleteContent(contentId) {
  await transaction(CHILD_STORES, 'readwrite', async (tx) => {
    const drafts = await promisify(tx.objectStore(STORES.contents).index('draft_of').getAllKeys(contentId));
    for (const id of [contentId, ...drafts]) {
      await deleteChildren(tx, id);
      tx.objectStore(STORES.contents).delete(id);
    }
  });
  log('INFO', 'op', 'content deleted', { content_id: contentId });
}

/**
 * 콘텐츠 복제(SRS-CNT-013). 완료본은 완료본 구성을, 초안은 초안 구성을 복사한다.
 * @param {string} contentId
 * @param {string} suffix 예: " (사본)"
 * @param {Map<string, number>} docOrder
 */
export async function duplicateContent(contentId, suffix, docOrder) {
  return transaction([...CHILD_STORES, STORES.packages], 'readwrite', async (tx) => {
    const src = await readComposition(tx, contentId);
    if (!src) throw new KeyedError('editor.err.notFound');
    if (await countTop(tx, src.content.package_id) >= CONTENT_LIMITS.perPackage) throw new KeyedError('editor.err.limit', { max: CONTENT_LIMITS.perPackage });
    const copy = duplicateComposition(src, suffix);
    await writeComposition(tx, copy, docOrder);
    return copy;
  });
}

/**
 * 패키지의 콘텐츠 목록(편집본은 완료본 항목의 draft로 붙인다).
 * @param {string} packageId
 * @returns {Promise<{ content: any, draft: any | null, stepIds: string[], sentenceCount: number, quizCount: number }[]>}
 */
export async function listContents(packageId) {
  return transaction([STORES.contents, STORES.contentSteps, STORES.contentSentences, STORES.quizzes], 'readonly', async (tx) => {
    const all = await promisify(tx.objectStore(STORES.contents).index('package_id').getAll(packageId));
    const out = [];
    for (const c of all.filter((x) => !x.draft_of)) {
      const steps = await promisify(tx.objectStore(STORES.contentSteps).index('content_id').getAll(c.id));
      const sentenceCount = await promisify(tx.objectStore(STORES.contentSentences).count(childRange(c.id)));
      const quizCount = c.content_type === 'quiz' ? (await promisify(tx.objectStore(STORES.quizzes).index('content_id').getAll(c.id))).filter((q) => !q.step_id).length : 0;
      out.push({
        content: c,
        draft: all.find((x) => x.draft_of === c.id) || null,
        stepIds: steps.sort((a, b) => a.order_no - b.order_no).map((s) => s.id),
        sentenceCount,
        quizCount,
      });
    }
    return out.sort((a, b) => b.content.updated_at.localeCompare(a.content.updated_at));
  });
}

/**
 * 패키지별 진도(SRS-PKG-005 진도 정렬): 완료본 암송 콘텐츠의 진행 단계 수(지금 칸 비율 포함, `contentProgress`) / 전체 단계 수(%, 내림).
 * @returns {Promise<Map<string, number>>} 패키지 ID → 0~100
 */
export async function packageProgress() {
  return transaction([STORES.contents, STORES.contentSteps, STORES.stepSentences], 'readonly', async (tx) => {
    const [contents, steps] = await Promise.all([promisify(tx.objectStore(STORES.contents).getAll()), promisify(tx.objectStore(STORES.contentSteps).getAll())]);
    const stepsOf = new Map();
    for (const s of steps) stepsOf.set(s.content_id, [...(stepsOf.get(s.content_id) || []), s]);
    const acc = new Map();
    for (const c of contents) {
      if (c.draft_of || c.status !== 'done' || c.content_type === 'quiz') continue;
      const list = (stepsOf.get(c.id) || []).sort((a, b) => a.order_no - b.order_no)
        .map((s) => ({ id: s.id, settings: s.settings_json || {}, n: 0 }));
      // 지금 단계의 단위(문장) 수만 읽는다(칸 비율 계산용, 전체 연결을 읽지 않게)
      const cur = c.progress && list[Math.min(c.progress.step_index ?? 0, list.length - 1)];
      if (cur) cur.n = (await promisify(tx.objectStore(STORES.stepSentences).getAll(childRange(cur.id)))).length;
      const pr = contentProgress(list, c.progress);
      const a = acc.get(c.package_id) || { done: 0, total: 0 };
      a.total += pr.total;
      a.done += pr.done;
      acc.set(c.package_id, a);
    }
    return new Map([...acc].map(([k, a]) => [k, a.total ? Math.floor((a.done / a.total) * 100) : 0]));
  });
}

/**
 * 학습 진행 위치 저장(SRS-LRN-008/010). 완료본 레코드의 progress만 바꾼다(수정일 불변).
 * @param {string} contentId
 * @param {{ step_id: string, step_index: number, unit_index: number, done_step_ids: string[], round: number }} progress
 */
export async function saveProgress(contentId, progress) {
  await transaction([STORES.contents], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.contents);
    const c = await promisify(os.get(contentId));
    if (!c) return;
    c.progress = { ...progress, updated_at: now() };
    await promisify(os.put(c));
  });
}

const ATTEMPT_STORE = { write: STORES.writingAttempts, speak: STORES.speechAttempts, blank: STORES.quizResults, quiz: STORES.quizResults };

/**
 * 학습 이력 기록(SRS-STA-001, SRS-DAT-010). 이력 수정 함수는 두지 않는다.
 * @param {any[]} records
 * 같은 트랜잭션에서 평가 점수를 숙련도·복습일에 반영한다(review.js applyMasteryInTx).
 * @param {any[]} [attempts] kind: write(쓰기 시도) | speak(말하기 시도) | blank·quiz(문항 결과 quiz_results, SRS-CNT-019)
 */
export async function addHistory(records, attempts = []) {
  if (!records.length) return;
  const stores = [STORES.learningHistory, STORES.writingAttempts, STORES.speechAttempts, STORES.quizResults, STORES.sentenceMastery, STORES.vocabulary, STORES.statDaily];
  await transaction(stores, 'readwrite', async (tx) => {
    for (const r of records) tx.objectStore(STORES.learningHistory).put(r);
    // 시도는 이력과 같은 트랜잭션으로 저장해 history_id 참조가 항상 유효하다(SRS-DAT-004).
    for (const { kind, ...a } of attempts) {
      if (!a.history_id) continue;
      tx.objectStore(ATTEMPT_STORE[kind] || STORES.speechAttempts).put(a);
    }
    // 평가 결과를 문장·단어 숙련도와 복습일에 반영(SRS-STA-003/006, SRS-CNT-019 ④).
    const linked = attempts.filter((a) => a.history_id);
    await applyMasteryInTx(tx, linked, records[0].ended_at || now());
    // 일별 학습 요약(SRS-STA-007 ②)
    await addDailyInTx(tx, { history: records, attempts: linked });
  });
}

/**
 * 이력에 연결된 시도(쓰기·말하기).
 * @param {string} historyId
 */
export async function listAttempts(historyId) {
  return transaction([STORES.writingAttempts, STORES.speechAttempts, STORES.quizResults], 'readonly', async (tx) => {
    const w = await promisify(tx.objectStore(STORES.writingAttempts).index('history_id').getAll(historyId));
    const s = await promisify(tx.objectStore(STORES.speechAttempts).index('history_id').getAll(historyId));
    const q = await promisify(tx.objectStore(STORES.quizResults).index('history_id').getAll(historyId));
    return [...w.map((a) => ({ kind: 'write', ...a })), ...s.map((a) => ({ kind: 'speak', ...a })), ...q.map((a) => ({ kind: a.step_id ? 'blank' : 'quiz', ...a }))];
  });
}

/**
 * 콘텐츠의 학습 이력.
 * @param {string} contentId
 */
export async function listHistory(contentId) {
  return transaction([STORES.learningHistory], 'readonly', (tx) => promisify(tx.objectStore(STORES.learningHistory).index('content_id').getAll(contentId)));
}
