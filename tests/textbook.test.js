// 교재형 DOCX(제목 스타일 없음)·PDF의 장·소제목 인식(SRS-TXT-007/008, v0.34.0 교재 점검).
// 실제 교재 형식: 굵은 소제목, Unit/Lesson 번호, 계층 번호(1.1), 질문형 소제목, 글자 크기 제목, 쪽 머리글·번호, 대화문, 시.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDocx, makePdf, fakeFile } from './helpers/fixtures.js';
import { extractFile } from '../src/document/extract/index.js';
import { structureBlocks } from '../src/document/index.js';
const opts = { maxBytes: 50 * 2 ** 20 };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const B = (t, center) => ({ raw: `<w:p><w:pPr>${center ? '<w:jc w:val="center"/>' : ''}</w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>` });
const P = (p) => ({ p });
const L1 = 'Mina wakes up at seven o\'clock every morning. She eats breakfast with her family and then walks to the bus stop near her apartment. The ride to school takes about twenty minutes, and she usually reads a book on the way.';
const L2 = 'After school, Mina goes to the library with her friends. They study together for an hour before going home. In the evening she helps her mother cook dinner and talks about her day.';
const L3 = 'Water on the surface of oceans, rivers, and lakes is heated by the sun. As it warms, some of the water turns into vapor and rises into the air. This process is called evaporation, and it moves a huge amount of water every day.';
const L4 = 'When water vapor rises high into the sky, it cools down and changes back into tiny drops of liquid. These drops gather around dust particles and form clouds. Scientists call this step condensation.';
const DOCS = {
  'docx-bold-esl': { kind: 'docx', body: [
    B('English Reading Practice', true), P('A Workbook for Middle School Students'),
    B('Unit 1  Daily Life'), B('Warm-Up'), P('Think about your own morning. What do you do first after you wake up? Talk with a partner.'),
    B('Reading'), P(L1), P(L2),
    B('Vocabulary'), { li: 'routine – a usual way of doing things' }, { li: 'apartment – a set of rooms for living' },
    B('Comprehension Questions'), P('1. What time does Mina wake up?'), P('2. How does she get to school?'), P('3. What does she do after school?'),
    B('Unit 2  At School'), B('Warm-Up'), P('What is your favorite subject? Why do you like it? Share your answer with the class.'),
    B('Reading'), P(L2), P(L1),
    B('Grammar Focus: Simple Present'), P('We use the simple present to talk about habits and routines. Add -s or -es to the verb when the subject is he, she, or it.'),
    B('Writing'), P('Write five sentences about your daily routine. Use the simple present and at least three new words from this unit.'),
  ]},
  'docx-plain-science': { kind: 'docx', body: [
    P('Earth Science Reader'), P(''),
    P('Lesson 1: The Water Cycle'), P('1.1 Evaporation'), P(L3), P(L4),
    P('1.2 Condensation'), P(L4), P(L3),
    P('Key Terms'), P('Evaporation: the change from liquid water to water vapor.'), P('Condensation: the change from water vapor to liquid water.'),
    P('Review Questions'), P('1. What causes evaporation?'), P('2. Where do clouds come from?'),
    P('Lesson 2: Weather and Climate'), P('2.1 What Is Weather?'), P(L3), P('2.2 What Is Climate?'), P(L4), P(L3),
    P('Summary'), P('Water moves between the surface and the air through evaporation and condensation. Weather changes daily, while climate describes long-term patterns.'),
  ]},
};
// PDF: 줄 감싸기 + 쪽 넘김 + 머리글·쪽 번호
/** PDF 쪽: 줄 감싸기·쪽 넘김·쪽 번호(머리글은 선택). */
function pdfPages(items, { header = 'English Reader', size = 11 } = {}) {
  const pages = []; let lines = []; let y = 720; let pn = 1;
  const flush = () => { if (header) lines.push([72, 760, 9, header]); lines.push([300, 40, 9, String(pn++)]); pages.push(lines); lines = []; y = 720; };
  for (const it of items) {
    const sz = it.size || size; const words = it.t.split(' '); let line = '';
    const max = Math.floor(470 / (sz * 0.5));
    const out = []; for (const w of words) { if (line && (line + ' ' + w).length > max) { out.push(line); line = w; } else line = line ? line + ' ' + w : w; } if (line) out.push(line);
    if (it.gap) y -= it.gap;
    for (const [k, l] of out.entries()) { if (y < 80) flush(); lines.push([it.indent && k === 0 ? 90 : 72, y, sz, l]); y -= sz * 1.35; }
    y -= it.after ?? 4;
    if (it.br) flush();
  }
  if (lines.length) flush();
  return pages;
}
DOCS['pdf-textbook'] = { kind: 'pdf', items: [
  { t: 'Reading for Meaning', size: 22, after: 10 }, { t: 'An Introductory English Course', size: 13, br: true },
  { t: 'Chapter 1 Getting Started', size: 16, after: 8 }, { t: '1.1 Why Reading Matters', gap: 6 }, { t: L1, indent: true }, { t: L2, indent: true },
  { t: '1.2 How to Use This Book', gap: 6 }, { t: L3, indent: true }, { t: L4, indent: true }, { t: L1, indent: true },
  { t: 'Exercises', gap: 6 }, { t: '1. Explain why reading matters in your own words.' }, { t: '2. List two ways to use this book.', br: true },
  { t: 'Chapter 2 Reading Strategies', size: 16, after: 8 }, { t: '2.1 Skimming', gap: 6 }, { t: L2, indent: true }, { t: L3, indent: true },
  { t: '2.2 Scanning', gap: 6 }, { t: L4, indent: true }, { t: L1, indent: true }, { t: L2, indent: true }, { t: L3, indent: true },
]};
DOCS['pdf-dialogue'] = { kind: 'pdf', items: [
  { t: 'UNIT 1', size: 18, after: 2 }, { t: 'Meeting People', size: 14, after: 10 },
  { t: 'Dialogue', size: 12, gap: 4 }, { t: 'A: Hello, my name is Tom. What is your name?' }, { t: 'B: Hi Tom, I am Sara. Nice to meet you.' }, { t: 'A: Nice to meet you too. Where are you from?' }, { t: 'B: I am from Canada. How about you?' },
  { t: 'Practice', size: 12, gap: 8 }, { t: 'Work with a partner. Introduce yourself and ask where your partner is from. Then change roles and practice again.' },
  { t: 'Useful Expressions', size: 12, gap: 8 }, { t: 'Nice to meet you.' }, { t: 'Where are you from?' }, { t: 'What do you do?', br: true },
  { t: 'UNIT 2', size: 18, after: 2 }, { t: 'Around Town', size: 14, after: 10 },
  { t: 'Dialogue', size: 12, gap: 4 }, { t: 'A: Excuse me, where is the post office?' }, { t: 'B: Go straight and turn left at the bank.' }, { t: 'A: Thank you very much.' },
  { t: 'Practice', size: 12, gap: 8 }, { t: L1 }, { t: L2 },
]};
DOCS['pdf-poem'] = { kind: 'pdf', items: [
  { t: 'The Road Not Taken', size: 14, after: 10 },
  { t: 'Two roads diverged in a yellow wood', after: 0 }, { t: 'And sorry I could not travel both', after: 0 }, { t: 'And be one traveler, long I stood', after: 0 }, { t: 'And looked down one as far as I could', after: 0 }, { t: 'To where it bent in the undergrowth;', after: 10 },
  { t: 'Then took the other, as just as fair', after: 0 }, { t: 'And having perhaps the better claim', after: 0 }, { t: 'Because it was grassy and wanted wear', after: 10 },
]};
DOCS['pdf-novel'] = { kind: 'pdf', items: [
  { t: 'CHAPTER I', size: 11, gap: 20, after: 8 }, { t: 'The Old House', after: 10 }, { t: L1, indent: true }, { t: L2, indent: true }, { t: 'He waited', indent: true }, { t: L3, indent: true }, { t: L4, indent: true }, { t: L1, indent: true, br: true },
  { t: 'CHAPTER II', gap: 20, after: 8 }, { t: 'A Long Night', after: 10 }, { t: L2, indent: true }, { t: L3, indent: true }, { t: L4, indent: true },
]};

