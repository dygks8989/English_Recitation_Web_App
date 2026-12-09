/**
 * 작은 XML 파서(DOCX·HWPX 본문용). 브라우저 DOMParser 없이 Node 시험에서도 같은 코드로 동작한다.
 *
 * 처리 로직: 문자열을 앞에서부터 훑어 태그(<a ...>, </a>, <a/>)와 텍스트를 구분해 트리를 만든다.
 * 주석·처리 명령·DOCTYPE은 건너뛰고 CDATA는 텍스트로 넣는다. 이름공간 접두사는 그대로 둔다(w:p, hp:t).
 * 엔티티는 기본 5종과 숫자 참조만 푼다.
 */

/** @typedef {{ name: string, attrs: Record<string, string>, children: (XmlNode|string)[] }} XmlNode */

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** 엔티티를 푼다. */
export function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return ENT[e] ?? m;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/**
 * XML 문자열을 트리로 만든다. 루트는 가상의 '#document' 노드다.
 * @param {string} xml
 * @returns {XmlNode}
 */
export function parseXml(xml) {
  const root = { name: '#document', attrs: {}, children: [] };
  const stack = [root];
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) { pushText(xml.slice(i)); break; }
    if (lt > i) pushText(xml.slice(i, lt));
    if (xml.startsWith('<!--', lt)) { i = end(xml.indexOf('-->', lt), 3); continue; }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt);
      top().children.push(xml.slice(lt + 9, e < 0 ? n : e));
      i = end(e, 3); continue;
    }
    if (xml[lt + 1] === '?' || xml[lt + 1] === '!') { i = end(xml.indexOf('>', lt), 1); continue; }
    const gt = tagEnd(lt);
    if (gt < 0) break;
    const body = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (body[0] === '/') {
      const name = body.slice(1).trim();
      // 짝이 맞는 태그까지 닫는다(잘못된 문서에서도 멈추지 않게).
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
      continue;
    }
    const selfClose = body.endsWith('/');
    const inner = selfClose ? body.slice(0, -1) : body;
    const sp = inner.search(/\s/);
    const name = sp < 0 ? inner : inner.slice(0, sp);
    const attrs = {};
    if (sp >= 0) for (const m of inner.slice(sp).matchAll(ATTR)) attrs[m[1]] = decodeEntities(m[3] ?? m[4]);
    const node = { name, attrs, children: [] };
    top().children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;

  function top() { return stack[stack.length - 1]; }
  function pushText(s) { if (stack.length > 1) top().children.push(decodeEntities(s)); }
  function end(pos, len) { return pos < 0 ? n : pos + len; }
  // 속성값 안의 '>'를 건너뛰며 태그 끝을 찾는다.
  function tagEnd(from) {
    let q = null;
    for (let k = from + 1; k < n; k++) {
      const c = xml[k];
      if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') return k;
    }
    return -1;
  }
}

/** 이름공간 접두사를 뺀 로컬 이름. */
export const local = (name) => name.slice(name.indexOf(':') + 1);

/**
 * 하위 요소를 로컬 이름으로 찾는다(직계 자식만).
 * @param {XmlNode} node
 * @param {string} name 로컬 이름
 */
export function child(node, name) {
  return /** @type {XmlNode|undefined} */ (node.children.find((c) => typeof c !== 'string' && local(c.name) === name));
}

/** 직계 자식 중 해당 로컬 이름의 요소들. */
export function childrenOf(node, name) {
  return /** @type {XmlNode[]} */ (node.children.filter((c) => typeof c !== 'string' && local(c.name) === name));
}

/** 하위 전체에서 해당 로컬 이름의 첫 요소. */
export function find(node, name) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (local(c.name) === name) return c;
    const r = find(c, name);
    if (r) return r;
  }
  return undefined;
}

/** 속성값(접두사 무시). */
export function attr(node, name) {
  if (!node) return undefined;
  for (const [k, v] of Object.entries(node.attrs)) if (local(k) === name) return v;
  return undefined;
}
