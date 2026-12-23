/**
 * 패키지별 평가·학습 시간·암송률·자주 틀리는 문장(순수 함수 + 저장소 읽기).
 *
 * - 평가(전체 쓰기·말하기 암송)는 콘텐츠 없이 패키지 단위로 하고, 이력 레코드에 package_id·eval_id·eval_kind를 둔다
 *   (content_id null, method = write_recite | range_recite). 한 번의 평가 = 같은 eval_id 레코드 묶음.
 * - 패키지 암송률(쓰기·말하기 각각) = 패키지 문장마다 그 방식의 가장 최근 평가 점수의 평균(평가하지 않은 문장 = 0).
 *   지금 문서에 없는 문장(삭제·병합)은 세지 않는다.
 * - 학습 시간 = 패키지 콘텐츠의 이력 + 패키지 평가·복습 이력의 active_seconds 합.
 * - 자주 틀리는 문장 = 패키지 문장에 대한 쓰기·말하기 시도(연습 제외) 중 통과하지 못한 횟수가 1 이상인 문장.
 */
import { getAll, STORES, transaction, promisify } from '../data/index.js';
import { planAuto } from './autoBuild.js';

/** 평가 방식 → 이력 method. */
export const EVAL_METHOD = Object.freeze({ write: 'write_recite', speak: 'range_recite' });

/**
 * 패키지 평가 기록(최근 순).
 * @param {any[]} records 학습 이력
 * @param {string} packageId
 * @returns {{ id: string, kind: 'write'|'speak', at: string, scope: string, sentenceIds: string[], score: number, seconds: number, records: any[],
 *   units: number, unitsDone: number, unfinished: boolean, scopeId: string, unit: string }[]}
 */
