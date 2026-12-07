/**
 * 문장 자동 분리(SRS-TXT-004).
 *
 * 처리 로직:
 * 1. 문단 문자열을 앞에서부터 훑으며 종결부호(. ! ?)의 연속을 찾는다.
 * 2. 종결부호 뒤의 닫는 따옴표·괄호까지 문장에 포함한다.
 * 3. 그 뒤에 공백이 있고, 다음 글자가 대문자·숫자·여는 따옴표/괄호이면 경계 후보로 본다.
 *    (소문자로 이어지면 인용문 내부 부호나 약어로 보고 분리하지 않는다: "Stop!" he said.)
 * 4. 마침표 하나로 끝난 경우 직전 토큰을 검사해 약어(Mr., e.g., U.S.)·이니셜(J. K.)이면 분리하지 않는다.
 *    소수점(3.14)은 뒤에 공백이 없으므로 3단계에서 자연히 제외된다.
 * 5. 생략부호(... 또는 …) 뒤는 다음 글자가 대문자일 때만 분리한다.
 */

/**
 * 약어 사전(소문자, 마지막 마침표 제외). SRS 기준 100개 이상.
 * 문장 끝에 와도 분리하지 않으므로, 문장 끝에 자주 오는 약어(etc. 등)는 넣지 않았다.
 */
export const ABBREVIATIONS = new Set([
  // 호칭·직함
  'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'ft', 'rev', 'fr', 'hon', 'pres', 'gov', 'sen', 'rep',
  'gen', 'col', 'lt', 'maj', 'capt', 'cpt', 'sgt', 'cmdr', 'adm', 'brig', 'cpl', 'pvt', 'supt', 'insp', 'messrs', 'mme', 'mlle',
  // 라틴어·일반
  'e.g', 'i.e', 'cf', 'viz', 'vs', 'v', 'al', 'approx', 'ca', 'c', 'esp', 'incl', 'excl', 'ibid', 'op', 'n.b', 'p.s', 'a.k.a',
  // 단위·수
  'no', 'nos', 'vol', 'vols', 'p', 'pp', 'ch', 'chap', 'sec', 'fig', 'figs', 'eq', 'eqs', 'ed', 'eds', 'trans', 'pt', 'para',
  'art', 'min', 'max', 'hr', 'hrs', 'oz', 'lb', 'lbs', 'in', 'yd', 'mi', 'km', 'cm', 'mm', 'kg', 'mg', 'sq', 'cu', 'est', 'dept',
  // 월·요일
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
  // 기관·지명
  'u.s', 'u.k', 'u.n', 'e.u', 'u.s.a', 'd.c', 'co', 'corp', 'inc', 'ltd', 'bros', 'assn', 'univ', 'inst', 'ave', 'blvd', 'rd', 'hwy',
  // 학위
  'ph.d', 'm.d', 'b.a', 'm.a', 'b.sc', 'm.sc', 'd.d.s', 'r.n',
  // 시각
  'a.m', 'p.m',
]);

const CLOSERS = '"\'”’)]';
const OPENERS = '"\'“‘([';

/**
 * 마침표 앞 토큰이 약어·이니셜인지 판정한다.
 * @param {string} token 마침표 직전 토큰(마지막 마침표 제외, 앞쪽 여는 부호 제거)
 * @returns {boolean}
 */
function isAbbreviation(token) {
  if (!token) return false;
  const t = token.replace(new RegExp(`^[${OPENERS.replace(/[\]\\]/g, '\\$&')}]+`), '');
  if (/^[A-Z]$/.test(t)) return true; // 이니셜: J. K. Rowling
  return ABBREVIATIONS.has(t.toLowerCase());
}

/**
 * 문단 하나를 문장 배열로 나눈다.
 * @param {string} paragraph 한 문단(줄바꿈 정리된 한 줄 문자열)
 * @returns {string[]} 앞뒤 공백을 제거한 문장 목록
 */
export function splitSentences(paragraph) {
  const s = paragraph;
  const out = [];
  let start = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') { i++; continue; }
    // 1) 종결부호 연속 구간
    let j = i;
    while (j < s.length && '.!?…'.includes(s[j])) j++;
    const punct = s.slice(i, j);
    // 2) 닫는 부호 포함
    let k = j;
    while (k < s.length && CLOSERS.includes(s[k])) k++;
    // 3) 뒤 공백과 다음 글자
    if (k < s.length && !/\s/.test(s[k])) { i = j; continue; }
    let n = k;
    while (n < s.length && /\s/.test(s[n])) n++;
    if (n >= s.length) break; // 문단 끝: 나머지는 마지막 문장
    const next = s[n];
    const nextStarts = /[A-Z0-9]/.test(next) || OPENERS.includes(next);
    if (!nextStarts) { i = k; continue; }
    // 4) 약어·이니셜 검사(마침표 하나일 때만)
    if (punct === '.') {
      const before = s.slice(start, i);
      const token = before.slice(before.search(/\S+$/));
      if (isAbbreviation(token)) { i = k; continue; }
    }
    // 5) 생략부호는 next가 대문자일 때만(nextStarts에서 이미 확인)
    out.push(s.slice(start, k).trim());
    start = n;
    i = n;
  }
  const rest = s.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}
