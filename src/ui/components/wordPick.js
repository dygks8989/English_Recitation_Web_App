/**
 * 문장 안 단어·구 선택(SRS-DIC-001/008).
 * - 터치: 단어를 길게 누르기(500ms) → 놓으면 그 단어, 누른 채 끌면 끝 단어까지 구(최대 50단어). 길게 누른 뒤에는 화면이 스크롤되지 않는다.
 * - 마우스(PC): 더블클릭 → 단어, 단어에서 눌러 다른 단어까지 끌기 → 구.
 * - 선택 구간은 CSS Custom Highlight(::highlight(word-pick))로 표시해 문장 DOM을 바꾸지 않는다(검색 하이라이트와 공존).
 * 원문 텍스트 위치는 caretPositionFromPoint/caretRangeFromPoint로 구해 문장 요소 안 글자 위치로 바꾼다.
 */
import { wordTokens, PHRASE_MAX } from '../../words/index.js';

/** 길게 누르기 판정 시간(ms)과 그 전에 움직여도 되는 거리(px). */
export const LONG_PRESS_MS = 500;
const MOVE_SLOP = 10;
const HL = 'word-pick';

/**
 * @typedef {{ el: HTMLElement, text: string, tokens: { text: string, start: number, end: number }[], from: number, to: number }} WordPick
 *   from·to: 선택한 첫·끝 토큰 번호(포함)
 */

/** 요소 안 텍스트 노드를 차례로. */
function textNodes(el) {
  const out = [];
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(/** @type {Text} */ (n));
  return out;
}

/** 화면 좌표 → 요소 안 글자 위치(없으면 -1). */
function offsetAt(el, x, y) {
  let node = null, off = 0;
  const d = /** @type {any} */ (document);
  if (d.caretPositionFromPoint) { const p = d.caretPositionFromPoint(x, y); node = p?.offsetNode; off = p?.offset ?? 0; }
  else if (d.caretRangeFromPoint) { const r = d.caretRangeFromPoint(x, y); node = r?.startContainer; off = r?.startOffset ?? 0; }
  if (!node || !el.contains(node)) return -1;
  let acc = 0;
  for (const tn of textNodes(el)) {
    if (tn === node) return acc + off;
    acc += tn.length;
  }
  return -1;
}

/** 글자 위치 → 토큰 번호(단어 사이 공백이면 앞 단어, 없으면 -1). */
function tokenAt(tokens, off) {
  if (off < 0) return -1;
  const i = tokens.findIndex((t) => off >= t.start && off <= t.end);
  return i;
}

/** 요소 안 글자 구간 → Range. */
function rangeOf(el, start, end) {
  const r = document.createRange();
  let acc = 0, setStart = false;
  for (const tn of textNodes(el)) {
    if (!setStart && start <= acc + tn.length) { r.setStart(tn, start - acc); setStart = true; }
    if (setStart && end <= acc + tn.length) { r.setEnd(tn, end - acc); return r; }
    acc += tn.length;
  }
  return null;
}

/** 선택 표시(지원하지 않는 브라우저는 생략). */
export function paintPick(el, tokens, from, to) {
  const hl = /** @type {any} */ (globalThis).CSS?.highlights;
  if (!hl || typeof Highlight === 'undefined') return;
  const r = el && tokens[from] ? rangeOf(el, tokens[Math.min(from, to)].start, tokens[Math.max(from, to)].end) : null;
  if (r) hl.set(HL, new Highlight(r)); else hl.delete(HL);
}

/** 선택 표시 지우기. */
export const clearPick = () => /** @type {any} */ (globalThis).CSS?.highlights?.delete(HL);

/**
 * 컨테이너 안 문장 요소에 단어 선택을 붙인다.
 * @param {HTMLElement} root
 * @param {{ selector: string, getText?: (el: HTMLElement) => string, onPick: (p: WordPick) => void }} opt
 *   getText: 문장 원문(기본: 요소 textContent). 화면 글자와 같아야 위치가 맞는다.
 * @returns {{ active: () => boolean, dispose: () => void }}
 */
