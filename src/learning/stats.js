/**
 * 학습 통계·결과 조회 집계(SRS-STA-007/008). 저장소에서 읽은 레코드를 받아 계산만 하는 순수 함수.
 *
 * 지표 정의:
 * - 학습 횟수(세션 수): 단계 완료 1번(문장별 이력 여러 건 = 같은 content·step·started_at), 퀴즈 풀이 1번, 단어 학습 1번(session_id).
 * - 학습 시간(분): 이력 active_seconds 합 + 단어 학습 응답 시간(response_ms) 합.
 * - 완료율: 학습 완료(숙련도 ≥ 3) 문장 / 대상 콘텐츠의 전체 문장(현재 값, 기간과 무관).
 * - 정답률: 정답 문항 / 전체 문항. 퀴즈 콘텐츠 문항 결과 + 단어 학습 본 출제(round 0).
 * - 평균 일치율: 평가형 단계 시도(쓰기·말하기의 연습 제외, 빈칸)의 일치율 평균.
 * - 평균 발음 점수: 말하기 시도 pron_scores_json.overall 평균(발음 평가를 쓰지 않으면 값 없음).
 * 시도·문항 결과는 history_id로 이력에 연결해 콘텐츠·학습 방식 필터를 적용한다.
 * 화면은 일별 요약(stat_daily, dailyRows·aggregateDaily)으로 집계하고, 원자료 함수(filterStatData·aggregateStats)는
 * 요약을 처음 만들 때와 시험의 기준값으로 쓴다.
 */

/** 학습 방식 필터 값(단계 유형 9종 + 퀴즈 + 단어 학습). */
export const STAT_METHODS = Object.freeze(['see_listen', 'listen_only', 'see_repeat', 'listen_repeat', 'chain_speak', 'range_recite', 'first_word', 'write_recite', 'fill_blank', 'quiz', 'word', 'read']);
/** 집계 단위. */
export const STAT_UNITS = Object.freeze(['day', 'week', 'month']);
/** 기간 프리셋(일, STA-008). */
export const STAT_PRESETS = Object.freeze([7, 30, 0]);

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * 일시가 속한 집계 구간 키(기기 시간대). 주는 월요일 시작 날짜, 월은 YYYY-MM.
 * @param {string} iso
 * @param {'day'|'week'|'month'} unit
 */
export function bucketKey(iso, unit) {
  const d = new Date(iso);
  if (unit === 'month') return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  if (unit === 'week') {
    const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
    return dayKey(m);
  }
  return dayKey(d);
}

/**
 * 기간 프리셋 → [시작, 끝) 일시. days 0 = 전체(null).
 * @param {number} days
 * @param {Date} [now]
 * @returns {{ from: string | null, to: string | null }}
 */
export function presetRange(days, now = new Date()) {
  if (!days) return { from: null, to: null };
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const start = new Date(end);
  start.setDate(start.getDate() - days);
  return { from: start.toISOString(), to: end.toISOString() };
}

/**
 * 날짜 입력값(YYYY-MM-DD, 기기 시간대) 2개 → [시작 0시, 끝 다음 날 0시).
 * @param {string} fromDay
 * @param {string} toDay
 */
export function dayRange(fromDay, toDay) {
  const p = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const from = fromDay ? p(fromDay).toISOString() : null;
  let to = null;
  if (toDay) { const e = p(toDay); e.setDate(e.getDate() + 1); to = e.toISOString(); }
  return { from, to };
}

const inRange = (iso, f) => (!f.from || iso >= f.from) && (!f.to || iso < f.to);
const sessionKey = (r) => `${r.content_id}|${r.step_id ?? ''}|${r.started_at}`;

/**
 * 필터를 적용한 이력·시도·단어 결과.
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} data
 *   attempts: kind write|speak|blank|quiz(history_id 필수)
 * @param {{ from?: string|null, to?: string|null, packageId?: string|null, contentId?: string|null, method?: string|null }} f
 * @param {Map<string, string>} contentPackage content_id → package_id
 */
export function filterStatData(data, f, contentPackage) {
  const okContent = (cid) => (!f.contentId || cid === f.contentId) && (!f.packageId || contentPackage.get(cid) === f.packageId);
  const history = data.history.filter((r) => inRange(r.started_at, f) && okContent(r.content_id) && (!f.method || f.method === r.method));
  const ids = new Set(data.history.filter((r) => okContent(r.content_id) && (!f.method || f.method === r.method)).map((r) => r.id));
  const attempts = data.attempts.filter((a) => ids.has(a.history_id) && inRange(a.created_at, f));
  const wordAllowed = !f.packageId && !f.contentId && (!f.method || f.method === 'word');
  const wordResults = wordAllowed ? data.wordResults.filter((r) => inRange(r.created_at, f)) : [];
  return { history, attempts, wordResults };
}

