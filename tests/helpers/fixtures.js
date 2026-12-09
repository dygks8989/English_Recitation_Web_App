/**
 * 시험용 문서 생성기: ZIP(DOCX·HWPX)과 최소 텍스트 PDF.
 */
import { deflateRawSync, crc32 } from 'node:zlib';

/**
 * ZIP 바이트를 만든다.
 * @param {Record<string, string|Uint8Array>} files
 * @param {{ store?: boolean, encryptFlag?: boolean }} [opt]
 */
export function makeZip(files, opt = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const nameB = enc.encode(name);
    const store = opt.store || name === 'mimetype';
    const comp = store ? data : deflateRawSync(data);
    const crc = crc32(data);
    const flags = opt.encryptFlag ? 1 : 0;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(store ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(store ? 0 : 8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameB);
    offset += 30 + nameB.length + comp.length;
  }
  const cdSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdSize, 12); eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]));
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

/**
 * DOCX를 만든다. body 항목: { h: level, t } | { p: text } | { li: text } | { table: [[..]] }
 */
export function makeDocx(body, { header, footer, footnote } = {}) {
  const p = (t, style, num) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${num ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ''}</w:pPr><w:r><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const xml = body.map((b) => {
    if (b.h) return p(b.t, `Heading${b.h}`);
    if (b.li) return p(b.li, null, true);
    if (b.table) return `<w:tbl>${b.table.map((r) => `<w:tr>${r.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
    if (b.raw) return b.raw;
    return p(b.p);
  }).join('');
  const styles = `<?xml version="1.0"?><w:styles ${W}>${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/></w:style>`).join('')}</w:styles>`;
  const files = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${xml}<w:sectPr/></w:body></w:document>`,
    'word/styles.xml': styles,
  };
  if (header) files['word/header1.xml'] = `<w:hdr ${W}>${p(header)}</w:hdr>`;
  if (footer) files['word/footer1.xml'] = `<w:ftr ${W}>${p(footer)}</w:ftr>`;
  if (footnote) files['word/footnotes.xml'] = `<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1">${p(footnote)}</w:footnote></w:footnotes>`;
  return makeZip(files);
}

const HP = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"';

/**
 * HWPX를 만든다. sections: 섹션별 항목 배열({ h: level, t } | { p } | { li } | { table }).
 */
export function makeHwpx(sections, { mimetype = 'application/hwp+zip' } = {}) {
  const para = (t, pr = 0) => `<hp:p paraPrIDRef="${pr}" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${esc(t)}</hp:t></hp:run></hp:p>`;
  const sec = (items) => `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${HP}>${items.map((b) => {
    if (b.h) return para(b.t, 10 + b.h);
    if (b.li) return para(b.li, 20);
    if (b.table) return `<hp:p paraPrIDRef="0"><hp:run><hp:tbl>${b.table.map((r) => `<hp:tr>${r.map((c) => `<hp:tc><hp:subList>${para(c)}</hp:subList></hp:tc>`).join('')}</hp:tr>`).join('')}</hp:tbl></hp:run></hp:p>`;
    return para(b.p);
  }).join('')}</hs:sec>`;
  const header = `<?xml version="1.0"?><hh:head ${HP}><hh:refList><hh:paraProperties>
    <hh:paraPr id="0"><hh:heading type="NONE" idRef="0" level="0"/></hh:paraPr>
    ${[1, 2, 3].map((n) => `<hh:paraPr id="${10 + n}"><hh:heading type="OUTLINE" idRef="0" level="${n - 1}"/></hh:paraPr>`).join('')}
    <hh:paraPr id="20"><hh:heading type="BULLET" idRef="1" level="0"/></hh:paraPr>
  </hh:paraProperties><hh:styles><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0"/></hh:styles></hh:refList></hh:head>`;
  const files = { mimetype, 'Contents/header.xml': header };
  // 섹션 파일 이름 순서를 일부러 섞어 넣어 번호 순 정렬을 확인한다.
  sections.map((s, i) => [i, s]).reverse().forEach(([i, s]) => { files[`Contents/section${i}.xml`] = sec(s); });
  return makeZip(files);
}

/**
 * 최소 텍스트 PDF(Helvetica, 비압축 내용 스트림). pages: 페이지별 [x, y, size, text] 목록. y는 아래 기준.
 * @param {[number, number, number, string][][]} pages
 */
export function makePdf(pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null);
  const pagesObj = add(null);
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const lines of pages) {
    const content = lines.map(([x, y, size, t]) => `BT /F1 ${size} Tf ${x} ${y} Td (${t.replace(/([()\\])/g, '\\$1')}) Tj ET`).join('\n');
    const c = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** File 대용 객체. */
export const fakeFile = (name, bytes) => ({ name, size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });
