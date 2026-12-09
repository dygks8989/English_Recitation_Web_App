/**
 * 취약 부분 재학습 대상(SRS-SPK-013). 순수 함수 + 저장소 읽기.
 *
 * 처리 로직: 콘텐츠의 말하기 시도(연습 제외)를 학습 단위(같은 문장 묶음)별로 모아 가장 최근 시도만 본다.
 * 그 시도가 ① 통과 기준 미만이거나 ② 누락·추가·순서 오류 단어가 있거나 ③ 발음 점수 60점 미만 단어가 있으면 대상이다.
 * 오류 단어는 원문 단어(누락·순서)·인식된 단어(추가)·발음 평가 단어(저점)를 소문자 기준으로 합치고 이유를 모은다.
 */
import { getAll, STORES } from '../data/index.js';

/** 발음 점수 기준(이 점수 미만 단어는 취약). */
export const PRON_WEAK_SCORE = 60;

const clean = (w) => String(w || '').toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/gi, '');

/**
 * 시도 1건의 오류 단어(이유별).
 * @param {any} a 말하기 시도(diff_json, pron_scores_json)
 * @returns {{ text: string, reasons: ('miss'|'extra'|'order'|'pron')[], score: number | null }[]}
 */
export function attemptErrorWords(a) {
  const words = new Map();
  const add = (raw, reason, score = null) => {
    const key = clean(raw);
    if (!key) return;
    const w = words.get(key) || { text: key, reasons: [], score: null };
    if (!w.reasons.includes(reason)) w.reasons.push(reason);
    if (score != null) w.score = w.score == null ? score : Math.min(w.score, score);
    words.set(key, w);
  };
  const d = a.diff_json;
  for (const [type, r, hIdx] of d?.ops || []) {
    if (type === 'miss' || type === 'order') add(d.ref?.[r]?.[0], type);
    else if (type === 'extra') add(d.hyp?.[hIdx], 'extra');
  }
  for (const w of a.pron_scores_json?.words || []) {
    if (w.accuracy != null && w.accuracy < PRON_WEAK_SCORE) add(w.word, 'pron', w.accuracy);
  }
  return [...words.values()];
}

/**
 * 재학습 대상 문장 묶음을 고른다.
 * @param {any[]} attempts 말하기 시도
 * @param {{ passRate?: number }} [opt] 시도에 passed가 없을 때 쓰는 통과 기준(기본 80)
 * @returns {{ sentenceIds: string[], rate: number, passed: boolean, words: ReturnType<typeof attemptErrorWords>, at: string }[]}
 */
export function weakSpots(attempts, opt = {}) {
  const passRate = opt.passRate ?? 80;
  const latest = new Map();
  for (const a of attempts) {
    if (a.practice || !Array.isArray(a.sentence_ids) || !a.sentence_ids.length) continue;
    const key = a.sentence_ids.join('|');
    const cur = latest.get(key);
    if (!cur || a.created_at > cur.created_at) latest.set(key, a);
  }
  const out = [];
  for (const a of latest.values()) {
    const passed = typeof a.passed === 'boolean' ? a.passed : (a.match_rate ?? 0) >= passRate;
    const words = attemptErrorWords(a);
    if (passed && !words.length) continue;
    out.push({ sentenceIds: a.sentence_ids, rate: a.match_rate ?? 0, passed, words, at: a.created_at });
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}

/**
 * 콘텐츠의 재학습 대상(말하기 시도 기준).
 * @param {string} contentId
 */
export async function loadWeakSpots(contentId) {
  const attempts = (await getAll(STORES.speechAttempts)).filter((a) => a.content_id === contentId);
  return weakSpots(attempts);
}
