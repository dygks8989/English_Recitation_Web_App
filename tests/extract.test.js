import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeZip, makeDocx, makeHwpx, makePdf, fakeFile } from './helpers/fixtures.js';
import { extractFile, summarize, DocError, IMAGE_PDF } from '../src/document/extract/index.js';
import { decodeText } from '../src/document/extract/txt.js';
import { parseXml, find } from '../src/document/extract/xml.js';
import { groupLines, markRunning, layoutPdf } from '../src/document/extract/pdfLayout.js';
import { structureBlocks, shingles, jaccard, SIMILAR_THRESHOLD } from '../src/document/index.js';

const MB = 1048576;
const opts = { maxBytes: 20 * MB };
const enc = (s) => new TextEncoder().encode(s);
const rejects = (p, code, cause) => assert.rejects(p, (e) => e instanceof DocError && e.code === code && (!cause || e.cause === cause));

const TEXT = 'Four score and seven years ago our fathers brought forth on this continent a new nation.\n\nNow we are engaged in a great civil war. 한글 주석도 있다.';

test('EXT-001: 5개 인코딩 판별·손실 없는 추출', () => {
  const u16 = (le, bom) => {
    const b = Buffer.from(TEXT, 'utf16le');
    if (!le) b.swap16();
    return new Uint8Array(Buffer.concat([bom ? Buffer.from(le ? [0xff, 0xfe] : [0xfe, 0xff]) : Buffer.alloc(0), b]));
  };
  const cp949 = new Uint8Array([...enc('Hello '), 0xc7, 0xd1, 0xb1, 0xdb, ...enc(' world.')]); // "한글"
  const cases = [
    [enc(TEXT), 'utf-8', TEXT],
    [new Uint8Array([0xef, 0xbb, 0xbf, ...enc(TEXT)]), 'utf-8-bom', TEXT],
    [u16(true, true), 'utf-16le', TEXT],
    [u16(false, true), 'utf-16be', TEXT],
    [u16(true, false), 'utf-16le', TEXT],
    [cp949, 'cp949', 'Hello 한글 world.'],
  ];
  for (const [bytes, encoding, text] of cases) {
    const r = decodeText(bytes);
    assert.equal(r.encoding, encoding);
    assert.equal(r.text, text, encoding);
  }
});

test('DOC-003/ERR-001: .hwp·.doc는 변환 안내, 미지원 형식 5종 거부', async () => {
  await rejects(extractFile(fakeFile('a.hwp', enc('x')), opts), 'E-DOC-001', 'legacy');
  await rejects(extractFile(fakeFile('a.doc', enc('x')), opts), 'E-DOC-001', 'legacy');
  for (const n of ['a.rtf', 'a.odt', 'a.epub', 'a.jpg', 'noext']) await rejects(extractFile(fakeFile(n, enc('x')), opts), 'E-DOC-001', 'unsupported');
});

test('DOC-005: 0바이트·한도 초과는 읽기 전에 거부, 한도 변경 반영', async () => {
  let read = 0;
  const big = { name: 'a.txt', size: 20 * MB + 1, arrayBuffer: async () => { read++; return new ArrayBuffer(0); } };
  await rejects(extractFile(big, opts), 'E-DOC-004', 'tooBig');
  await rejects(extractFile({ ...big, size: 0 }, opts), 'E-DOC-004', 'empty');
  assert.equal(read, 0);
  const ok = enc('Hello world. This is fine.');
  const r = await extractFile({ name: 'a.txt', size: ok.length, arrayBuffer: async () => ok.buffer }, { maxBytes: 50 * MB });
  assert.equal(r.format, 'txt');
});

test('DOC-004: 확장자 위조 10종 거부, 정상 파일 통과', async () => {
  const pdf = makePdf([[[72, 700, 12, 'Hello world. This is a PDF.']]]);
  const docx = makeDocx([{ p: 'Hello world.' }]);
  const hwpx = makeHwpx([[{ p: 'Hello world.' }]]);
  const zipOnly = makeZip({ 'a.txt': 'x' });
  const bin = new Uint8Array(200).map((_, i) => (i % 3 ? 0 : 65));
  const fakes = [
    ['a.pdf', enc('not a pdf at all')], ['a.pdf', docx], ['a.docx', pdf], ['a.docx', hwpx], ['a.docx', zipOnly],
    ['a.hwpx', docx], ['a.hwpx', enc('plain')], ['a.hwpx', makeHwpx([[{ p: 'x' }]], { mimetype: 'application/zip' })],
    ['a.txt', pdf], ['a.txt', bin],
  ];
  for (const [name, bytes] of fakes) await rejects(extractFile(fakeFile(name, bytes), opts), 'E-DOC-002');
  for (const [name, bytes] of [['a.pdf', pdf], ['a.docx', docx], ['a.hwpx', hwpx], ['a.txt', enc(TEXT)]]) {
    const r = await extractFile(fakeFile(name, bytes), opts);
    assert.ok(r.blocks.length > 0, name);
  }
});

