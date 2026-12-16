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

/**
 * 여러 문장에서 찾기(라이브러리 전체 본문 검색, SRS-PKG-017): 문장마다 일치 범위를 모으고, 결과 문장은 limit개까지만 담는다.
 * 문서별 일치 문장 수는 limit와 상관없이 모두 센다.
 * @param {Iterable<{ id: string, document_id: string, text: string, order_no?: number }>} rows 살아 있는 문장
 * @param {RegExp} re searchRegex 결과(g 플래그)
 * @param {number} [limit]
 * @returns {{ hits: { id: string, document_id: string, text: string, order: number, ranges: [number, number][] }[], perDoc: Map<string, number>, total: number }}
 */
export function matchSentences(rows, re, limit = 300) {
  const hits = [];
  const perDoc = new Map();
  let total = 0;
  for (const s of rows) {
    re.lastIndex = 0;
    const ranges = [];
    for (let m; (m = re.exec(s.text));) {
      if (!m[0].length) { re.lastIndex++; continue; }
      ranges.push([m.index, m.index + m[0].length]);
    }
    if (!ranges.length) continue;
    total++;
    perDoc.set(s.document_id, (perDoc.get(s.document_id) || 0) + 1);
    if (hits.length < limit) hits.push({ id: s.id, document_id: s.document_id, text: s.text, order: s.order_no ?? 0, ranges });
  }
  return { hits, perDoc, total };
}
