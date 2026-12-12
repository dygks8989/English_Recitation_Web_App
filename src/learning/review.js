/**
 * 숙련도 저장·복습 목록·통계 조회(SRS-STA-003/005/006/007/008, SRS-CNT-019 ④).
 * 규칙은 mastery.js·stats.js 순수 함수, 이 파일은 IndexedDB 읽기·쓰기만 맡는다.
 */
import { transaction, promisify, STORES } from '../data/index.js';
import { sessionScores, sessionWordResults, applySentenceScore, applyWordResult, MASTERY_DONE } from './mastery.js';
import { dailyRows, mergeDaily, studyStreak } from './stats.js';

/**
 * 이력 저장 트랜잭션 안에서 숙련도를 반영한다(문장: sentence_mastery, 퀴즈 단어 문항: vocabulary).
 * tx는 sentence_mastery·vocabulary 저장소를 포함해야 한다.
 * @param {IDBTransaction} tx
 * @param {any[]} attempts
 * @param {string} at 평가 일시
 */
export async function applyMasteryInTx(tx, attempts, at) {
  const ms = tx.objectStore(STORES.sentenceMastery);
  for (const [id, rate] of sessionScores(attempts)) {
    const rec = await promisify(ms.get(id));
    ms.put(applySentenceScore(rec || null, id, rate, at));
  }
  const vs = tx.objectStore(STORES.vocabulary);
  for (const [vid, ok] of sessionWordResults(attempts)) {
    const v = await promisify(vs.get(vid));
    if (v) vs.put({ ...v, ...applyWordResult(v.mastery ?? 0, ok, at) });
  }
}

/**
 * 이력 저장 트랜잭션 안에서 일별 요약(stat_daily)에 더한다. tx는 stat_daily를 포함해야 한다.
 * @param {IDBTransaction} tx
 * @param {{ history?: any[], attempts?: any[], wordResults?: any[] }} data
 * @param {Map<string, any>} [historyById]
 */
export async function addDailyInTx(tx, data, historyById) {
  const st = tx.objectStore(STORES.statDaily);
  const rows = dailyRows({ history: data.history || [], attempts: data.attempts || [], wordResults: data.wordResults || [] }, historyById);
  for (const row of rows.values()) st.put(mergeDaily(await promisify(st.get(row.key)), row));
}

/**
 * 단어 학습 시도 저장 + 단어 숙련도 반영(SRS-WQZ-011, SRS-STA-006). 같은 ID는 덮어쓴다("정답으로 인정").
 * 본 출제(round 0)만 숙련도에 반영한다. 반영 전 숙련도를 결과에 mastery_before로 남겨,
 * 정답으로 인정해 같은 결과를 다시 저장할 때 오답 반영을 되돌리고 정답으로 다시 계산한다.
 * @param {any[]} records
 */
export async function recordWordResults(records) {
  if (!records.length) return;
  await transaction([STORES.wordQuizResults, STORES.vocabulary, STORES.statDaily], 'readwrite', async (tx) => {
    const rs = tx.objectStore(STORES.wordQuizResults);
    const vs = tx.objectStore(STORES.vocabulary);
    const sd = tx.objectStore(STORES.statDaily);
    for (const r of records) {
      const rec = { ...r };
      const prev = await promisify(rs.get(r.id));
      if ((r.round ?? 0) === 0) {
        const v = await promisify(vs.get(r.vocabulary_id));
        if (v) {
          const before = prev?.mastery_before ?? v.mastery ?? 0;
          rec.mastery_before = before;
          vs.put({ ...v, ...applyWordResult(before, !!r.is_correct, r.created_at) });
        }
      }
      rs.put(rec);
      // 일별 요약: 새 결과는 전부 더하고, 덮어쓰기(정답 인정)는 정답 수 차이만 더한다.
      if (!prev) await addDailyInTx(tx, { wordResults: [rec] });
      else if ((r.round ?? 0) === 0 && !!prev.is_correct !== !!r.is_correct) {
        const [row] = dailyRows({ history: [], attempts: [], wordResults: [rec] }).values();
        const old = await promisify(sd.get(row.key));
        if (old) sd.put({ ...old, q_ok: old.q_ok + (r.is_correct ? 1 : -1) });
      }
    }
  });
}