const EXPECT = {
  'docx-bold-esl': ['2 English Reading Practice', '3 A Workbook for Middle School Students', '1 Unit 1 Daily Life', '2 Warm-Up', '2 Reading', '2 Vocabulary', '2 Comprehension Questions',
    '1 Unit 2 At School', '2 Warm-Up', '2 Reading', '2 Grammar Focus: Simple Present', '2 Writing'],
  'docx-plain-science': ['3 Earth Science Reader', '1 Lesson 1 The Water Cycle', '2 1.1 Evaporation', '2 1.2 Condensation', '3 Key Terms', '3 Review Questions',
    '1 Lesson 2 Weather and Climate', '2 2.1 What Is Weather?', '2 2.2 What Is Climate?', '3 Summary'],
  'pdf-textbook': ['1 Reading for Meaning', '3 An Introductory English Course', '2 Chapter 1 Getting Started', '3 1.1 Why Reading Matters', '3 1.2 How to Use This Book', '3 Exercises',
    '2 Chapter 2 Reading Strategies', '3 2.1 Skimming', '3 2.2 Scanning'],
  'pdf-dialogue': ['1 UNIT 1 Meeting People', '2 Dialogue', '2 Practice', '2 Useful Expressions', '1 UNIT 2 Around Town', '2 Dialogue', '2 Practice'],
  'pdf-poem': ['1 The Road Not Taken'],
};

for (const [name, expect] of Object.entries(EXPECT)) {
  test(`교재 제목 인식: ${name}`, async () => {
    const d = DOCS[name];
    const bytes = d.kind === 'docx' ? makeDocx(d.body) : makePdf(pdfPages(d.items, { header: '' }));
    const x = await extractFile(fakeFile(`${name}.${d.kind}`, bytes), opts);
    const s = structureBlocks(x.blocks);
    const got = s.paragraphs.filter((p) => p.block_type === 'heading').map((p) => `${p.level} ${[p.number, p.text].filter(Boolean).join(' ')}`);
    assert.deepEqual(got, expect);
    if (name === 'pdf-poem') assert.equal(s.paragraphs.filter((p) => p.block_type === 'paragraph').length, 2, '시 연은 줄마다 끊지 않는다');
    if (name === 'docx-plain-science') assert.ok(s.paragraphs.some((p) => p.text === '1. What causes evaporation?'), '목록 질문은 본문');
  });
}
