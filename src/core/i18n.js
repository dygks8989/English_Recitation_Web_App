/**
 * UI 문자열(SRS-SYS-007). 모든 화면 문자열은 src/i18n/ko.json에서 가져온다.
 */
import ko from '../i18n/ko.json' with { type: 'json' };

/**
 * 문자열 조회. {name} 자리표시자를 params로 치환한다. 키가 없으면 키를 그대로 반환(누락 발견용).
 * @param {string} key
 * @param {Record<string, string|number>} [params]
 * @returns {string}
 */
export function t(key, params) {
  const s = ko[key];
  if (s === undefined) return key;
  return params ? s.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m)) : s;
}

/** 키 존재 여부(시험용). */
export const hasKey = (key) => key in ko;
