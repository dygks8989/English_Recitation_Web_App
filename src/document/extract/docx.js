/**
 * DOCX 추출(SRS-EXT-003): 본문 문단·제목 스타일(Heading 1~6, 제목 1~6)·목록·표를 문서 순서대로,
 * 머리글·바닥글·각주는 origin을 달아 따로 낸다(포함 여부는 미리보기에서 선택). 서식은 버린다.
 *
 * 처리 로직:
 * 1. styles.xml에서 스타일 ID → 제목 레벨(이름 "heading N"/"제목 N"/"Title" 또는 outlineLvl), 목록 스타일을 만든다.
 * 2. document.xml의 w:body를 차례로 훑는다. w:p는 문단, w:tbl은 표, w:sdt는 안쪽 내용을 다시 훑는다.
 * 3. 문단 텍스트는 w:t·w:tab·w:br를 모으고, 삭제 표시(w:del)·필드 코드(w:instrText)·대체 표현(mc:Fallback)은 건너뛴다.
 * 4. 문단 유형: pStyle/outlineLvl → 제목, numPr 또는 목록 스타일 → 목록, 그 외 문단.
 */
import { parseXml, child, childrenOf, attr, local } from './xml.js';
import { clean, tableBlock } from './blocks.js';

const HEADING_NAME = /^(?:heading|제목)\s*([1-6])$/i;
const SKIP = new Set(['del', 'instrText', 'Fallback', 'footnoteReference', 'endnoteReference', 'delText', 'tbl']);

/** 스타일 표 읽기. */
function readStyles(xml) {
  /** @type {Map<string, { level?: number, list?: boolean }>} */
  const map = new Map();
  if (!xml) return map;
  const root = parseXml(xml);
  const styles = root.children.find((c) => typeof c !== 'string');
  if (!styles || typeof styles === 'string') return map;
  for (const s of childrenOf(styles, 'style')) {
    const id = attr(s, 'styleId');
    if (!id) continue;
    const name = (attr(child(s, 'name'), 'val') || '').trim();
    const pPr = child(s, 'pPr');
    const outline = attr(child(pPr || { children: [] }, 'outlineLvl'), 'val');
    const m = HEADING_NAME.exec(name) || HEADING_NAME.exec(id);
    let level;
    if (m) level = Number(m[1]);
    else if (/^title$/i.test(name) || name === '제목') level = 1;
    else if (outline != null && Number(outline) < 6) level = Number(outline) + 1;
    const list = /^list/i.test(name) || /목록/.test(name) || !!(pPr && child(pPr, 'numPr'));
    map.set(id, { level, list });
  }
  return map;
}

/** 문단(또는 임의 요소) 아래 텍스트를 모은다. */
function textOf(node) {
  let out = '';
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    const n = local(c.name);
    if (SKIP.has(n)) continue;
    if (n === 't') out += c.children.filter((x) => typeof x === 'string').join('');
    else if (n === 'tab' || n === 'br' || n === 'cr') out += ' ';
    else if (n === 'p') out += ' ' + textOf(c) + ' ';
    else out += textOf(c);
  }
  return out;
}

/**
 * 요소 목록을 블록으로 바꾼다.
 * @param {any[]} nodes
 * @param {Map<string, any>} styles
 * @param {import('./blocks.js').BlockOrigin} origin
 * @param {import('./blocks.js').Block[]} out
 */
function walk(nodes, styles, origin, out) {
  for (const c of nodes) {
    if (typeof c === 'string') continue;
    const n = local(c.name);
    if (n === 'p') {
      const text = clean(textOf(c));
      if (!text) continue;
      const pPr = child(c, 'pPr');
      const st = styles.get(attr(child(pPr || { children: [] }, 'pStyle'), 'val') || '') || {};
      const outline = attr(child(pPr || { children: [] }, 'outlineLvl'), 'val');
      const level = st.level ?? (outline != null && Number(outline) < 6 ? Number(outline) + 1 : undefined);
      const isList = !!(pPr && child(pPr, 'numPr')) || st.list;
      const block = level && origin === 'body' ? { type: 'heading', level, text } : { type: isList ? 'list' : 'paragraph', text };
      if (block.type === 'paragraph' && isEmphasized(c, pPr)) block.emph = true;
      if (origin !== 'body') block.origin = origin;
      out.push(block);
      // 문단 안 글상자 등에 든 표도 놓치지 않는다.
      for (const t of findAll(c, 'tbl')) pushTable(t, origin, out);
    } else if (n === 'tbl') {
      pushTable(c, origin, out);
    } else if (n === 'sdt') {
      const content = child(c, 'sdtContent');
      if (content) walk(content.children, styles, origin, out);
    } else if (n === 'customXml' || n === 'ins' || n === 'body' || n === 'hdr' || n === 'ftr' || n === 'footnote' || n === 'endnote') {
      walk(c.children, styles, origin, out);
    }
  }
}

/**
 * 문단이 제목처럼 꾸며졌는지: 가운데 정렬이거나, 글자가 있는 런이 모두 굵게(w:b, 값 0/false 제외).
 * 제목 스타일을 쓰지 않은 문서의 소제목 단서로 쓴다(SRS-TXT-007).
 */
function isEmphasized(p, pPr) {
  const jc = pPr && attr(child(pPr, 'jc'), 'val');
  if (jc === 'center') return true;
  const runs = findAll(p, 'r').filter((r) => clean(textOf(r)));
  if (!runs.length) return false;
  return runs.every((r) => {
    const rPr = child(r, 'rPr');
    const b = rPr && child(rPr, 'b');
    const v = b && attr(b, 'val');
    return !!b && v !== '0' && v !== 'false';
  });
}

function findAll(node, name, acc = []) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (local(c.name) === name) acc.push(c);
    else findAll(c, name, acc);
  }
  return acc;
}

function pushTable(tbl, origin, out) {
  const rows = childrenOf(tbl, 'tr').map((tr) => childrenOf(tr, 'tc').map((tc) => textOf(tc)));
  const b = tableBlock(rows);
  if (!b) return;
  if (origin !== 'body') b.origin = origin;
  out.push(b);
}

/**
 * @param {{ names: string[], text: (name: string) => Promise<string|null> }} zip
 * @returns {Promise<import('./blocks.js').Block[]>}
 */
export async function extractDocx(zip) {
  const styles = readStyles(await zip.text('word/styles.xml'));
  const out = [];
  const doc = parseXml((await zip.text('word/document.xml')) || '');
  const body = findAll(doc, 'body')[0];
  if (body) walk(body.children, styles, 'body', out);

  // 머리글·바닥글: 같은 내용이 여러 구역에 반복되므로 한 번만 넣는다.
  const seen = new Set();
  const sorted = (re) => zip.names.filter((n) => re.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const [re, origin] of [[/^word\/header\d*\.xml$/, 'header'], [/^word\/footer\d*\.xml$/, 'footer']]) {
    for (const name of sorted(re)) {
      const part = [];
      walk(parseXml((await zip.text(name)) || '').children, styles, /** @type {any} */ (origin), part);
      for (const b of part) {
        const key = origin + b.text;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(b);
      }
    }
  }
  for (const name of ['word/footnotes.xml', 'word/endnotes.xml']) {
    const xml = await zip.text(name);
    if (!xml) continue;
    for (const note of findAll(parseXml(xml), 'footnote').concat(findAll(parseXml(xml), 'endnote'))) {
      const type = attr(note, 'type');
      if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') continue;
      walk(note.children, styles, 'footnote', out);
    }
  }
  return out;
}
