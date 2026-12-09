/**
 * 문서 내 검색(SRS-VWR-008). 문장 단위로 찾고(문장을 넘는 구문은 찾지 않음) 발생 위치를 모두 돌려준다.
 */

/** 검색어 최대 길이. */
export const QUERY_MAX = 200;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 검색 정규식. 공백은 연속 공백 하나 이상과 맞춘다.
 * 완전 단어 일치는 앞뒤가 영숫자·아포스트로피가 아닐 때만 맞춘다(\b는 검색어가 문장부호로 끝날 때 어긋나므로 쓰지 않는다).
 * @param {string} query
 * @param {{ caseSensitive?: boolean, wholeWord?: boolean }} [opt]
 * @returns {RegExp|null} 검색어가 비면 null
 */
export function searchRegex(query, opt = {}) {
  const q = query.trim().slice(0, QUERY_MAX);
  if (!q) return null;
  let src = q.split(/\s+/).map(esc).join('\\s+');
  if (opt.wholeWord) src = `(?<![\\p{L}\\p{N}'])${src}(?![\\p{L}\\p{N}'])`;
  return new RegExp(src, 'gu' + (opt.caseSensitive ? '' : 'i'));
}

/**
 * @param {{ text: string }[]} sentences 문서 순서
 * @param {string} query
 * @param {{ caseSensitive?: boolean, wholeWord?: boolean }} [opt]
 * @returns {{ i: number, start: number, end: number }[]} i = 문장 위치, [start, end) = 문장 안 범위
 */
export function searchSentences(sentences, query, opt = {}) {
  const re = searchRegex(query, opt);
  if (!re) return [];
  const out = [];
  sentences.forEach((s, i) => {
    re.lastIndex = 0;
    for (let m; (m = re.exec(s.text));) {
      if (!m[0].length) { re.lastIndex++; continue; }
      out.push({ i, start: m.index, end: m.index + m[0].length });
    }
  });
  return out;
}