export function evalSessions(records, packageId) {
  const by = new Map();
  for (const r of records) {
    if (r.package_id !== packageId || !r.eval_id) continue;
    if (!by.has(r.eval_id)) by.set(r.eval_id, []);
    by.get(r.eval_id).push(r);
  }
  return [...by.entries()].map(([id, rs]) => {
    const scores = rs.map((r) => r.score ?? 0);
    // 중간 저장(단위별 저장) 평가: result_json.eval_units = 전체 단위 수. 저장된 단위(레코드)가 그보다 적으면 미완료(이어 하기 가능).
    const meta = rs[0].result_json || {};
    const total = Number(meta.eval_units) || 0;
    return {
      units: total || rs.length, unitsDone: rs.length, unfinished: total > rs.length,
      scopeId: meta.eval_scope_id || 'all', unit: meta.eval_unit || 'sentence',
      id, kind: rs[0].eval_kind, at: rs.reduce((m, r) => (r.ended_at > m ? r.ended_at : m), rs[0].ended_at), scope: rs[0].result_json?.scope || '',
      sentenceIds: rs.flatMap((r) => r.target_ids), score: Math.round(scores.reduce((a, b) => a + b, 0) / (scores.length || 1)),
      seconds: rs.reduce((a, r) => a + (r.active_seconds || 0), 0), records: rs,
    };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * 패키지 암송률(쓰기·말하기).
 * @param {any[]} records 학습 이력
 * @param {string} packageId
 * @param {string[] | number} sentenceIds 패키지 문서의 현재 문장 ID. 수만 주면(목록 화면 요약) 문장 수로 나누고 문장 존재는 확인하지 않는다.
 * @returns {{ write: { rate: number, covered: number, total: number }, speak: { rate: number, covered: number, total: number } }}
 */
export function packageRates(records, packageId, sentenceIds) {
  const out = {};
  for (const kind of /** @type {const} */ (['write', 'speak'])) {
    const latest = new Map();
    for (const r of records) {
      if (r.package_id !== packageId || r.eval_kind !== kind) continue;
      for (const id of r.target_ids || []) {
        const cur = latest.get(id);
        if (!cur || r.ended_at > cur.at) latest.set(id, { at: r.ended_at, score: r.score ?? 0 });
      }
    }
    let sum = 0;
    let covered = 0;
    let total;
    if (typeof sentenceIds === 'number') {
      total = sentenceIds;
      for (const x of latest.values()) { covered++; sum += x.score; }
      covered = Math.min(covered, total);
    } else {
      total = sentenceIds.length;
      for (const id of sentenceIds) { const x = latest.get(id); if (x) { covered++; sum += x.score; } }
    }
    out[kind] = { rate: total ? Math.min(100, Math.round(sum / total)) : 0, covered, total };
  }
  return /** @type {any} */ (out);
}

/**
 * 패키지 학습 시간(초).
 * @param {any[]} records
 * @param {string} packageId
 * @param {Set<string>} contentIds 패키지의 콘텐츠 ID
 */
export function packageSeconds(records, packageId, contentIds) {
  let s = 0;
  for (const r of records) if (r.package_id === packageId || (r.content_id && contentIds.has(r.content_id))) s += r.active_seconds || 0;
  return s;
}

/**
 * 자주 틀리는 문장(틀린 횟수 많은 순 → 최근 일치율 낮은 순).
 * @param {any[]} attempts 쓰기·말하기 시도(kind 'write'|'speak' 표시)
 * @param {Set<string>} sentenceIds 패키지 문장
 * @param {number} [passRate] 시도에 passed가 없을 때의 기준
 * @returns {{ id: string, wrong: number, tries: number, lastRate: number, lastAt: string, kinds: string[] }[]}
 */
export function wrongSentences(attempts, sentenceIds, passRate = 80) {
  const by = new Map();
  for (const a of attempts) {
    if (a.practice || !Array.isArray(a.sentence_ids)) continue;
    const passed = typeof a.passed === 'boolean' ? a.passed : (a.match_rate ?? 0) >= passRate;
    // 묶음 시도는 묶음의 모든 문장에 같은 결과로 센다.
    for (const id of a.sentence_ids) {
      if (!sentenceIds.has(id)) continue;
      const x = by.get(id) || { id, wrong: 0, tries: 0, lastRate: 0, lastAt: '', kinds: [] };
      x.tries++;
      if (!passed) { x.wrong++; if (!x.kinds.includes(a.kind)) x.kinds.push(a.kind); }
      if (a.created_at > x.lastAt) { x.lastAt = a.created_at; x.lastRate = a.match_rate ?? 0; }
      by.set(id, x);
    }
  }
  return [...by.values()].filter((x) => x.wrong > 0).sort((a, b) => b.wrong - a.wrong || a.lastRate - b.lastRate);
}

/**
 * 한 패키지의 원자료만 색인으로 읽는다(학습 화면·평가 화면용, 전체 이력을 읽지 않음).
 * 이력 = 패키지 콘텐츠 이력(content_id) + 패키지 평가·복습 이력(package_id), 시도 = 패키지 문장의 쓰기·말하기 시도(sentence_ids).
 * @param {string} packageId
 * @param {string[]} sentenceIds 패키지 문서의 문장 ID
 * @returns {Promise<{ history: any[], contents: any[], attempts: any[] }>}
 */
export async function loadPackageData(packageId, sentenceIds) {
  return transaction([STORES.contents, STORES.learningHistory, STORES.writingAttempts, STORES.speechAttempts], 'readonly', async (tx) => {
    const os = (n) => tx.objectStore(n);
    const contents = await promisify(os(STORES.contents).index('package_id').getAll(packageId));
    const lists = await Promise.all([
      ...contents.map((c) => promisify(os(STORES.learningHistory).index('content_id').getAll(c.id))),
      promisify(os(STORES.learningHistory).index('package_id').getAll(packageId)),
    ]);
    const history = [...new Map(lists.flat().map((r) => [r.id, r])).values()];
    const attempts = new Map();
    await Promise.all([[STORES.writingAttempts, 'write'], [STORES.speechAttempts, 'speak']].flatMap(([store, kind]) => sentenceIds.map(async (id) => {
      for (const a of await promisify(os(store).index('sentence_ids').getAll(id))) attempts.set(a.id, { ...a, kind });
    })));
    return { history, contents, attempts: [...attempts.values()] };
  });
}

/** 목록 화면용: 이력·콘텐츠만 읽는다. */
export async function loadHistoryAndContents() {
  const [history, contents] = await Promise.all([getAll(STORES.learningHistory), getAll(STORES.contents)]);
  return { history, contents, attempts: [] };
}

/**
 * 패키지 요약: 학습 시간·암송률.
 * @param {{ history: any[], contents: any[] }} data loadPackageData·loadHistoryAndContents 결과
 * @param {string} packageId
 * @param {string[] | number} sentenceIds 문장 ID(또는 문장 수, packageRates 참고)
 */
export function packageSummaryStats(data, packageId, sentenceIds) {
  const contentIds = new Set(data.contents.filter((c) => c.package_id === packageId).map((c) => c.id));
  return { seconds: packageSeconds(data.history, packageId, contentIds), rates: packageRates(data.history, packageId, sentenceIds) };
}

/**
 * 평가 범위 후보: 문서 전체 + 큰 묶음마다 + 장·절마다(hidden, 그 장·절 제목부터 같은 단계 이상의 다음 장·절 전까지의 문장).
 * @param {any[]} items loadDocument().items(문서 순 장·절/문단)
 * @param {(c: any) => string} label 장·절 이름
 * @returns {{ id: string, label: string, level: number, sentenceIds: string[] }[]} 첫 항목 id 'all' = 문서 전체
 */
export function evalScopes(items, label) {
  const all = items.filter((it) => it.kind === 'para').flatMap((p) => p.sentences.map((s) => s.id));
  // 고르는 목록 = 전체 + 큰 묶음. 장·절 범위는 이전에 시작한 평가를 이어 하려고 남기되 목록에는 숨긴다(hidden).
  const out = [{ id: 'all', label: '', level: 0, sentenceIds: all }, ...bigGroupScopes(items, label)];
  items.forEach((it, i) => {
    if (it.kind !== 'chapter') return;
    const ids = [];
    for (let j = i + 1; j < items.length; j++) {
      const x = items[j];
      if (x.kind === 'chapter' && (x.level || 1) <= (it.level || 1)) break;
      if (x.kind === 'para') ids.push(...x.sentences.map((s) => s.id));
    }
    if (ids.length) out.push({ id: it.id, label: label(it), level: it.level || 1, hidden: true, sentenceIds: ids });
  });
  return out;
}

/**
 * 큰 묶음 범위(v0.48.0 사용자 요구: 평가·퀴즈 범위를 큰 묶음별로 고른다). 큰 묶음 = 자동 생성(planAuto)과 같은 묶음
 * (1단계 장·절, 길면 1,000단어 이하로 나눈 부분). id = `big:<첫 문장 ID>`.
 * @param {any[]} items loadDocument().items
 * @param {(chapter: any) => string} label 장·절 이름
 * @returns {{ id: string, label: string, level: number, bigIndex: number, sentenceIds: string[] }[]}
 */
export function bigGroupScopes(items, label) {
  return planAuto(items).map((b) => ({ ids: b.groups.flatMap((g) => g.sentenceIds), b })).filter((x) => x.ids.length)
    .map(({ ids, b }, i) => ({
      id: `big:${ids[0]}`,
      label: `${b.chapter ? label(b.chapter) : ''}${b.parts > 1 ? ` (${b.part}/${b.parts})` : ''}`,
      level: 1, bigIndex: i + 1, sentenceIds: ids,
    }));
}

/** 패키지 평가 단위: 한 문장씩 · 작은 묶음씩 · 큰 묶음씩. */
export const EVAL_UNITS = Object.freeze(['sentence', 'small', 'big']);

/**
 * 평가 단위별 묶음(SRS-STA-009). 묶음은 자동 생성(SRS-CNT-020)과 같은 규칙(planAuto 기본 한도)으로 문서 전체에서 나눈 뒤
 * 고른 범위의 문장만 남긴다. 작은 묶음 = 문단(160단어 이하로 나누고 짧은 문단은 합침), 큰 묶음 = 1단계 장·절(1,000단어 이하로 나눔).
 * @param {any[]} items loadDocument().items
 * @param {string[]} scopeIds 범위 문장 ID(문서 순)
 * @param {'sentence'|'small'|'big'} unit
 * @returns {string[][] | undefined} 문장 단위면 undefined
 */
export function evalGroups(items, scopeIds, unit) {
  if (unit !== 'small' && unit !== 'big') return undefined;
  const inScope = new Set(scopeIds);
  const plan = planAuto(items);
  const groups = unit === 'big'
    ? plan.map((b) => b.groups.flatMap((g) => g.sentenceIds))
    : plan.flatMap((b) => b.groups.map((g) => g.sentenceIds));
  return groups.map((g) => g.filter((id) => inScope.has(id))).filter((g) => g.length);
}
