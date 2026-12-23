/**
 * 암송 콘텐츠 구성(SRS-CNT-002~011)의 순수 함수. 저장 없이 메모리의 "구성(composition)"을 다룬다.
 *
 * 구성 = { content, steps, quizzes }
 * - content: contents 레코드(id, package_id, content_type, status, draft_of, name, description, ...)
 * - steps: [{ id, name, step_type, target_mode, settings, sentence_ids, source_step_id }] — 배열 순서가 곧 단계 번호
 *   source_step_id: 완료본을 편집본으로 복사할 때 원래 단계 ID(저장 시 원래 ID를 유지해 진도·이력 연결을 지킨다)
 *   blank_items: ⑨ 빈칸 채우기 단계의 문장별 빈칸 문제 { [sentenceId]: { blanks, manual, gen } }(BLK-009)
 * - quizzes: 퀴즈 콘텐츠 문항(quiz.js). 배열 순서가 곧 문항 번호. source_quiz_id는 source_step_id와 같은 역할.
 */
import { newId, now } from '../data/index.js';
import { normalizeSettings, defaultSettings } from './stepTypes.js';
import { QUIZ_LIMITS } from './quiz.js';

/** 규모 제한(파라미터 P-12, SRS-CNT-001/002/006/007/010). */
export const CONTENT_LIMITS = Object.freeze({
  perPackage: 200, sentences: 1000, steps: 200, name: 100, description: 1000, splitMax: 20,
});

/** 콘텐츠 유형. */
export const CONTENT_TYPES = Object.freeze(['recitation', 'quiz']);

/**
 * 새 콘텐츠 구성(초안).
 * @param {{ packageId: string, type: 'recitation'|'quiz', name: string }} p
 */
export function newComposition(p) {
  if (!CONTENT_TYPES.includes(p.type)) throw new Error('unknown content type ' + p.type);
  const t = now();
  return {
    content: {
      id: newId(), package_id: p.packageId, content_type: p.type, status: 'draft', draft_of: null,
      name: p.name.slice(0, CONTENT_LIMITS.name), description: '', voice_settings_json: {}, created_at: t, updated_at: t, progress: null,
    },
    steps: [],
    quizzes: [],
  };
}

/**
 * 단계 생성. 대상 문장은 문서 순서를 유지해 넘긴다.
 * @param {string} typeId
 * @param {string[]} [sentenceIds]
 * @param {'individual'|'range'} [targetMode]
 */
export function newStep(typeId, sentenceIds = [], targetMode = 'individual') {
  const settings = defaultSettings(typeId);
  settings.blanks.seed = Math.floor(Math.random() * 2 ** 31); // 단계마다 다른 빈칸(⑨)
  return { id: newId(), name: '', step_type: typeId, target_mode: targetMode, settings, sentence_ids: [...sentenceIds], source_step_id: null };
}

/**
 * 단계 추가: 목록 끝에 붙인다(추가 순서 = 단계 번호, SRS-CNT-006).
 * @returns {boolean} 단계 한도(200) 초과로 추가하지 못하면 false
 */
export function addStep(comp, step) {
  if (comp.steps.length >= CONTENT_LIMITS.steps) return false;
  comp.steps.push(step);
  return true;
}

/**
 * 단계 이동(▲▼ 1칸, 드래그, Alt+↑/↓ 공통). 번호는 배열 위치에서 다시 매겨진다.
 * @param {any[]} list
 * @param {number} from
 * @param {number} to
 * @returns {boolean} 이동했으면 true
 */
export function moveItem(list, from, to) {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return false;
  const [x] = list.splice(from, 1);
  list.splice(to, 0, x);
  return true;
}

/**
 * 단계 복제: 바로 아래에 삽입한다.
 * @returns {any | null} 복제된 단계(단계 한도 초과면 null)
 */
export function duplicateStep(comp, index) {
  if (comp.steps.length >= CONTENT_LIMITS.steps) return null;
  const src = comp.steps[index];
  const copy = { ...structuredClone(src), id: newId(), source_step_id: null };
  comp.steps.splice(index + 1, 0, copy);
  return copy;
}

/**
 * n문장씩 자동 분할(SRS-CNT-007): 단계의 대상 문장을 n개씩 나눠 같은 유형·조건의 단계 ⌈m/n⌉개로 바꾼다.
 * @param {any} comp
 * @param {number} index 분할할 단계 위치
 * @param {number} n 1~20
 * @returns {number} 결과 단계 수(제한 초과·대상 없음이면 0, 구성 불변)
 */
export function splitStep(comp, index, n) {
  const step = comp.steps[index];
  n = Math.round(n);
  if (!step || n < 1 || n > CONTENT_LIMITS.splitMax || step.sentence_ids.length === 0) return 0;
  const parts = [];
  for (let i = 0; i < step.sentence_ids.length; i += n) parts.push(step.sentence_ids.slice(i, i + n));
  if (comp.steps.length - 1 + parts.length > CONTENT_LIMITS.steps) return 0;
  const made = parts.map((ids, k) => (k === 0
    ? { ...step, sentence_ids: ids }
    : { ...structuredClone(step), id: newId(), source_step_id: null, sentence_ids: ids }));
  comp.steps.splice(index, 1, ...made);
  return made.length;
}

/**
 * 범위 지정(시작~끝 문장)을 문장 ID 목록으로 바꾼다.
 * @param {string[]} docSentenceIds 문서 순서의 문장 ID
 * @param {number} from 0부터
 * @param {number} to 0부터(포함)
 */
export function rangeIds(docSentenceIds, from, to) {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(docSentenceIds.length - 1, Math.max(from, to));
  return docSentenceIds.slice(a, b + 1);
}

