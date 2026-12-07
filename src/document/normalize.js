/**
 * 텍스트 전처리(SRS-TXT-001 공백 정리, SRS-TXT-002 줄바꿈 정리).
 * 순수 함수만 둔다(DOM·저장소 의존 없음).
 */

/** @typedef {{ collapseSpaces?: boolean, trimLines?: boolean, normalizeSpaces?: boolean, removeZeroWidth?: boolean }} WhitespaceRules */

/** 기본 공백 규칙. 설정에서 규칙별로 끌 수 있다(SRS-TXT-001). */
export const DEFAULT_WHITESPACE_RULES = Object.freeze({
  collapseSpaces: true,
  trimLines: true,
  normalizeSpaces: true,
  removeZeroWidth: true,
});

// NBSP, 전각 공백, 각종 고정폭 공백 → 일반 공백
const NONSTANDARD_SPACES = /[   -   　]/g;
// 제로폭 문자(ZWSP, ZWNJ, ZWJ, WORD JOINER, BOM)
const ZERO_WIDTH = /[​-‍⁠﻿]/g;

/**
 * 공백을 정리한다.
 * @param {string} text 원문
 * @param {WhitespaceRules} [rules] 적용 규칙
 * @returns {string}
 */
export function normalizeWhitespace(text, rules = DEFAULT_WHITESPACE_RULES) {
  let s = text.replace(/\r\n?/g, '\n');
  if (rules.removeZeroWidth) s = s.replace(ZERO_WIDTH, '');
  if (rules.normalizeSpaces) s = s.replace(NONSTANDARD_SPACES, ' ');
  if (rules.collapseSpaces) s = s.replace(/[ \t]+/g, ' ');
  if (rules.trimLines) s = s.split('\n').map((l) => l.trim()).join('\n');
  return s;
}

const TERMINAL = /[.!?]["'”’)\]]*$/;

/**
 * 하나의 문단 블록(빈 줄 없는 연속 줄) 안의 하드 줄바꿈을 정리한다(SRS-TXT-002).
 * - 줄 끝 하이픈 + 다음 줄 소문자 시작: 하이픈을 지우고 붙인다(분리 단어 복원).
 * - 그 외 줄바꿈: 공백으로 잇는다. 문단 경계는 빈 줄로만 판단하므로 블록 안의 줄은 모두 한 문단이다.
 * @param {string[]} lines 블록의 줄 목록(앞뒤 공백 정리됨)
 * @returns {string}
 */
export function joinBlockLines(lines) {
  let out = '';
  for (const line of lines) {
    if (!line) continue;
    if (!out) { out = line; continue; }
    if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(line) && !TERMINAL.test(out)) {
      out = out.slice(0, -1) + line;
    } else {
      out += ' ' + line;
    }
  }
  return out;
}

/**
 * 원문을 문단 문자열 목록으로 나눈다(SRS-TXT-003). 빈 줄 1개 이상을 문단 경계로 본다.
 * @param {string} text 공백 정리된 원문
 * @returns {string[]}
 */
export function splitParagraphs(text) {
  return text
    .split(/\n\s*\n+/)
    .map((block) => joinBlockLines(block.split('\n')))
    .filter((p) => p.length > 0);
}