const emptyAcc = () => ({ sessions: new Set(), seconds: 0, qOk: 0, qN: 0, mSum: 0, mN: 0, pSum: 0, pN: 0 });

function addTo(acc, kind, x) {
  if (kind === 'history') {
    acc.sessions.add(sessionKey(x));
    acc.seconds += Number(x.active_seconds) || 0;
  } else if (kind === 'word') {
    acc.sessions.add('w|' + x.session_id);
    acc.seconds += (Number(x.response_ms) || 0) / 1000;
    if ((x.round ?? 0) === 0) { acc.qN++; if (x.is_correct) acc.qOk++; }
  } else if (x.kind === 'quiz') {
    acc.qN++; if (x.is_correct) acc.qOk++;
  } else if (!x.practice && x.match_rate != null) {
    acc.mSum += Number(x.match_rate); acc.mN++;
    const p = x.pron_scores_json?.overall;
    if (x.kind === 'speak' && p != null) { acc.pSum += Number(p); acc.pN++; }
  }
}

const r1 = (x) => Math.round(x * 10) / 10;
const finish = (acc) => ({
  sessions: acc.sessions.size, minutes: r1(acc.seconds / 60),
  accuracy: acc.qN ? r1((acc.qOk / acc.qN) * 100) : null, questions: acc.qN,
  avgMatch: acc.mN ? r1(acc.mSum / acc.mN) : null, avgPron: acc.pN ? r1(acc.pSum / acc.pN) : null,
});

/**
 * 구간별 지표와 합계. 학습이 없는 구간은 행을 만들지 않는다.
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} data filterStatData 결과
 * @param {'day'|'week'|'month'} unit
 * @returns {{ rows: { key: string, sessions: number, minutes: number, accuracy: number|null, questions: number, avgMatch: number|null, avgPron: number|null }[],
 *             total: { sessions: number, minutes: number, accuracy: number|null, questions: number, avgMatch: number|null, avgPron: number|null } }}
 */
export function aggregateStats(data, unit) {
  const buckets = new Map();
  const total = emptyAcc();
  const put = (iso, kind, x) => {
    const k = bucketKey(iso, unit);
    if (!buckets.has(k)) buckets.set(k, emptyAcc());
    addTo(buckets.get(k), kind, x);
    addTo(total, kind, x);
  };
  for (const r of data.history) put(r.started_at, 'history', r);
  for (const a of data.attempts) put(a.created_at, 'attempt', a);
  for (const w of data.wordResults) put(w.created_at, 'word', w);
  const rows = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, acc]) => ({ key, ...finish(acc) }));
  return { rows, total: finish(total) };
}

/**
 * 일별 요약 행(stat_daily). 통계 화면이 원본 이력을 매번 읽지 않도록(1년치 ≤ 2초, STA-007 ②)
 * 이력 저장 때 날짜(기기 시간대)·콘텐츠·학습 방식별 합계를 더해 둔다. 합계 규칙은 aggregateStats와 같다.
 * - sessions: 단계·퀴즈 세션 수, word_sessions: 단어 학습 session_id 목록(같은 세션이 여러 번 저장되므로 합집합으로 센다)
 * @typedef {{ key: string, day: string, content_id: string, method: string, sessions: number, word_sessions: string[],
 *   seconds: number, q_ok: number, q_n: number, m_sum: number, m_n: number, p_sum: number, p_n: number }} DailyRow
 */

/**
 * 원자료 → 일별 요약 행. 시도는 history_id로 이력의 콘텐츠·학습 방식을 따른다.
 * @param {{ history: any[], attempts: any[], wordResults: any[] }} data
 * @param {Map<string, any>} [historyById] 시도가 가리키는 이력(기본: data.history)
 * @returns {Map<string, DailyRow>}
 */