test('ERR-002: 손상·암호·잘린 파일 구분', async () => {
  const docx = makeDocx([{ p: 'Hello world.' }]);
  await rejects(extractFile(fakeFile('a.docx', docx.slice(0, docx.length - 30)), opts), 'E-DOC-003', 'corrupt');
  await rejects(extractFile(fakeFile('a.docx', makeZip({ '[Content_Types].xml': '<a/>', 'word/document.xml': '<a/>' }, { encryptFlag: true })), opts), 'E-DOC-003', 'encrypted');
  const truncated = { name: 'a.txt', size: 100, arrayBuffer: async () => enc('short').buffer };
  await rejects(extractFile(truncated, opts), 'E-DOC-003', 'truncated');
  await rejects(extractFile(fakeFile('a.pdf', enc('%PDF-1.4\ngarbage garbage')), opts), 'E-DOC-003', 'corrupt');
});

test('EXT-008: 빈 문서·인코딩 판별 실패', async () => {
  await rejects(extractFile(fakeFile('a.docx', makeDocx([])), opts), 'E-EXT-001', 'empty');
  await rejects(extractFile(fakeFile('a.txt', new Uint8Array([0x41, 0x81, 0x41, 0xff, 0xfe, 0x41])), opts), 'E-EXT-001', 'encoding');
});

test('xml: 엔티티·CDATA·속성 안 > 처리', () => {
  const root = parseXml('<?xml version="1.0"?><a x="1 &gt; 0"><!-- c --><b>A &amp; B &#65;</b><c><![CDATA[<raw>]]></c></a>');
  assert.equal(find(root, 'a').attrs.x, '1 > 0');
  assert.equal(find(root, 'b').children[0], 'A & B A');
  assert.equal(find(root, 'c').children[0], '<raw>');
});

test('EXT-003: DOCX 제목·문단·목록·표 순서, 머리글·바닥글·각주 구분', async () => {
  const docx = makeDocx([
    { h: 1, t: 'Chapter One' }, { p: 'It was a bright cold day.' }, { li: 'First item.' },
    { table: [['Name', 'Line'], ['Lincoln', 'Four score.']] }, { h: 2, t: 'A Section' },
    { raw: '<w:p><w:r><w:t>Kept </w:t></w:r><w:del><w:r><w:delText>gone</w:delText></w:r></w:del><w:r><w:tab/><w:t>text.</w:t></w:r></w:p>' },
  ], { header: 'Running Head', footer: 'Page 1', footnote: 'A note.' });
  const r = await extractFile(fakeFile('a.docx', docx), opts);
  const body = r.blocks.filter((b) => !b.origin);
  assert.deepEqual(body.map((b) => [b.type, b.level ?? null, b.text]), [
    ['heading', 1, 'Chapter One'], ['paragraph', null, 'It was a bright cold day.'], ['list', null, 'First item.'],
    ['table', null, 'Name | Line / Lincoln | Four score.'], ['heading', 2, 'A Section'], ['paragraph', null, 'Kept text.'],
  ]);
  assert.deepEqual(body[3].rows, [['Name', 'Line'], ['Lincoln', 'Four score.']]);
  assert.deepEqual(r.blocks.filter((b) => b.origin).map((b) => [b.origin, b.text]), [['header', 'Running Head'], ['footer', 'Page 1'], ['footnote', 'A note.']]);
  const s = summarize(r);
  assert.equal(s.blocks, 9);
  assert.equal(s.tables, 1);
  assert.equal(s.footnotes, 1);
  assert.equal(s.chars, r.blocks.reduce((n, b) => n + b.text.length, 0));
});

test('EXT-004: HWPX 섹션 순서·개요 제목·목록·표', async () => {
  const hwpx = makeHwpx([
    [{ h: 1, t: 'Part One' }, { p: 'First section text.' }],
    [{ li: 'A bullet.' }, { table: [['A', 'B']] }],
    [{ p: 'Third section.' }],
  ]);
  const r = await extractFile(fakeFile('a.hwpx', hwpx), opts);
  assert.deepEqual(r.blocks.map((b) => [b.type, b.level ?? null, b.text]), [
    ['heading', 1, 'Part One'], ['paragraph', null, 'First section text.'], ['list', null, 'A bullet.'], ['table', null, 'A | B'], ['paragraph', null, 'Third section.'],
  ]);
});

test('EXT-006: 표 포함/제외·머리글/각주 선택이 구조에 반영', async () => {
  const blocks = [
    { type: 'heading', level: 1, text: 'Title' }, { type: 'paragraph', text: 'One. Two.' },
    { type: 'table', text: 'A | B', rows: [['Cell one.', 'Cell two.']] },
    { type: 'paragraph', text: 'Head.', origin: 'header' }, { type: 'paragraph', text: 'Note.', origin: 'footnote' },
    { type: 'paragraph', text: '12', candidate: 'pagenum' },
  ];
  const def = structureBlocks(blocks);
  assert.deepEqual(def.paragraphs.map((p) => [p.block_type, p.sentences.length]), [['heading', 0], ['paragraph', 2], ['table', 2]]);
  assert.equal(def.sentenceCount, 4);
  const all = structureBlocks(blocks, { includeTables: false, includeHeaderFooter: true, includeFootnotes: true, removeCandidates: false });
  assert.deepEqual(all.paragraphs.map((p) => p.text), ['Title', 'One. Two.', 'Head.', 'Note.', '12']);
});

