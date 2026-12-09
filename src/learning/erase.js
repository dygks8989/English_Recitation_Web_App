/**
 * 사용자 데이터 삭제(SRS-SEC-009): 학습 이력(콘텐츠별·기간·전체)과 녹음 파일(개별·기간·전체).
 * 이력을 지우면 같은 트랜잭션에서 남은 기록으로 숙련도(문장·단어)와 일별 요약(stat_daily)을 다시 만들어
 * 복습·통계가 지운 기록을 더 이상 반영하지 않게 한다. 연결된 녹음 파일은 트랜잭션이 끝난 뒤 지운다.
 */
import { transaction, promisify, getAll, deleteFile, STORES } from '../data/index.js';
import { replayMastery } from './mastery.js';
import { dailyRows, dayRange } from './stats.js';

const S = STORES;
const RAW = [S.learningHistory, S.writingAttempts, S.speechAttempts, S.quizResults, S.wordQuizResults];
const ATTEMPT_STORES = [[S.writingAttempts, 'write'], [S.speechAttempts, 'speak'], [S.quizResults, null]];
const kindOf = (store, a) => store || (a.quiz_type ? 'quiz' : 'blank');

/** 콘텐츠 없는 이력(복습 학습)의 묶음 키. */
export const REVIEW_KEY = '__review';

/**
 * @typedef {{ all?: boolean, contentIds?: string[], from?: string, to?: string }} HistoryFilter
 *   all = 전체, contentIds = 콘텐츠별(복습은 REVIEW_KEY), from/to = 기간(YYYY-MM-DD, 기기 시간대, 양 끝 포함)
 */

/**
 * 지울 대상 고르기(순수 함수). 이력은 시작 일시, 단어 학습 결과는 생성 일시로 기간을 본다.
 * 콘텐츠별 삭제에는 단어 학습 결과가 들어가지 않는다(콘텐츠와 무관).
 * 이력에 딸린 시도·문항 결과는 이력과 함께, 녹음은 지운 이력·시도가 가리키는 파일 중 남은 기록이 쓰지 않는 것만.
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} data
 * @param {HistoryFilter} f
 * @returns {{ history: Set<string>, attempts: Set<string>, wordResults: Set<string>, files: string[] }}
 */
export function selectHistory(data, f) {
  const r = f.from || f.to ? dayRange(f.from || '', f.to || '') : { from: null, to: null };
  const inR = (iso) => (!r.from || iso >= r.from) && (!r.to || iso < r.to);
  const ids = f.contentIds ? new Set(f.contentIds) : null;
  const hit = (h) => f.all || (ids ? ids.has(h.content_id ?? REVIEW_KEY) : (r.from || r.to) ? inR(h.started_at) : false);
  const history = new Set(data.history.filter(hit).map((h) => h.id));
  const attempts = new Set(data.attempts.filter((a) => history.has(a.history_id)).map((a) => a.id));
  const wordResults = new Set(ids ? [] : data.wordResults.filter((w) => f.all || ((r.from || r.to) && inR(w.created_at))).map((w) => w.id));
  const filesOf = (h) => h.result_json?.recordings || [];
  const gone = new Set();
  const kept = new Set();
  for (const h of data.history) for (const id of filesOf(h)) (history.has(h.id) ? gone : kept).add(id);
  for (const a of data.attempts) if (a.recording_path) (attempts.has(a.id) ? gone : kept).add(a.recording_path);
  return { history, attempts, wordResults, files: [...gone].filter((id) => !kept.has(id)) };
}

/**
 * 학습 이력을 지운다. 숙련도·일별 요약은 남은 기록으로 다시 계산한다.
 * @param {HistoryFilter} f
 * @returns {Promise<{ history: number, attempts: number, wordResults: number, files: number }>}
 */
