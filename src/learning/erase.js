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
 * @typedef {{ all?: boolean, contentIds?: string[], packageId?: string, from?: string, to?: string }} HistoryFilter
 *   all = 전체, contentIds = 콘텐츠별(복습·패키지 평가는 REVIEW_KEY), packageId = 그 패키지의 평가·복습 이력도 포함, from/to = 기간(YYYY-MM-DD, 기기 시간대, 양 끝 포함)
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
  // packageId: 그 패키지의 평가·복습 이력(콘텐츠 없음)도 함께 고른다.
  const hit = (h) => f.all || (f.packageId && !h.content_id && h.package_id === f.packageId)
    || (ids ? ids.has(h.content_id ?? REVIEW_KEY) : (r.from || r.to) ? inR(h.started_at) : false);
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
 * 원자료(이력·시도·단어 결과)로 숙련도(문장·단어)와 일별 요약(stat_daily)을 다시 쓴다(트랜잭션 안).
 * 기록이 없는 문장은 숙련도 레코드를 지우고(새 문장), 단어는 등록 직후 상태로 되돌린다.
 * tx는 sentence_mastery·vocabulary·stat_daily 쓰기를 포함해야 한다.
 * @param {IDBTransaction} tx
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} rest attempts는 kind가 붙은 시도(readRawInTx 결과)
 */
export async function writeDerivedInTx(tx, rest) {
  const m = replayMastery(rest);
  const ms = tx.objectStore(S.sentenceMastery);
  ms.clear();
  for (const rec of m.sentences.values()) ms.put(rec);
  const vs = tx.objectStore(S.vocabulary);
  for (const v of await promisify(vs.getAll())) {
    const w = m.words.get(v.id) || { mastery: 0, next_review_at: v.created_at };
    if (v.mastery !== w.mastery || v.next_review_at !== w.next_review_at) vs.put({ ...v, ...w });
  }
  // 일별 요약: 원자료로 다시 만든다(rebuildDaily와 같은 결과).
  const sd = tx.objectStore(S.statDaily);
  sd.clear();
  for (const row of dailyRows(rest).values()) sd.put(row);
  sd.put({ key: '_built', day: '', built_at: new Date().toISOString() });
}

/**
 * 트랜잭션 안에서 원자료를 모두 읽는다. 시도에는 kind(write·speak·quiz·blank)와 _store(저장소 이름)를 붙인다.
 * @param {IDBTransaction} tx
 */
export async function readRawInTx(tx) {
  const all = (st) => promisify(tx.objectStore(st).getAll());
  const [history, wordResults] = await Promise.all([all(S.learningHistory), all(S.wordQuizResults)]);
  const attempts = [];
  for (const [st, kind] of ATTEMPT_STORES) for (const a of await all(st)) attempts.push({ ...a, kind: kindOf(kind, a), _store: st });
  return { history, attempts, wordResults };
}

/** 원자료·파생 저장소(writeDerivedInTx·readRawInTx가 쓰는 저장소). */
export const RAW_DERIVED_STORES = Object.freeze([...RAW, S.sentenceMastery, S.vocabulary, S.statDaily]);

/**
 * 학습 이력을 지운다. 숙련도·일별 요약은 남은 기록으로 다시 계산한다.
 * @param {HistoryFilter} f
 * @returns {Promise<{ history: number, attempts: number, wordResults: number, files: number }>}
 */