test('EXT-002: PDF 페이지 순서·쪽 번호·반복 머리글 후보·줄 잇기', async () => {
  const page = (n) => [
    [72, 770, 9, 'The Gettysburg Reader'],
    [72, 700, 18, `Chapter ${n}`],
    [72, 660, 12, 'Four score and seven years ago our fathers brought forth on this conti-'],
    [72, 646, 12, `nent a new nation, page ${n}.`],
    [90, 610, 12, 'Now we are engaged in a great civil war.'],
    [300, 30, 9, `- ${n} -`],
  ];
  const r = await extractFile(fakeFile('a.pdf', makePdf([page(1), page(2), page(3)])), opts);
  assert.equal(r.pages, 3);
  const body = r.blocks.filter((b) => !b.candidate);
  assert.deepEqual(body.slice(0, 3).map((b) => [b.type, b.text]), [
    ['heading', 'Chapter 1'],
    ['paragraph', 'Four score and seven years ago our fathers brought forth on this continent a new nation, page 1.'],
    ['paragraph', 'Now we are engaged in a great civil war.'],
  ]);
  assert.deepEqual(body.filter((b) => b.type === 'heading').map((b) => b.page), [1, 2, 3]);
  assert.deepEqual(r.blocks.filter((b) => b.candidate).map((b) => [b.candidate, b.page]),
    [['running', 1], ['pagenum', 1], ['running', 2], ['pagenum', 2], ['running', 3], ['pagenum', 3]]);
});

test('EXT-005: 이미지 PDF 판정·혼합 PDF 빈 페이지 목록', async () => {
  const text = [[72, 700, 12, 'Plenty of real text on this page to pass the threshold.']];
  const blank = [[72, 700, 12, 'x']];
  await rejects(extractFile(fakeFile('a.pdf', makePdf([blank, blank, blank, blank, text])), opts), 'E-EXT-002', 'imagePdf');
  const mixed = await extractFile(fakeFile('a.pdf', makePdf([text, blank, text, blank, text])), opts);
  assert.deepEqual(mixed.emptyPages, [2, 4]);
  assert.equal(IMAGE_PDF.ratio, 0.8);
});

test('pdfLayout: 같은 줄 조각 합치기·공백 삽입', () => {
  const lines = groupLines([
    { str: 'world.', x: 140, y: 100.5, w: 40, size: 12 }, { str: 'Hello', x: 100, y: 100, w: 30, size: 12 },
    { str: 'Next line', x: 100, y: 115, w: 50, size: 12 },
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['Hello world.', 'Next line']);
  const marks = markRunning([[{ text: '3', y: 780, x: 0, right: 0, size: 9 }]], [792]);
  assert.deepEqual(marks, [['pagenum']]);
  assert.equal(layoutPdf([[]]).blocks.length, 0);
});

test('DOC-007: 5-gram Jaccard — 5% 수정 사본은 유사, 무관 문서는 아님', () => {
  const words = Array.from({ length: 400 }, (_, i) => `w${i % 97}x${i}`);
  const a = words.join(' ');
  const edited = words.map((w, i) => (i % 100 === 0 ? 'changed' : w)).join(' ');
  assert.ok(jaccard(shingles(a), shingles(edited)) >= SIMILAR_THRESHOLD);
  const other = Array.from({ length: 400 }, (_, i) => `z${i}`).join(' ');
  assert.equal(jaccard(shingles(a), shingles(other)), 0);
});

test('TXT-007: 제목 스타일 없는 DOCX의 굵게·가운데 문단은 소제목 단서', async () => {
  const bold = (t) => ({ raw: `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>${t}</w:t></w:r></w:p>` });
  const center = (t) => ({ raw: `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>` });
  const body = 'It was a bright cold day in April, and the clocks were striking thirteen as the town woke up slowly.';
  const docx = makeDocx([center('A Short Story'), { p: body }, bold('What happened next'), { p: body }, bold('The end of it'), { p: body }]);
  const r = await extractFile(fakeFile('a.docx', docx), opts);
  assert.deepEqual(r.blocks.map((b) => !!b.emph), [true, false, true, false, true, false]);
  const s = structureBlocks(r.blocks);
  // 문장형이어도 굵게(+2)면 제목, 가운데 정렬 첫 줄도 제목
  assert.deepEqual(s.paragraphs.map((p) => p.block_type), ['heading', 'paragraph', 'heading', 'paragraph', 'heading', 'paragraph']);
});