export function dailyRows(data, historyById) {
  const hist = historyById || new Map(data.history.map((r) => [r.id, r]));
  const accs = new Map();
  const put = (iso, cid, method, kind, x) => {
    const day = bucketKey(iso, 'day');
    const key = `${day}|${cid ?? ''}|${method}`;
    if (!accs.has(key)) accs.set(key, { day, content_id: cid ?? '', method, acc: emptyAcc() });
    addTo(accs.get(key).acc, kind, x);
  };
  for (const r of data.history) put(r.started_at, r.content_id, r.method, 'history', r);
  for (const a of data.attempts) {
    const h = hist.get(a.history_id);
    if (h) put(a.created_at, h.content_id, h.method, 'attempt', a);
  }
  for (const w of data.wordResults) put(w.created_at, '', 'word', 'word', w);
  const out = new Map();
  for (const [key, { day, content_id, method, acc }] of accs) {
    const ids = [...acc.sessions];
    out.set(key, {
      key, day, content_id, method, sessions: ids.filter((x) => !x.startsWith('w|')).length, word_sessions: ids.filter((x) => x.startsWith('w|')).map((x) => x.slice(2)),
      seconds: acc.seconds, q_ok: acc.qOk, q_n: acc.qN, m_sum: acc.mSum, m_n: acc.mN, p_sum: acc.pSum, p_n: acc.pN,
    });
  }
  return out;
}

/**
 * 일별 요약 행 더하기(이력 저장 때 기존 행에 새 합계를 더한다).
 * @param {DailyRow | null | undefined} prev
 * @param {DailyRow} delta
 * @returns {DailyRow}
 */
export function mergeDaily(prev, delta) {
  if (!prev) return { ...delta, word_sessions: [...delta.word_sessions] };
  const sum = (k) => (prev[k] || 0) + (delta[k] || 0);
  return {
    ...prev, sessions: sum('sessions'), word_sessions: [...new Set([...prev.word_sessions, ...delta.word_sessions])],
    seconds: sum('seconds'), q_ok: sum('q_ok'), q_n: sum('q_n'), m_sum: sum('m_sum'), m_n: sum('m_n'), p_sum: sum('p_sum'), p_n: sum('p_n'),
  };
}

/**
 * 일별 요약 행으로 구간별 지표·합계(aggregateStats(filterStatData(...))와 같은 결과).
 * 기간 경계는 기기 시간대 0시(프리셋·날짜 입력)라 날짜 단위로 자른다.
 * @param {DailyRow[]} rows
 * @param {{ from?: string|null, to?: string|null, packageId?: string|null, contentId?: string|null, method?: string|null }} f
 * @param {'day'|'week'|'month'} unit
 * @param {Map<string, string>} contentPackage
 */
export function aggregateDaily(rows, f, unit, contentPackage) {
  const fromDay = f.from ? bucketKey(f.from, 'day') : null;
  const toDay = f.to ? bucketKey(f.to, 'day') : null;
  const okContent = (cid) => (!f.contentId || cid === f.contentId) && (!f.packageId || contentPackage.get(cid) === f.packageId);
  const blank = () => ({ sessions: 0, words: new Set(), seconds: 0, qOk: 0, qN: 0, mSum: 0, mN: 0, pSum: 0, pN: 0 });
  const add = (a, r) => {
    a.sessions += r.sessions; r.word_sessions.forEach((x) => a.words.add(x)); a.seconds += r.seconds;
    a.qOk += r.q_ok; a.qN += r.q_n; a.mSum += r.m_sum; a.mN += r.m_n; a.pSum += r.p_sum; a.pN += r.p_n;
  };
  const buckets = new Map();
  const total = blank();
  for (const r of rows) {
    if ((fromDay && r.day < fromDay) || (toDay && r.day >= toDay)) continue;
    if (f.method && r.method !== f.method) continue;
    if (r.method === 'word' ? (f.packageId || f.contentId) : !okContent(r.content_id || null)) continue;
    const [y, m, d] = r.day.split('-').map(Number);
    const k = bucketKey(new Date(y, m - 1, d).toISOString(), unit);
    if (!buckets.has(k)) buckets.set(k, blank());
    add(buckets.get(k), r);
    add(total, r);
  }
  const done = (a) => finish({ ...a, sessions: { size: a.sessions + a.words.size } });
  return { rows: [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, a]) => ({ key, ...done(a) })), total: done(total) };
}

/**
 * 완료율(STA-007): 학습 완료 문장 / 대상 콘텐츠 문장.
 * @param {string[]} sentenceIds 대상 콘텐츠 문장 ID(중복 허용)
 * @param {Map<string, number>} mastery sentence_id → 숙련도
 * @param {number} doneAt 학습 완료 숙련도
 */
