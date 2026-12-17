/**
 * PDF 텍스트 배치 분석(SRS-EXT-002, SRS-EXT-005). PDF.js가 준 글자 조각(좌표 포함)을 줄·문단으로 묶는다.
 * PDF.js에 의존하지 않는 순수 함수라 Node 시험에서 그대로 검증한다.
 *
 * 처리 로직:
 * 1. 줄 묶기: 조각을 y(위→아래), x 순으로 정렬하고 y 차이가 글자 크기의 절반 미만이면 같은 줄로 본다.
 *    조각 사이 간격이 글자 크기의 0.15배를 넘으면 공백을 넣는다.
 * 2. 제거 후보: 각 페이지의 위·아래 끝 2줄이면서 페이지 위·아래 8% 영역에 있는 줄 중
 *    - 쪽 번호 모양("12", "- 12 -", "Page 3 of 9", 로마 숫자)은 'pagenum',
 *    - 숫자를 #로 바꾼 같은 글이 같은 높이(±4pt)에 3페이지 이상 반복되면 'running'(머리글·바닥글).
 * 3. 문단 묶기(후보 제외 본문 줄): 줄 간격이 보통 간격의 1.6배를 넘거나, 앞 줄이 종결부호로 끝나면서
 *    짧거나(최대 폭의 75% 미만) 다음 줄이 들여쓰기(글자 크기 1.5배 이상)되면 새 문단.
 *    페이지가 바뀌어도 앞 문단이 종결부호로 끝나지 않았으면 이어 붙인다(글자 크기가 바뀌거나 앞 줄이 소제목 줄이면 끊는다).
 *    글자 크기가 본문의 8% 넘게 바뀌거나, 문단 첫 줄이 짧고(본문 폭 60% 미만) 종결부호 없이 끝나면(소제목 줄) 새 문단.
 * 4. 제목: 한두 줄짜리 문단의 글자 크기가 본문 보통 크기의 1.3배 이상이면 제목(1.6배 이상 레벨 1, 그 외 2).
 *    1.08배 이상이면 emph(소제목 단서)로 표시해 텍스트 특징 제목 점수에 쓴다.
 * 5. 줄 잇기는 normalize.js의 joinBlockLines(하이픈 분리 단어 복원)를 쓴다.
 */
import { joinBlockLines } from '../normalize.js';

/** @typedef {{ str: string, x: number, y: number, w: number, size: number }} PdfItem  y는 페이지 위쪽 기준(아래로 증가) */
/** @typedef {{ text: string, x: number, y: number, right: number, size: number }} PdfLine */