/**
 * 문장들의 숙련도 레코드.
 * @param {string[]} ids
 * @returns {Promise<Map<string, any>>}
 */
export async function getMastery(ids) {
  return transaction([STORES.sentenceMastery], 'readonly', async (tx) => {
    const ms = tx.objectStore(STORES.sentenceMastery);
    const out = new Map();
    for (const id of new Set(ids)) {
      const r = await promisify(ms.get(id));
      if (r) out.set(id, r);
    }
    return out;
  });
}

/**
 * 복습 화면 데이터(SRS-STA-005/006): 오늘의 복습 문장(기한 경과 포함)·취약 문장·복습할 단어.
 * 삭제·병합된 문장은 뺀다. 문장은 문서 → 문서 안 순서로 정렬한다.
 * @param {Date} [nowDate]
 */
export async function loadReview(nowDate = new Date()) {
  const nowIso = nowDate.toISOString();
  return transaction([STORES.sentenceMastery, STORES.sentences, STORES.documents, STORES.vocabulary], 'readonly', async (tx) => {
    const ms = tx.objectStore(STORES.sentenceMastery);
    const due = await promisify(ms.index('next_review_at').getAll(IDBKeyRange.upperBound(nowIso)));
    const weak = await promisify(ms.index('is_weak').getAll(1));
    const ss = tx.objectStore(STORES.sentences);
    const ds = tx.objectStore(STORES.documents);
    const docs = new Map();
    const join = async (list) => {
      const out = [];
      for (const m of list) {
        const s = await promisify(ss.get(m.sentence_id));
        if (!s || s.deleted_at || s.merged_into) continue;
        if (!docs.has(s.document_id)) docs.set(s.document_id, await promisify(ds.get(s.document_id)));
        const d = docs.get(s.document_id);
        if (!d) continue;
        out.push({ mastery: m, sentence: s, document: { id: d.id, title: d.title } });
      }
      return out.sort((a, b) => a.document.title.localeCompare(b.document.title) || a.document.id.localeCompare(b.document.id) || (a.sentence.order_no ?? 0) - (b.sentence.order_no ?? 0));
    };
    const words = await promisify(tx.objectStore(STORES.vocabulary).index('next_review_at').getAll(IDBKeyRange.upperBound(nowIso)));
    return { due: await join(due), weak: await join(weak), words: words.sort((a, b) => a.next_review_at.localeCompare(b.next_review_at)) };
  });
}

/**
 * "오늘의 복습" 개수(홈 화면 카드).
 * @param {Date} [nowDate]
 * @returns {Promise<{ sentences: number, words: number, weak: number }>}
 */
export async function reviewCounts(nowDate = new Date()) {
  const r = await loadReview(nowDate);
  return { sentences: r.due.length, words: r.words.length, weak: r.weak.length };
}

const S = STORES;
const RAW = [S.learningHistory, S.writingAttempts, S.speechAttempts, S.quizResults, S.wordQuizResults];
const attemptKinds = (w, s, q) => [
  ...w.map((a) => ({ ...a, kind: 'write' })), ...s.map((a) => ({ ...a, kind: 'speak' })),
  ...q.map((a) => ({ ...a, kind: a.quiz_type ? 'quiz' : 'blank' })), // 빈칸 단계·복습 빈칸은 quiz_type이 없다
];

/**
 * 일별 요약을 원자료로 다시 만든다(이전 버전 DB에서 처음 통계를 열 때 1회). 한 트랜잭션이라 그동안의 저장과 섞이지 않는다.
 */
export async function rebuildDaily() {
  await transaction([...RAW, S.statDaily], 'readwrite', async (tx) => {
    const all = (st) => promisify(tx.objectStore(st).getAll());
    const [history, w, s, q, wordResults] = await Promise.all(RAW.map(all));
    const rows = dailyRows({ history, attempts: attemptKinds(w, s, q), wordResults });
    const sd = tx.objectStore(S.statDaily);
    sd.clear();
    for (const r of rows.values()) sd.put(r);
    sd.put({ key: '_built', day: '', built_at: new Date().toISOString() });
  });
}