/**
 * 콘텐츠 문장 목록(SRS-CNT-002/007): 단계에 배치한 문장을 중복 없이 문서 순서로 모은다.
 * @param {any} comp
 * @param {Map<string, number>} docOrder 문장 ID → 문서 순번
 * @returns {string[]}
 */
export function contentSentenceIds(comp, docOrder) {
  const set = new Set([...comp.steps.flatMap((s) => s.sentence_ids), ...(comp.quizzes || []).flatMap((q) => q.sentence_ids)]);
  return [...set].sort((a, b) => (docOrder.get(a) ?? Infinity) - (docOrder.get(b) ?? Infinity));
}

/**
 * 저장 전 검증(SRS-CNT-010/011). 문제 목록이 비어 있으면 저장할 수 있다.
 * @param {any} comp
 * @returns {{ key: string, stepId?: string }[]}
 */
export function validateComposition(comp) {
  const problems = [];
  const name = comp.content.name.trim();
  if (!name) problems.push({ key: 'editor.err.name' });
  if (name.length > CONTENT_LIMITS.name) problems.push({ key: 'editor.err.nameLong' });
  if ((comp.content.description || '').length > CONTENT_LIMITS.description) problems.push({ key: 'editor.err.descLong' });
  if (comp.content.content_type === 'quiz') {
    const qs = comp.quizzes || [];
    if (qs.length === 0) problems.push({ key: 'editor.err.noQuiz' });
    if (qs.length > QUIZ_LIMITS.perContent) problems.push({ key: 'editor.err.tooManyQuiz', params: { max: QUIZ_LIMITS.perContent } });
    for (const q of qs) if ((!q.sentence_ids.length && !q.payload?.vocabulary_id) || (q.quiz_type === 'blank' && !q.payload.blanks?.length)) problems.push({ key: 'editor.err.emptyQuiz', quizId: q.id });
    return problems;
  }
  if (comp.steps.length === 0) problems.push({ key: 'editor.err.noStep' });
  if (comp.steps.length > CONTENT_LIMITS.steps) problems.push({ key: 'editor.err.tooManySteps' });
  for (const s of comp.steps) if (s.sentence_ids.length === 0) problems.push({ key: 'editor.err.emptyStep', stepId: s.id });
  if (new Set(comp.steps.flatMap((s) => s.sentence_ids)).size > CONTENT_LIMITS.sentences) problems.push({ key: 'editor.err.tooManySentences' });
  return problems;
}

/**
 * 같은 패키지에 같은 이름이 있는지(SRS-CNT-010 경고). 자기 자신과 자신의 완료본은 제외한다.
 * @param {any} content
 * @param {any[]} others 패키지의 다른 콘텐츠 레코드
 */
export function hasDuplicateName(content, others) {
  const name = content.name.trim().toLowerCase();
  return !!name && others.some((o) => o.id !== content.id && o.id !== content.draft_of && o.draft_of !== content.id && o.name.trim().toLowerCase() === name);
}

/**
 * 완료본의 편집본(초안) 구성을 만든다(SRS-CNT-012). 단계는 새 ID를 받고 원래 ID를 source_step_id로 기억한다.
 * @param {any} comp 완료본 구성
 */
export function draftFrom(comp) {
  const t = now();
  return {
    content: { ...structuredClone(comp.content), id: newId(), status: 'draft', draft_of: comp.content.id, progress: null, updated_at: t },
    steps: comp.steps.map((s) => ({ ...structuredClone(s), id: newId(), source_step_id: s.id })),
    quizzes: (comp.quizzes || []).map((q) => ({ ...structuredClone(q), id: newId(), source_quiz_id: q.id })),
  };
}

/**
 * 콘텐츠 복제(SRS-CNT-013): 새 ID, "원래 이름 (사본)", 구성 복사, 진도·이력은 복사하지 않음.
 * @param {any} comp
 * @param {string} suffix 이름 뒤에 붙일 말(예: " (사본)")
 */
export function duplicateComposition(comp, suffix) {
  const t = now();
  const base = comp.content.name.slice(0, CONTENT_LIMITS.name - suffix.length);
  return {
    content: { ...structuredClone(comp.content), id: newId(), draft_of: null, name: base + suffix, progress: null, created_at: t, updated_at: t, auto: undefined },
    steps: comp.steps.map((s) => ({ ...structuredClone(s), id: newId(), source_step_id: null })),
    quizzes: (comp.quizzes || []).map((q) => ({ ...structuredClone(q), id: newId(), source_quiz_id: null })),
  };
}

/**
 * 단계 레코드의 조건을 정리한다(로드·저장 시).
 * @param {any} step
 */
export function cleanStep(step) {
  return { ...step, settings: normalizeSettings(step.step_type, step.settings) };
}

/**
 * 문서 순번 목록을 "1–3, 5" 같은 짧은 범위 표기로 바꾼다(1부터 표시).
 * @param {number[]} indexes 0부터의 순번
 */
export function formatRanges(indexes) {
  const xs = [...new Set(indexes)].filter((i) => i >= 0).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    out.push(j > i ? `${xs[i] + 1}–${xs[j] + 1}` : `${xs[i] + 1}`);
    i = j;
  }
  return out.join(', ');
}

/**
 * 문항 추가(CNT-017/018): 목록 끝에 붙인다. 콘텐츠당 500문항 제한.
 * @param {any} comp
 * @param {any[]} items
 * @returns {number} 추가한 수(제한으로 일부만 추가될 수 있다)
 */
export function addQuizItems(comp, items) {
  const room = Math.max(0, QUIZ_LIMITS.perContent - comp.quizzes.length);
  const add = items.slice(0, room);
  comp.quizzes.push(...add);
  return add.length;
}