export function attachWordPicker(root, opt) {
  const getText = opt.getText || ((el) => el.textContent || '');
  /** @type {null | { el: HTMLElement, tokens: any[], from: number, to: number, x: number, y: number, active: boolean, timer: any, touch: boolean, dragged?: boolean }} */
  let st = null;
  /** 마우스 끌기 선택 뒤 mouseup이 만드는 click 하나만 무시한다(다음 누르기에서 해제). */
  let swallowNext = false;
  /** 마지막 누르기의 입력 종류. 터치 두 번 탭도 브라우저가 dblclick을 보내므로(확대 없는 viewport) 터치면 더블클릭 검색을 하지 않는다. */
  let lastPointer = '';

  const targetOf = (e) => /** @type {HTMLElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.(opt.selector));

  function begin(el, x, y, touch) {
    const tokens = wordTokens(getText(el));
    const k = tokenAt(tokens, offsetAt(el, x, y));
    if (k < 0) return null;
    return { el, tokens, from: k, to: k, x, y, active: false, timer: 0, touch };
  }
  function extend(x, y) {
    if (!st) return;
    const k = tokenAt(st.tokens, offsetAt(st.el, x, y));
    if (k < 0) return;
    // 최대 50단어(SRS-DIC-008): 시작 단어에서 49칸까지
    st.to = Math.max(st.from - (PHRASE_MAX - 1), Math.min(st.from + (PHRASE_MAX - 1), k));
    paintPick(st.el, st.tokens, st.from, st.to);
  }
  function finish() {
    if (!st) return;
    clearTimeout(st.timer);
    const s = st;
    st = null;
    if (!s.active) { clearPick(); return; }
    if (!s.touch && s.dragged) swallowNext = true;
    const from = Math.min(s.from, s.to), to = Math.max(s.from, s.to);
    paintPick(s.el, s.tokens, from, to);
    opt.onPick({ el: s.el, text: getText(s.el), tokens: s.tokens, from, to });
  }
  function cancel() { if (st) { clearTimeout(st.timer); st = null; clearPick(); } }

  // ---------- 터치 ----------
  const onTouchStart = (e) => {
    swallowNext = false;
    if (e.touches.length !== 1) { cancel(); return; }
    const el = targetOf(e);
    if (!el) return;
    const t = e.touches[0];
    st = begin(el, t.clientX, t.clientY, true);
    if (!st) return;
    st.timer = setTimeout(() => {
      if (!st) return;
      st.active = true;
      navigator.vibrate?.(10);
      paintPick(st.el, st.tokens, st.from, st.to);
    }, LONG_PRESS_MS);
  };
  const onTouchMove = (e) => {
    if (!st?.touch) return;
    const t = e.touches[0];
    if (!st.active) {
      if (Math.hypot(t.clientX - st.x, t.clientY - st.y) > MOVE_SLOP) cancel();
      return;
    }
    if (e.cancelable) e.preventDefault(); // 길게 누른 뒤 끌기는 스크롤하지 않는다
    extend(t.clientX, t.clientY);
  };
  const onTouchEnd = (e) => {
    if (!st?.touch) return;
    if (st.active && e.cancelable) e.preventDefault(); // 뒤따르는 click 억제
    finish();
  };

  // ---------- 마우스 ----------
  const onPointerDown = (e) => {
    swallowNext = false;
    lastPointer = e.pointerType;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = targetOf(e);
    if (el) st = begin(el, e.clientX, e.clientY, false);
  };
  const onPointerMove = (e) => {
    if (!st || st.touch || !(e.buttons & 1)) return;
    if (!st.active) {
      // 클릭 중 손떨림(터치패드 포함)으로 옆 단어에 닿는 것은 끌기가 아니다.
      if (Math.hypot(e.clientX - st.x, e.clientY - st.y) <= MOVE_SLOP) return;
      const k = tokenAt(st.tokens, offsetAt(st.el, e.clientX, e.clientY));
      if (k < 0 || k === st.from) return;
      st.active = true;
      st.dragged = true;
    }
    extend(e.clientX, e.clientY);
  };
  const onPointerUp = (e) => { if (st && !st.touch && e.pointerType === 'mouse') finish(); };
  const onDblClick = (e) => {
    if (lastPointer === 'touch') return; // 문장을 빠르게 두 번 탭(선택·해제)한 것은 검색이 아니다 — 터치는 길게 누르기
    const el = targetOf(e);
    if (!el) return;
    const s = begin(el, e.clientX, e.clientY, false);
    if (!s) return;
    window.getSelection()?.removeAllRanges();
    st = { ...s, active: true };
    finish();
  };
  const onContext = (e) => { if (targetOf(e)) e.preventDefault(); };
  const onClickCapture = (e) => {
    if (swallowNext) { swallowNext = false; e.stopImmediatePropagation(); e.preventDefault(); }
  };

  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchmove', onTouchMove, { passive: false });
  root.addEventListener('touchend', onTouchEnd, { passive: false });
  root.addEventListener('touchcancel', finish);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('dblclick', onDblClick);
  root.addEventListener('contextmenu', onContext);
  root.addEventListener('click', onClickCapture, true);

  return {
    /** 단어·구 선택 중(길게 누른 뒤·마우스 끌기)인지 — 화면의 다른 끌기 동작(쪽 넘김)이 양보한다. */
    active: () => !!st?.active,
    dispose() {
      cancel();
      root.removeEventListener('touchstart', onTouchStart);
      root.removeEventListener('touchmove', onTouchMove);
      root.removeEventListener('touchend', onTouchEnd);
      root.removeEventListener('touchcancel', finish);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('pointermove', onPointerMove);
      root.removeEventListener('pointerup', onPointerUp);
      root.removeEventListener('dblclick', onDblClick);
      root.removeEventListener('contextmenu', onContext);
      root.removeEventListener('click', onClickCapture, true);
    },
  };
}