export function completionRate(sentenceIds, mastery, doneAt) {
  const ids = new Set(sentenceIds);
  if (!ids.size) return { done: 0, total: 0, rate: null };
  let done = 0;
  for (const id of ids) if ((mastery.get(id) ?? -1) >= doneAt) done++;
  return { done, total: ids.size, rate: r1((done / ids.size) * 100) };
}

/**
 * 결과 조회 목록(STA-008): 학습 세션 1행. 문장별 이력은 세션으로 묶고, 단어 학습은 session_id로 묶는다.
 * @param {{ history: any[], wordResults: any[] }} data filterStatData 결과
 * @returns {{ at: string, contentId: string|null, content: string, method: string, target: string, seconds: number, score: number|null, count: number }[]} 최근 순
 */
export function resultRows(data) {
  const map = new Map();
  for (const r of data.history) {
    const k = sessionKey(r);
    const row = map.get(k) || { at: r.started_at, contentId: r.content_id, content: r.content_name_snapshot || '', method: r.method, targets: [], seconds: 0, scores: [], count: 0 };
    row.targets.push(r.target_snapshot || '');
    row.seconds += Number(r.active_seconds) || 0;
    if (r.score != null) row.scores.push(Number(r.score));
    row.count++;
    map.set(k, row);
  }
  for (const w of data.wordResults) {
    const k = 'w|' + w.session_id;
    const row = map.get(k) || { at: w.created_at, contentId: null, content: '', method: 'word', targets: [], seconds: 0, scores: [], count: 0, ok: 0, n: 0 };
    if (w.created_at < row.at) row.at = w.created_at;
    row.seconds += (Number(w.response_ms) || 0) / 1000;
    if ((w.round ?? 0) === 0) { row.n++; if (w.is_correct) row.ok++; row.count++; }
    map.set(k, row);
  }
  return [...map.values()].map((x) => ({
    at: x.at, contentId: x.contentId, content: x.content, method: x.method,
    target: x.method === 'word' ? String(x.count) : x.targets.join(' '),
    seconds: Math.round(x.seconds),
    score: x.method === 'word' ? (x.n ? Math.round((x.ok / x.n) * 100) : null) : x.scores.length ? r1(x.scores.reduce((a, b) => a + b, 0) / x.scores.length) : null,
    count: x.count,
  })).sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * CSV 문자열(UTF-8 BOM + CRLF, Excel 호환, STA-008). 쉼표·따옴표·줄바꿈이 든 칸은 따옴표로 감싼다.
 * 수식으로 해석될 수 있는 칸(=, +, -, @로 시작하는 문자열)은 앞에 '를 붙인다(CSV 주입 방지).
 * @param {(string|number|null)[][]} rows 첫 행 = 머리글
 */
export function toCsv(rows) {
  const cell = (v) => {
    if (v == null) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

/** 'YYYY-MM-DD'(현지 날짜). */
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * 연속 학습일(동기 부여 지표). 일별 요약(stat_daily)에서 학습한 날(세션·단어 학습·학습 시간 중 하나라도 있는 날)을 모아
 * 오늘부터 하루씩 거슬러 센다. 오늘 아직 학습하지 않았으면 어제부터 센다(오늘 하면 이어진다).
 * @param {{ day: string, sessions?: number, word_sessions?: any[], seconds?: number }[]} rows
 * @param {Date} [now]
 * @returns {{ days: number, studiedToday: boolean, best: number, todaySeconds: number }}
 */
export function studyStreak(rows, now = new Date()) {
  const studied = new Set();
  let todaySeconds = 0;
  const today = localDay(now);
  for (const r of rows) {
    if ((r.sessions || 0) > 0 || (r.word_sessions?.length || 0) > 0 || (r.seconds || 0) > 0) studied.add(r.day);
    if (r.day === today) todaySeconds += r.seconds || 0;
  }
  const studiedToday = studied.has(today);
  const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (!studiedToday) cur.setDate(cur.getDate() - 1);
  let days = 0;
  while (studied.has(localDay(cur))) { days++; cur.setDate(cur.getDate() - 1); }
  // 최장 기록: 정렬한 날짜에서 하루 간격으로 이어지는 가장 긴 구간
  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of [...studied].sort()) {
    const [y, m, dd] = d.split('-').map(Number);
    const t = new Date(y, m - 1, dd).getTime();
    run = prev != null && Math.round((t - prev) / 86400000) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = t;
  }
  return { days, studiedToday, best, todaySeconds };
}