export async function deleteHistory(f) {
  let picked;
  await transaction([...RAW, S.sentenceMastery, S.vocabulary, S.statDaily], 'readwrite', async (tx) => {
    const { history, attempts, wordResults } = await readRawInTx(tx);
    picked = selectHistory({ history, attempts, wordResults }, f);
    for (const id of picked.history) tx.objectStore(S.learningHistory).delete(id);
    for (const a of attempts) if (picked.attempts.has(a.id)) tx.objectStore(a._store).delete(a.id);
    for (const id of picked.wordResults) tx.objectStore(S.wordQuizResults).delete(id);
    const rest = {
      history: history.filter((h) => !picked.history.has(h.id)),
      attempts: attempts.filter((a) => !picked.attempts.has(a.id)),
      wordResults: wordResults.filter((w) => !picked.wordResults.has(w.id)),
    };
    await writeDerivedInTx(tx, rest);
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
  // 이력 전체를 읽지 않는다(1년치 2만 건 이상이면 화면 표시가 1초를 넘는다):
  // content_id 색인의 고유 키·건수만 세고, 최근 일시·이름은 started_at 색인을 최신부터 훑어 묶음마다 처음 만난 기록에서 얻는다.
  const [contents, wordResults] = await Promise.all([getAll(S.contents), countOf(S.wordQuizResults)]);
  const names = new Map(contents.filter((c) => !c.draft_of).map((c) => [c.id, c.name]));
  return transaction([S.learningHistory], 'readonly', async (tx) => {
    const store = tx.objectStore(S.learningHistory);
    const byContent = store.index('content_id');
    const ids = await new Promise((res, rej) => {
      const out = [];
      const q = byContent.openKeyCursor(null, 'nextunique');
      q.onsuccess = () => { const c = q.result; if (!c) { res(out); return; } out.push(/** @type {string} */ (c.key)); c.continue(); };
      q.onerror = () => rej(q.error);
    });
    const total = await promisify(store.count());
    const groups = new Map();
    let indexed = 0;
    for (const id of ids) {
      const n = await promisify(byContent.count(id));
      indexed += n;
      groups.set(id, { id, name: names.get(id) ?? null, count: n, last: '' });
    }
    // content_id가 null인 기록(복습)은 색인에 없으므로 전체 건수에서 뺀 값
    if (total > indexed) groups.set(REVIEW_KEY, { id: REVIEW_KEY, name: null, count: total - indexed, last: '' });
    let left = groups.size;
    await new Promise((res, rej) => {
      if (!left) { res(null); return; }
      const q = store.index('started_at').openCursor(null, 'prev');
      q.onsuccess = () => {
        const c = q.result;
        if (!c) { res(null); return; }
        const h = c.value;
        const g = groups.get(h.content_id ?? REVIEW_KEY);
        if (g && !g.last) {
          g.last = h.started_at || '';
          if (g.id !== REVIEW_KEY && !names.has(g.id)) g.name = h.content_name_snapshot ?? null;
          if (--left === 0) { res(null); return; }
        }
        c.continue();
      };
      q.onerror = () => rej(q.error);
    });
    return { history: total, wordResults, contents: [...groups.values()].sort((a, b) => b.last.localeCompare(a.last)) };
  });
}

/** @param {string} store */
async function countOf(store) {
  return transaction([store], 'readonly', (tx) => promisify(tx.objectStore(store).count()));
}

/**
 * 녹음 파일 목록(최근 순): 크기·날짜와 연결된 콘텐츠 이름. 녹음은 단계(content_step)가 소유하므로 단계의 콘텐츠로 찾고,
 * 단계가 없는 녹음(복습 학습)만 말하기 시도 → 이력을 하나씩 읽어 찾는다(이력 전체를 읽지 않는다).
 * @returns {Promise<{ id: string, size: number, created_at: string, content: string|null, review: boolean }[]>}
 */
export async function listRecordings() {
  const [metas, steps, contents] = await Promise.all([getAll(S.fileMeta), getAll(S.contentSteps), getAll(S.contents)]);
  const recs = metas.filter((m) => m.opfs_path.startsWith('recordings/'));
  const names = new Map(contents.map((c) => [c.id, c.name]));
  const stepContent = new Map(steps.map((s) => [s.id, s.content_id]));
  const unresolved = new Set(recs.filter((m) => !stepContent.has(m.owner_id)).map((m) => m.id));
  /** @type {Map<string, any>} */
  const owner = new Map();
  if (unresolved.size) {
    const speech = await getAll(S.speechAttempts);
    const hIds = new Map();
    for (const a of speech) if (a.recording_path && unresolved.has(a.recording_path) && !hIds.has(a.recording_path)) hIds.set(a.recording_path, a.history_id);
    await transaction([S.learningHistory], 'readonly', async (tx) => {
      const st = tx.objectStore(S.learningHistory);
      for (const [rid, hid] of hIds) { const h = await promisify(st.get(hid)); if (h) owner.set(rid, h); }
    });
  }
  return recs.map((m) => {
    const h = owner.get(m.id);
    const cid = stepContent.get(m.owner_id) ?? h?.content_id;
    return {
      id: m.id, size: Number(m.size) || 0, created_at: m.created_at, review: !stepContent.has(m.owner_id) && !!h && !h.content_id,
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
