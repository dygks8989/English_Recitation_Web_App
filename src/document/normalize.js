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

/**
 * 문장부호 띄어쓰기 보정(구조 편집 입력, v0.31.0). 영어 문장부호 뒤에 빠진 한 칸을 넣고, 부호 앞의 불필요한 공백을 지운다.
 * 처리 로직(줄바꿈은 그대로, 줄 안에서만, 공백 없는 덩어리 중 주소·경로(://, www., @)는 건드리지 않음):
 * 1. 부호 앞 공백 제거: "word ," → "word,"(낱말 뒤 , ; : ! ? 와 끝맺는 . 앞의 공백).
 * 2. , ; 뒤에 글자가 바로 오면 한 칸("a,b" → "a, b"). 숫자 사이("1,000")는 그대로.
 * 3. : 뒤에 글자가 오면 한 칸. 숫자 사이(10:30)는 그대로.
 * 4. . ! ? (뒤에 닫는 따옴표·괄호 가능) 뒤에 대문자·여는 따옴표가 오면 한 칸("end.Next" → "end. Next").
 *    앞 낱말이 한 글자(약어 U.S.A.)·말줄임(...)·소수(3.14)·소문자로 이어지는 경우(file.txt, e.g.)는 그대로.
 *    ! ? 뒤는 소문자여도 한 칸("fine!really" → "fine! really").
 * @param {string} text
 * @returns {string}
 */
export function fixPunctSpacing(text) {
  const fixChunk = (s) => {
    if (/:\/\/|^www\.|@/i.test(s)) return s; // 주소·메일
    s = s.replace(/([,;])(["'”’)\]]*)(?=[A-Za-z"“‘(])/g, '$1$2 ');
    s = s.replace(/([A-Za-z)\]"'”’]):(?=[A-Za-z"“‘(])/g, '$1: ');
    s = s.replace(/(?<![.A-Za-z])([A-Za-z]{2,}|[0-9)\]])([.!?])(["'”’)\]]*)(?=[A-Z"“‘(])/g, '$1$2$3 ');
    s = s.replace(/([A-Za-z])([!?])(["'”’)\]]*)(?=[a-z])/g, '$1$2$3 ');
    return s;
  };
  return String(text).split('\n').map((line) => {
    let s = line.replace(/([A-Za-z0-9)\]"'”’])[ \t]+([,;:!?])(?=\s|$)/g, '$1$2');
    s = s.replace(/([A-Za-z)\]"'”’])[ \t]+\.(?=\s|$)/g, '$1.');
    // 공백으로 나눈 덩어리마다 고친다(주소 덩어리는 그대로). 고친 덩어리는 공백을 품을 수 있다.
    return s.split(/([ \t]+)/).map((part, i) => (i % 2 ? part : fixChunk(part))).join('');
  }).join('\n');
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

const HEAD_TERMINAL = /[.!?,;:]["'”’)\]]*$/;
const PATTERN_LINE = /^(?:part|chapter|chap\.|section|sec\.|book|prologue|epilogue|introduction|preface|appendix|제\s*\d+\s*[장절])\b/i;

/**
 * 줄이 문단 블록 안에 붙어 있는 제목 줄인지(SRS-TXT-007, v0.30.0): 빈 줄 없이 본문 바로 위·사이에 쓴 소제목을 떼어 낸다.
 * 짧고(70자·10단어 이하) 종결부호·하이픈으로 끝나지 않으며, 앞 줄은 문장이 끝났고(첫 줄이면 무관) 다음 줄은 대문자·숫자·따옴표로
 * 시작해야 한다. 하드 줄바꿈 문단의 마지막 줄과 헷갈리지 않게 블록의 다른 줄보다 뚜렷이 짧아야 한다(가장 긴 줄의 60% 이하,
 * 다른 줄이 모두 짧은 시·목록은 떼지 않음). Chapter·Part 같은 장 표시로 시작하면 길이 비교 없이 뗀다.
 * @param {string[]} lines 블록의 줄(빈 줄 없음)
 * @param {number} j
 */
function isHeadingLine(lines, j) {
  const line = lines[j];
  const next = lines[j + 1];
  if (!next || line.length > 70 || line.split(/\s+/).length > 10) return false;
  if (HEAD_TERMINAL.test(line) || /-$/.test(line) || !/[A-Za-z가-힣]/.test(line) || /^[a-z]/.test(line)) return false;
  if (!/^[A-Z0-9"“'‘(가-힣]/.test(next)) return false;
  if (j > 0 && !/[.!?]["'”’)\]]*$/.test(lines[j - 1])) return false;
  const longest = Math.max(...lines.filter((_, k) => k !== j).map((l) => l.length));
  // 장 표시 줄도 본문 줄만큼 길면 하드 줄바꿈 문단의 첫 줄이다("BOOK I. (FOLIO), CHAPTER I. ...--This whale, among the").
  if (PATTERN_LINE.test(line)) return line.length <= 30 || line.length <= longest * 0.8;
  return longest >= 50 && line.length <= longest * 0.6;
}

/**
 * 원문을 문단으로 나누고 문단마다 제목 인식 단서를 붙인다(SRS-TXT-003·007). splitParagraphs와 같되,
 * 블록 안에 붙은 제목 줄을 따로 떼고(split), 앞 빈 줄 수(gapBefore)를 센다.
 * @param {string} text 공백 정리된 원문
 * @returns {{ text: string, gapBefore: number, split: boolean }[]}
 */
export function splitParagraphBlocks(text) {
  const out = [];
  let gap = 0;
  let block = [];
  const flush = () => {
    if (!block.length) return;
    let start = 0;
    let first = true;
    for (let j = 0; j < block.length - 1; j++) {
      if (!isHeadingLine(block, j)) continue;
      if (j > start) { out.push({ text: joinBlockLines(block.slice(start, j)), gapBefore: first ? gap : 0, split: false }); first = false; }
      out.push({ text: block[j], gapBefore: first ? gap : 0, split: true });
      first = false;
      start = j + 1;
    }
    const rest = joinBlockLines(block.slice(start));
    if (rest) out.push({ text: rest, gapBefore: first ? gap : 0, split: false });
    block = [];
    gap = 0;
  };
  for (const line of text.split('\n')) {
    if (line.trim()) { block.push(line.trim()); continue; }
    if (block.length) flush();
    gap++;
  }
  flush();
  return out.filter((p) => p.text.length > 0);
}