/**
 * 연속 학습일·오늘 학습 시간(홈 "오늘의 학습" 카드). 일별 요약만 읽는다.
 * @param {Date} [now]
 */
export async function loadStreak(now = new Date()) {
  const built = await transaction([S.statDaily], 'readonly', (tx) => promisify(tx.objectStore(S.statDaily).get('_built')));
  if (!built) await rebuildDaily();
  const rows = await transaction([S.statDaily], 'readonly', (tx) => promisify(tx.objectStore(S.statDaily).getAll()));
  return studyStreak(rows.filter((r) => r.key !== '_built'), now);
}

/**
 * 통계 화면 자료(SRS-STA-007): 일별 요약 전체, 완료본 콘텐츠·패키지, 콘텐츠 문장, 문장 숙련도.
 */
export async function loadStatSummary() {
  const built = await transaction([S.statDaily], 'readonly', (tx) => promisify(tx.objectStore(S.statDaily).get('_built')));
  if (!built) await rebuildDaily();
  return transaction([S.statDaily, S.contents, S.contentSentences, S.packages, S.sentenceMastery], 'readonly', async (tx) => {
    const all = (st) => promisify(tx.objectStore(st).getAll());
    const [daily, contents, cs, packages, mastery] = await Promise.all([all(S.statDaily), all(S.contents), all(S.contentSentences), all(S.packages), all(S.sentenceMastery)]);
    const done = contents.filter((c) => c.status === 'done' && !c.draft_of);
    return {
      daily: daily.filter((r) => r.key !== '_built'),
      contents: done.map((c) => ({ id: c.id, name: c.name, package_id: c.package_id, content_type: c.content_type })),
      packages: packages.map((p) => ({ id: p.id, name: p.name })),
      contentSentences: cs.map((x) => ({ content_id: x.content_id, sentence_id: x.sentence_id })),
      mastery: new Map(mastery.map((m) => [m.sentence_id, m.mastery])),
      doneAt: MASTERY_DONE,
    };
  });
}

/**
 * 학습 결과 목록 원자료(SRS-STA-008): 최근 순으로 조건에 맞는 이력과 단어 학습 결과를 읽는다.
 * limit이 있으면 세션 limit개를 넘길 때까지만 읽는다(화면 목록). CSV는 limit 없이 전부.
 * @param {{ from?: string|null, to?: string|null }} range
 * @param {(r: any) => boolean} keepHistory 이력 조건(패키지·콘텐츠·학습 방식)
 * @param {boolean} words 단어 학습 결과 포함 여부
 * @param {number} [limit]
 * @returns {Promise<{ history: any[], wordResults: any[] }>}
 */
export async function loadResults(range, keepHistory, words, limit = Infinity) {
  const key = range.from || range.to
    ? (range.from && range.to ? IDBKeyRange.bound(range.from, range.to, false, true) : range.from ? IDBKeyRange.lowerBound(range.from) : IDBKeyRange.upperBound(range.to, true))
    : null;
  const scan = (tx, store, index, keep, sessionOf) => new Promise((resolve, reject) => {
    const out = [];
    const sessions = new Set();
    const req = tx.objectStore(store).index(index).openCursor(key, 'prev');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) { resolve(out); return; }
      const v = cur.value;
      if (keep(v)) {
        const k = sessionOf(v);
        if (!sessions.has(k) && sessions.size >= limit) { resolve(out); return; }
        sessions.add(k);
        out.push(v);
      }
      cur.continue();
    };
  });
  return transaction([S.learningHistory, S.wordQuizResults], 'readonly', async (tx) => ({
    history: await scan(tx, S.learningHistory, 'started_at', keepHistory, (r) => `${r.content_id}|${r.step_id ?? ''}|${r.started_at}`),
    wordResults: words ? await scan(tx, S.wordQuizResults, 'created_at', () => true, (r) => r.session_id) : [],
  }));
}
