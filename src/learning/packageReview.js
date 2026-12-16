/**
 * 패키지 복습 일정과 작은 묶음별 암송률(SRS-STA-006/011, 순수 함수).
 *
 * 복습 일정 처리 로직:
 * 1. 패키지 평가 이력(package_id·eval_kind)을 끝난 시각 순으로 다시 계산해, 평가마다 그 시점의 암송률
 *    (쓰기·말하기 각각 = 문장마다 가장 최근 점수의 평균, 평가 안 한 문장 0)을 구한다.
 *    패키지 암송률 = 말하기 암송률. 말하기 평가가 하나도 없으면 쓰기 암송률 × 80%(reciteRate, v0.29.0 사용자 결정).
 * 2. 암송률이 기준(기본 80%) 이상이 된 시각부터 계속 기준 이상이면 "암송 완료"이고, 그 시각이 완료일이다.
 *    중간에 기준 아래로 내려가면 완료가 풀리고, 다시 넘으면 그때가 새 완료일이다.
 * 3. 마지막 학습일 = 패키지 콘텐츠 이력과 패키지 평가 이력 중 가장 늦게 끝난 날(뷰어에서 읽은 시간 이력 method 'read'는 뺀다).
 * 4. 간격 = 마지막 학습일이 완료일부터 처음 기간(기본 30일) 안이면 처음 간격(기본 7일), 그 뒤면 이후 간격(기본 30일).
 * 5. 다음 복습일 = 마지막 학습일 0시 + 간격. 오늘이 그날 이후면 "복습 필요".
 * 이력만으로 계산하므로 이력 삭제·패키지 가져오기 뒤에도 따로 고칠 값이 없다.
 */
import { startOfDay } from './mastery.js';
import { planAuto } from './autoBuild.js';

/** 복습 설정 기본값·범위(설정 learning.review*). */
export const REVIEW_DEFAULTS = Object.freeze({ rate: 80, earlyDays: 7, earlyPeriod: 30, lateDays: 30 });
export const REVIEW_RANGES = Object.freeze({ rate: [50, 100], earlyDays: [1, 60], earlyPeriod: [0, 365], lateDays: [1, 365] });

const DAY = 86400000;
const clampNum = (v, [lo, hi], d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/**
 * 설정값을 범위 안으로 정리한다.
 * @param {Partial<typeof REVIEW_DEFAULTS>} [o]
 * @returns {typeof REVIEW_DEFAULTS}
 */
export function reviewOptions(o = {}) {
  const out = {};
  for (const k of Object.keys(REVIEW_DEFAULTS)) out[k] = clampNum(o[k], REVIEW_RANGES[k], REVIEW_DEFAULTS[k]);
  return /** @type {any} */ (out);
}

/** 말하기 평가가 없을 때 쓰기 암송률에 곱하는 비율(쓰기만으로는 완전한 암송으로 보지 않는다). */
export const WRITE_ONLY_FACTOR = 0.8;

/**
 * 패키지(또는 묶음) 암송률 하나 = 말하기 암송률. 말하기 평가가 없고 쓰기만 있으면 쓰기 암송률 × 80%(정수 반올림).
 * @param {number} write 0~100
 * @param {number} speak 0~100
 * @param {boolean} [hasSpeak] 말하기 평가가 하나라도 있는지(생략하면 speak > 0)
 */
export function reciteRate(write, speak, hasSpeak = (speak || 0) > 0) {
  const v = hasSpeak ? (speak || 0) : (write || 0) * WRITE_ONLY_FACTOR;
  return Math.min(100, Math.round(v));
}

/** 두 날짜 사이의 날 수(기기 시간대 0시 기준). */
export const daysBetween = (a, b) => Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY);

/** 날짜에 날 수를 더한 그날 0시(일광 절약 시간에도 날짜 기준). */
const addDays = (at, n) => { const d = startOfDay(at); d.setDate(d.getDate() + n); return d; };

/**
 * 패키지 복습 상태.
 * @param {any[]} records 학습 이력(전체 또는 이 패키지 것)
 * @param {string} packageId
 * @param {Set<string>} contentIds 패키지 콘텐츠 ID
 * @param {string[] | number} sentenceIds 패키지 문장 ID(수만 주면 문장 수로 나누고 문장 존재는 확인하지 않는다, packageRates와 같음)
 * @param {Partial<typeof REVIEW_DEFAULTS>} [opt]
 * @param {Date} [now]
 * @returns {{ rate: number, done: boolean, doneSince: string | null, lastStudy: string | null, daysSince: number | null,
 *   interval: number | null, nextAt: Date | null, due: boolean, overdue: number }}
 */
