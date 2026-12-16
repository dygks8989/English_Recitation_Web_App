/**
 * 추출 중간 구조(SRS-EXT-006). 형식별 추출기는 모두 이 블록 목록을 만든다.
 *
 * @typedef {'heading'|'paragraph'|'list'|'table'} BlockType
 * @typedef {'body'|'header'|'footer'|'footnote'} BlockOrigin
 * @typedef {{
 *   type: BlockType,
 *   text: string,               표는 셀을 ' | '로 이은 요약
 *   level?: number,             제목 레벨 1~6
 *   rows?: string[][],          표: 행·열 순서의 셀 텍스트
 *   origin?: BlockOrigin,       기본 body
 *   page?: number,              PDF 페이지(1부터)
 *   candidate?: 'pagenum'|'running'  PDF 제거 후보(쪽 번호·반복 머리글/바닥글)
 *   emph?: boolean              원본 서식이 제목처럼 보임(문단 전체 굵게 또는 가운데 정렬, 제목 인식 단서 SRS-TXT-007)
 * }} Block
 */

/** 공백을 한 칸으로 줄이고 앞뒤를 자른다. */
export const clean = (s) => s.replace(/[\s ]+/g, ' ').trim();

/**
 * 표 블록을 만든다. 빈 행·빈 표는 버린다.
 * @param {string[][]} rows
 * @returns {import('./blocks.js').Block|null}
 */
export function tableBlock(rows) {
  const r = rows.map((row) => row.map(clean)).filter((row) => row.some(Boolean));
  if (!r.length) return null;
  return { type: 'table', rows: r, text: r.map((row) => row.filter(Boolean).join(' | ')).join(' / ') };
}
