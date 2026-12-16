/**
 * 화면 글자 배치 점검(스모크 시험에서 page.evaluate로 실행, 브라우저 안에서 동작하는 순수 함수).
 * 사람이 화면을 볼 때 거슬리는 것을 찾는다:
 *  - overflow: 글자가 상자 밖으로 넘침(가로 스크롤·잘림 의도가 없는데 scrollWidth > clientWidth)
 *  - viewport: 요소가 화면 오른쪽 밖으로 나감
 *  - wrap: 버튼·칩·탭처럼 한 줄이어야 할 짧은 조작 요소의 글자가 두 줄로 꺾임
 *  - orphan: 문단·제목의 마지막 줄에 1~2글자만 남음(끄트머리 살짝 줄바꿈)
 * @returns {string[]} 문제 목록("종류 선택자 "글자"")
 */
export function layoutIssues() {
  const out = [];
  const vw = document.documentElement.clientWidth;
  const desc = (el) => {
    const cls = typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${cls} "${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
  };
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  // 글자 줄 수와 마지막 줄 글자 수(텍스트 노드의 줄 상자로 센다).
  const lines = (el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
    const tops = [];
    for (const r of rects) if (!tops.some((t) => Math.abs(t - r.top) < r.height * 0.5)) tops.push(r.top);
    return tops.length;
  };
  const lastLineChars = (el) => {
    // 마지막 글자부터 거꾸로 같은 줄에 있는 글자 수를 센다.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.trim()) nodes.push(n);
    if (!nodes.length) return null;
    const range = document.createRange();
    let lastTop = null, count = 0;
    for (let k = nodes.length - 1; k >= 0; k--) {
      const txt = nodes[k].nodeValue;
      for (let i = txt.length - 1; i >= 0; i--) {
        if (/\s/.test(txt[i])) { if (count) continue; else continue; }
        range.setStart(nodes[k], i); range.setEnd(nodes[k], i + 1);
        const r = range.getClientRects()[0];
        if (!r) continue;
        if (lastTop === null) lastTop = r.top;
        if (Math.abs(r.top - lastTop) > r.height * 0.5) return count;
        count++;
        if (count > 6) return count;
      }
    }
    return count;
  };
  const seen = new Set();
  const add = (kind, el) => { const k = kind + desc(el); if (!seen.has(k)) { seen.add(k); out.push(`${kind} ${desc(el)}`); } };
  const scope = document.querySelector('.coach') ? [] : document.querySelectorAll('body *');
  for (const el of scope) {
    if (!shown(el) || el.closest('svg, .reader, .study-sentences, .page-sheet, textarea, input, select, [contenteditable], .visually-hidden, .toast')) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1 && cs.position !== 'fixed' && !el.closest('[style*="overflow"], .settings-jump, .chips-scroll, .tabs, .hscroll') && getComputedStyle(el.parentElement || el).overflowX === 'visible') add('viewport', el);
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (!hasText) continue;
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'visible' && cs.textOverflow !== 'ellipsis' && el.clientWidth > 0 && cs.display !== 'inline') add('overflow', el);
    const control = el.matches('button, a.btn, .btn, .chip, .toggle-chip, [role=tab], [role=radio], .badge, .tab, .segmented a, .segmented button') || el.parentElement?.matches('button, a.btn, .chip, [role=tab]');
    if (control) {
      const host = el.matches('button, a, .chip, [role=tab], [role=radio]') ? el : el.parentElement;
      const txt = (host.textContent || '').trim();
      if (txt.length <= 14 && !txt.includes('\n') && lines(el) > 1) add('wrap', host);
      continue;
    }
    if (el.matches('p, h1, h2, h3, li, label, span, strong, div, dd, dt') && cs.display !== 'inline') {
      const n = lines(el);
      if (n > 1) {
        const last = lastLineChars(el);
        if (last !== null && last <= 2) add('orphan', el);
      }
    }
  }
  return out;
}