export function packageReview(records, packageId, contentIds, sentenceIds, opt = {}, now = new Date()) {
  const o = reviewOptions(opt);
  const ids = typeof sentenceIds === 'number' ? null : new Set(sentenceIds);
  const total = ids ? ids.size : sentenceIds;
  let lastStudy = null;
  const evals = [];
  for (const r of records) {
    const mine = r.package_id === packageId || (r.content_id && contentIds.has(r.content_id));
    if (!mine) continue;
    if (r.method === 'read') continue;
    if (r.ended_at && (!lastStudy || r.ended_at > lastStudy)) lastStudy = r.ended_at;
    if (r.package_id === packageId && (r.eval_kind === 'write' || r.eval_kind === 'speak')) evals.push(r);
  }
  evals.sort((a, b) => String(a.ended_at).localeCompare(String(b.ended_at)));
  const latest = { write: new Map(), speak: new Map() };
  const sum = { write: 0, speak: 0 };
  let rate = 0;
  let doneSince = null;
  for (const r of evals) {
    const k = r.eval_kind;
    for (const id of r.target_ids || []) {
      if (ids && !ids.has(id)) continue;
      const s = r.score ?? 0;
      sum[k] += s - (latest[k].get(id) ?? 0);
      latest[k].set(id, s);
    }
    rate = total ? reciteRate(sum.write / total, sum.speak / total, latest.speak.size > 0) : 0;
    if (rate >= o.rate) doneSince ||= r.ended_at;
    else doneSince = null;
  }
  const done = !!doneSince;
  const daysSince = lastStudy ? Math.max(0, daysBetween(lastStudy, now)) : null;
  if (!done || !lastStudy) return { rate, done, doneSince, lastStudy, daysSince, interval: null, nextAt: null, due: false, overdue: 0 };
  const interval = daysBetween(doneSince, lastStudy) < o.earlyPeriod ? o.earlyDays : o.lateDays;
  const nextAt = addDays(lastStudy, interval);
  const overdue = daysBetween(nextAt, now);
  return { rate, done, doneSince, lastStudy, daysSince, interval, nextAt, due: overdue >= 0, overdue: Math.max(0, overdue) };
}

/**
 * 작은 묶음 범위 목록(묶음 복습·평가 범위 'grp:<첫 문장 ID>'). 묶음은 자동 생성·평가와 같은 규칙(planAuto 기본 한도).
 * @param {any[]} items loadDocument().items
 * @param {(c: any) => string} label 장·절 이름
 * @returns {{ id: string, label: string, chapter: string, index: number, level: number, sentenceIds: string[] }[]}
 */
export function smallGroupScopes(items, label) {
  const out = [];
  for (const b of planAuto(items)) {
    const ch = b.chapter ? label(b.chapter) : '';
    const part = b.parts > 1 ? ` (${b.part}/${b.parts})` : '';
    b.groups.forEach((g, i) => {
      if (!g.sentenceIds.length) return;
      out.push({ id: `grp:${g.sentenceIds[0]}`, chapter: `${ch}${part}`, index: i + 1, label: `${ch}${part}${ch || part ? ' · ' : ''}#${i + 1}`, level: 0, sentenceIds: g.sentenceIds });
    });
  }
  return out;
}

/**
 * 묶음별 암송률: 쓰기·말하기 각각 묶음 문장의 가장 최근 평가 점수 평균(평가 안 한 문장 0), rate = reciteRate(말하기, 없으면 쓰기 × 80%).
 * @param {any[]} records 학습 이력
 * @param {string} packageId
 * @param {{ id: string, sentenceIds: string[] }[]} groups
 * @returns {Map<string, { write: number, speak: number, rate: number, evaluated: boolean, lastAt: string }>}
 */
export function groupRates(records, packageId, groups) {
  const latest = { write: new Map(), speak: new Map() };
  for (const r of records) {
    if (r.package_id !== packageId || (r.eval_kind !== 'write' && r.eval_kind !== 'speak')) continue;
    for (const id of r.target_ids || []) {
      const cur = latest[r.eval_kind].get(id);
      if (!cur || r.ended_at > cur.at) latest[r.eval_kind].set(id, { at: r.ended_at, score: r.score ?? 0 });
    }
  }
  const out = new Map();
  for (const g of groups) {
    const n = g.sentenceIds.length || 1;
    let lastAt = '';
    let spoke = false;
    const avg = (k) => {
      let s = 0;
      for (const id of g.sentenceIds) { const x = latest[k].get(id); if (x) { s += x.score; if (x.at > lastAt) lastAt = x.at; if (k === 'speak') spoke = true; } }
      return Math.min(100, Math.round(s / n));
    };
    const write = avg('write'), speak = avg('speak');
    out.set(g.id, { write, speak, rate: reciteRate(write, speak, spoke), evaluated: !!lastAt, lastAt });
  }
  return out;
}