export async function deleteHistory(f) {
  let picked;
  await transaction([...RAW, S.sentenceMastery, S.vocabulary, S.statDaily], 'readwrite', async (tx) => {
    const all = (st) => promisify(tx.objectStore(st).getAll());
    const [history, wordResults] = await Promise.all([all(S.learningHistory), all(S.wordQuizResults)]);
    const attempts = [];
    for (const [st, kind] of ATTEMPT_STORES) for (const a of await all(st)) attempts.push({ ...a, kind: kindOf(kind, a), _store: st });
    picked = selectHistory({ history, attempts, wordResults }, f);
    for (const id of picked.history) tx.objectStore(S.learningHistory).delete(id);
    for (const a of attempts) if (picked.attempts.has(a.id)) tx.objectStore(a._store).delete(a.id);
    for (const id of picked.wordResults) tx.objectStore(S.wordQuizResults).delete(id);
    const rest = {
      history: history.filter((h) => !picked.history.has(h.id)),
      attempts: attempts.filter((a) => !picked.attempts.has(a.id)),
      wordResults: wordResults.filter((w) => !picked.wordResults.has(w.id)),
    };
    // 숙련도: 남은 기록으로 처음부터. 기록이 없는 문장은 레코드를 지우고(새 문장), 단어는 등록 직후 상태로 되돌린다.
    const m = replayMastery(rest);
    const ms = tx.objectStore(S.sentenceMastery);
    ms.clear();
    for (const rec of m.sentences.values()) ms.put(rec);
    const vs = tx.objectStore(S.vocabulary);
    for (const v of await promisify(vs.getAll())) {
      const w = m.words.get(v.id) || { mastery: 0, next_review_at: v.created_at };
      if (v.mastery !== w.mastery || v.next_review_at !== w.next_review_at) vs.put({ ...v, ...w });
    }
    // 일별 요약: 남은 원자료로 다시 만든다(rebuildDaily와 같은 결과).
    const sd = tx.objectStore(S.statDaily);
    sd.clear();
    for (const row of dailyRows(rest).values()) sd.put(row);
    sd.put({ key: '_built', day: '', built_at: new Date().toISOString() });
  });
  for (const id of picked.files) await deleteFile(id).catch(() => {});
  return { history: picked.history.size, attempts: picked.attempts.size, wordResults: picked.wordResults.size, files: picked.files.length };
}

/**
 * 이력 삭제 화면 자료: 콘텐츠별 이력 수(이름은 지금 콘텐츠 이름, 없으면 마지막 스냅샷), 전체 건수.
 * @returns {Promise<{ history: number, wordResults: number, contents: { id: string, name: string|null, count: number, last: string }[] }>}
 *   name null = 복습 학습(REVIEW_KEY)
 */
export async function historyOverview() {
  const [history, wordResults, contents] = await Promise.all([getAll(S.learningHistory), getAll(S.wordQuizResults), getAll(S.contents)]);
  const names = new Map(contents.filter((c) => !c.draft_of).map((c) => [c.id, c.name]));
  const by = new Map();
  for (const h of history) {
    const id = h.content_id ?? REVIEW_KEY;
    const g = by.get(id) || { id, name: id === REVIEW_KEY ? null : names.get(id) ?? h.content_name_snapshot, count: 0, last: '' };
    g.count++;
    if (h.started_at > g.last) { g.last = h.started_at; if (id !== REVIEW_KEY && !names.has(id)) g.name = h.content_name_snapshot; }
    by.set(id, g);
  }
  return { history: history.length, wordResults: wordResults.length, contents: [...by.values()].sort((a, b) => b.last.localeCompare(a.last)) };
}

/**
 * 녹음 파일 목록(최근 순): 크기·날짜와 연결된 콘텐츠 이름(이력 → 단계의 콘텐츠 순으로 찾는다).
 * @returns {Promise<{ id: string, size: number, created_at: string, content: string|null, review: boolean }[]>}
 */
export async function listRecordings() {
  const [metas, history, speech, steps, contents] = await Promise.all([getAll(S.fileMeta), getAll(S.learningHistory), getAll(S.speechAttempts), getAll(S.contentSteps), getAll(S.contents)]);
  const hById = new Map(history.map((h) => [h.id, h]));
  const owner = new Map();
  for (const h of history) for (const id of h.result_json?.recordings || []) owner.set(id, h);
  for (const a of speech) if (a.recording_path && !owner.has(a.recording_path) && hById.has(a.history_id)) owner.set(a.recording_path, hById.get(a.history_id));
  const names = new Map(contents.map((c) => [c.id, c.name]));
  const stepContent = new Map(steps.map((s) => [s.id, s.content_id]));
  return metas.filter((m) => m.opfs_path.startsWith('recordings/')).map((m) => {
    const h = owner.get(m.id);
    const cid = h ? h.content_id : stepContent.get(m.owner_id);
    return {
      id: m.id, size: Number(m.size) || 0, created_at: m.created_at, review: !!h && !h.content_id,
      content: cid ? names.get(cid) ?? h?.content_name_snapshot ?? null : null,
    };
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/**
 * 기간에 든 항목(created_at 기준, 양 끝 날짜 포함).
 * @template {{ created_at: string }} T
 * @param {T[]} list
 * @param {string} from YYYY-MM-DD
 * @param {string} to YYYY-MM-DD
 * @returns {T[]}
 */
export function inPeriod(list, from, to) {
  const r = dayRange(from || '', to || '');
  return list.filter((x) => (!r.from || x.created_at >= r.from) && (!r.to || x.created_at < r.to));
}

/**
 * 녹음 파일을 지운다(OPFS 파일 + file_meta). 이력의 녹음 ID는 남고 파일만 없어진다(보존 정책과 같다).
 * @param {string[]} ids
 * @returns {Promise<number>}
 */
export async function deleteRecordings(ids) {
  for (const id of ids) await deleteFile(id);
  return ids.length;
}
