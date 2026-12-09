/**
 * HWPX 추출(SRS-EXT-004): Contents/section*.xml을 섹션 번호 순으로 파싱해 문단·표·목록 텍스트를 낸다.
 *
 * 처리 로직:
 * 1. Contents/header.xml의 문단 모양(paraPr)에서 개요(heading type="OUTLINE" level=N) → 제목 레벨 N+1,
 *    번호·글머리표(NUMBER·BULLET) → 목록으로 표를 만든다. 스타일 이름 "개요 N"/"Outline N"도 제목으로 본다.
 * 2. 섹션의 hp:p를 차례로 훑는다. 텍스트는 hp:t 안의 문자열과 탭·줄바꿈을 모은다.
 * 3. 문단의 run 안에 든 표(hp:tbl)는 행(hp:tr)·셀(hp:tc) 순서로 셀 텍스트를 모아 표 블록으로 문단 뒤에 넣는다.
 */
import { parseXml, childrenOf, attr, local } from './xml.js';
import { clean, tableBlock } from './blocks.js';

function readHeader(xml) {
  /** @type {Map<string, { level?: number, list?: boolean }>} */
  const para = new Map();
  /** @type {Map<string, { level?: number, paraPr?: string }>} */
  const style = new Map();
  if (!xml) return { para, style };
  const root = parseXml(xml);
  for (const p of all(root, 'paraPr')) {
    const hd = all(p, 'heading')[0];
    const type = attr(hd, 'type');
    const level = Number(attr(hd, 'level') || 0);
    if (type === 'OUTLINE') para.set(attr(p, 'id'), { level: Math.min(level + 1, 6) });
    else if (type === 'NUMBER' || type === 'BULLET') para.set(attr(p, 'id'), { list: true });
  }
  for (const s of all(root, 'style')) {
    const m = /^(?:개요|outline)\s*([1-7])$/i.exec((attr(s, 'name') || '') + '') || /^(?:개요|outline)\s*([1-7])$/i.exec(attr(s, 'engName') || '');
    style.set(attr(s, 'id'), { level: m ? Math.min(Number(m[1]), 6) : undefined, paraPr: attr(s, 'paraPrIDRef') });
  }
  return { para, style };
}

function all(node, name, acc = []) {
  for (const c of node.children) {
    if (typeof c === 'string') continue;
    if (local(c.name) === name) acc.push(c);
    all(c, name, acc);
  }
  return acc;
}

/** hp:p의 텍스트(표·하위 목록 제외). */
function paraText(p) {
  let out = '';
  for (const run of childrenOf(p, 'run')) {
    for (const c of run.children) {
      if (typeof c === 'string' || local(c.name) !== 't') continue;
      for (const x of c.children) {
        if (typeof x === 'string') out += x;
        else if (['tab', 'lineBreak', 'nbSpace', 'fwSpace'].includes(local(x.name))) out += ' ';
      }
    }
  }
  return out;
}

function walkParas(paras, hdr, out) {
  for (const p of paras) {
    const text = clean(paraText(p));
    if (text) {
      const st = hdr.style.get(attr(p, 'styleIDRef')) || {};
      const pp = hdr.para.get(attr(p, 'paraPrIDRef')) || hdr.para.get(st.paraPr) || {};
      const level = pp.level ?? st.level;
      out.push(level ? { type: 'heading', level, text } : { type: pp.list ? 'list' : 'paragraph', text });
    }
    for (const run of childrenOf(p, 'run')) {
      for (const tbl of childrenOf(run, 'tbl')) {
        const rows = childrenOf(tbl, 'tr').map((tr) => childrenOf(tr, 'tc').map((tc) => all(tc, 'p').map(paraText).join(' ')));
        const b = tableBlock(rows);
        if (b) out.push(b);
      }
    }
  }
}

/**
 * @param {{ names: string[], text: (name: string) => Promise<string|null> }} zip
 * @returns {Promise<import('./blocks.js').Block[]>}
 */
export async function extractHwpx(zip) {
  const hdr = readHeader(await zip.text('Contents/header.xml'));
  const sections = zip.names
    .map((n) => ({ n, m: /^Contents\/section(\d+)\.xml$/i.exec(n) }))
    .filter((x) => x.m)
    .sort((a, b) => Number(a.m[1]) - Number(b.m[1]));
  const out = [];
  for (const { n } of sections) {
    const root = parseXml((await zip.text(n)) || '');
    const sec = root.children.find((c) => typeof c !== 'string');
    if (sec && typeof sec !== 'string') walkParas(childrenOf(sec, 'p'), hdr, out);
  }
  return out;
}