const TERMINAL = /[.!?:;]["'”’)\]]*$/;
const PAGENUM = /^(?:[-–—]\s*)?(?:page\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s*(?:of|\/)\s*\d{1,4})?(?:\s*[-–—])?$/i;

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * 한 페이지의 조각을 줄로 묶는다.
 * @param {PdfItem[]} items
 * @returns {PdfLine[]}
 */
export function groupLines(items) {
  const sorted = items.filter((it) => it.str && it.str.trim() || it.str === ' ').sort((a, b) => a.y - b.y || a.x - b.x);
  /** @type {{ y: number, size: number, items: PdfItem[] }[]} */
  const rows = [];
  for (const it of sorted) {
    const row = rows.find((r) => Math.abs(r.y - it.y) < Math.max(r.size, it.size, 1) * 0.5);
    if (row) row.items.push(it);
    else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  return rows
    .map((r) => {
      const its = r.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const it of its) {
        if (end != null && it.x - end > it.size * 0.15 && !text.endsWith(' ') && !it.str.startsWith(' ')) text += ' ';
        text += it.str;
        end = it.x + it.w;
      }
      const size = median(its.filter((i) => i.str.trim()).map((i) => i.size)) || r.size;
      return { text: text.replace(/\s+/g, ' ').trim(), x: its[0].x, y: r.y, right: end ?? its[0].x, size };
    })
    .filter((l) => l.text)
    .sort((a, b) => a.y - b.y);
}

/** 머리글·바닥글 영역(페이지 높이 대비). */
export const EDGE_RATIO = 0.08;

/**
 * 페이지별 줄 목록에서 제거 후보(쪽 번호·반복 머리글/바닥글)를 표시한다.
 * @param {PdfLine[][]} pages
 * @param {number[]} [heights] 페이지 높이(없으면 위치 제한 없음)
 * @returns {('pagenum'|'running'|null)[][]} pages와 같은 모양
 */
export function markRunning(pages, heights = []) {
  const edge = (lines, p) => new Set([0, 1, lines.length - 2, lines.length - 1].filter((i) => {
    if (i < 0 || i >= lines.length) return false;
    const h = heights[p];
    return !h || lines[i].y < h * EDGE_RATIO || lines[i].y > h * (1 - EDGE_RATIO);
  }));
  const keyOf = (l) => `${Math.round(l.y / 8)}|${l.text.replace(/\d+/g, '#').toLowerCase()}`;
  const counts = new Map();
  pages.forEach((lines, p) => {
    const seen = new Set();
    for (const i of edge(lines, p)) {
      const k = keyOf(lines[i]);
      if (!seen.has(k)) { seen.add(k); counts.set(k, (counts.get(k) || 0) + 1); }
    }
  });
  return pages.map((lines, p) => {
    const ed = edge(lines, p);
    return lines.map((l, i) => {
      if (!ed.has(i)) return null;
      if (PAGENUM.test(l.text)) return 'pagenum';
      if ((counts.get(keyOf(l)) || 0) >= 3) return 'running';
      return null;
    });
  });
}

/**
 * 페이지 조각 목록을 블록으로 만든다.
 * @param {PdfItem[][]} pageItems 페이지별 조각
 * @param {number[]} [heights] 페이지 높이
 * @returns {{ blocks: import('./blocks.js').Block[], pageChars: number[] }}
 */
export function layoutPdf(pageItems, heights = []) {
  const pages = pageItems.map(groupLines);
  const marks = markRunning(pages, heights);
  const pageChars = pages.map((lines) => lines.reduce((n, l) => n + l.text.replace(/\s/g, '').length, 0));
  const body = [];
  pages.forEach((lines, p) => lines.forEach((l, i) => { if (!marks[p][i]) body.push({ ...l, page: p + 1 }); }));
  const bodySize = median(body.map((l) => l.size)) || 10;
  const gaps = [];
  for (let i = 1; i < body.length; i++) if (body[i].page === body[i - 1].page) gaps.push(body[i].y - body[i - 1].y);
  const lineGap = median(gaps.filter((g) => g > 0)) || bodySize * 1.2;
  const maxRight = Math.max(...body.map((l) => l.right), 0);
  const leftMargin = median(body.map((l) => l.x));

  /** @type {{ lines: PdfLine[], page: number, size: number }[]} */
  const paras = [];
  let cur = null;
  for (let i = 0; i < body.length; i++) {
    const l = body[i];
    const prev = body[i - 1];
    let brk = !cur;
    if (cur && prev) {
      const prevText = prev.text;
      const ended = TERMINAL.test(prevText);
      const sizeJump = Math.abs(l.size - prev.size) > bodySize * 0.08;
      // 문단 첫 줄이 짧고 종결부호 없이 끝나면 소제목 줄("1.1 Why Reading Matters", "Exercises")로 보고 끊는다(v0.34.0 교재 점검).
      const width = maxRight - leftMargin || 1;
      const headLine = !ended && cur.lines.length === 1 && (prev.right - leftMargin) < width * 0.6
        && /^[A-Z0-9]/.test(prevText) && prevText.split(/\s+/).length <= 12
        // 다음 줄이 본문 시작(긴 줄·들여쓰기·번호 항목·화자 표시)일 때만. 시처럼 짧은 줄이 이어지면 끊지 않는다.
        && (l.right >= maxRight * 0.75 || l.x - leftMargin > bodySize * 1.5 || /^(?:\d{1,3}[.)]|[A-Z][a-z]{0,10}:)\s/.test(l.text));
      if (l.page !== prev.page) brk = ended || sizeJump || headLine;
      else {
        const gap = l.y - prev.y;
        brk = gap > lineGap * 1.6 || sizeJump || headLine
          || (ended && (prev.right < maxRight * 0.75 || l.x - leftMargin > bodySize * 1.5));
      }
    }
    if (brk) { cur = { lines: [], page: l.page, size: l.size }; paras.push(cur); }
    cur.lines.push(l);
  }

  /** @type {import('./blocks.js').Block[]} */
  const blocks = [];
  // 후보 블록은 원래 페이지 위치 근처에 넣어 미리보기에서 보이게 한다(페이지 앞 머리글, 뒤 바닥글).
  const cands = pages.map((lines, p) => lines.map((l, i) => marks[p][i] ? { type: 'paragraph', text: l.text, page: p + 1, candidate: marks[p][i], top: i < 2 } : null).filter(Boolean));
  let page = 0;
  const flushPage = (to) => {
    while (page < to) {
      if (page > 0) for (const c of cands[page - 1].filter((c) => !c.top)) blocks.push(strip(c));
      page++;
      for (const c of cands[page - 1].filter((c) => c.top)) blocks.push(strip(c));
    }
  };
  for (const para of paras) {
    flushPage(para.page);
    const text = joinBlockLines(para.lines.map((l) => l.text));
    const ratio = para.size / bodySize;
    if (para.lines.length <= 2 && ratio >= 1.3 && !TERMINAL.test(text)) blocks.push({ type: 'heading', level: ratio >= 1.6 ? 1 : 2, text, page: para.page });
    // 본문보다 조금 큰 글자(1.08배 이상)의 짧은 줄은 소제목 단서(굵게와 같은 emph)로 넘긴다.
    else blocks.push({ type: 'paragraph', text, page: para.page, ...(para.lines.length <= 2 && ratio >= 1.08 && !TERMINAL.test(text) ? { emph: true } : {}) });
  }
  flushPage(pages.length);
  if (page > 0) for (const c of cands[page - 1].filter((c) => !c.top)) blocks.push(strip(c));
  return { blocks, pageChars };
}

function strip(c) {
  const { top, ...rest } = c;
  return rest;
}
