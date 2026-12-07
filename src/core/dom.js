/**
 * 최소 DOM 생성 도우미. 문자열 HTML 조립(innerHTML)을 쓰지 않아 원문 텍스트가 그대로 텍스트로 들어간다(XSS 방지).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 요소 생성.
 * - attrs: on* 키는 이벤트, class/style/dataset/aria-* 등은 속성으로 처리. false/null/undefined 값은 생략.
 * - children: 문자열·숫자는 텍스트 노드, 배열은 펼침, null/false는 무시.
 * @param {string} tag
 * @param {Record<string, any> | null} [attrs]
 * @param {...any} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

/** SVG 요소 생성(속성 규칙은 h와 같다). */
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  setAttrs(el, attrs);
  append(el, children);
  return el;
}

function setAttrs(el, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'value' && 'value' in el) el.value = v;
    else if (k === 'checked' && 'checked' in el) el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** 요소의 자식을 모두 바꾼다. */
export function replaceChildren(el, ...children) {
  el.replaceChildren();
  append(el, children);
}
