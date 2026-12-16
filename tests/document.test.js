import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitSentences, ABBREVIATIONS } from '../src/document/segment.js';
import { normalizeWhitespace, splitParagraphs, joinBlockLines, fixPunctSpacing } from '../src/document/normalize.js';

test('TXT-004: 기본 문장 분리', () => {
  assert.deepEqual(splitSentences('Four score and seven years ago. We are met here! Is it true? Yes.'),
    ['Four score and seven years ago.', 'We are met here!', 'Is it true?', 'Yes.']);
});

test('TXT-004: 약어·이니셜·소수점은 분리하지 않는다', () => {
  assert.deepEqual(splitSentences('Mr. Smith met Dr. Jones at 3.5 p.m. on Monday. They talked.'),
    ['Mr. Smith met Dr. Jones at 3.5 p.m. on Monday.', 'They talked.']);
  assert.deepEqual(splitSentences('J. K. Rowling wrote it. It sold well.'), ['J. K. Rowling wrote it.', 'It sold well.']);
  assert.deepEqual(splitSentences('Use tools, e.g. hammers. Then rest.'), ['Use tools, e.g. hammers.', 'Then rest.']);
  assert.deepEqual(splitSentences('He moved to the U.S. in 1990.'), ['He moved to the U.S. in 1990.']);
});

test('TXT-004: 닫는 따옴표·괄호 포함, 인용문 내부 부호', () => {
  assert.deepEqual(splitSentences('"Stop!" he said. "Why?" she asked.'), ['"Stop!" he said.', '"Why?" she asked.']);
  assert.deepEqual(splitSentences('It ended (finally.) Then we left.'), ['It ended (finally.)', 'Then we left.']);
  assert.deepEqual(splitSentences('“Go now.” He went.'), ['“Go now.”', 'He went.']);
});

test('TXT-004: 생략부호', () => {
  assert.deepEqual(splitSentences('Well... maybe not. Wait... What?'), ['Well... maybe not.', 'Wait...', 'What?']);
});

test('TXT-004: 약어 사전 100개 이상', () => {
  assert.ok(ABBREVIATIONS.size >= 100, `size=${ABBREVIATIONS.size}`);
});

test('TXT-001: 공백 정리', () => {
  const s = normalizeWhitespace('a b　c​d  \t e \n  f  ');
  assert.equal(s, 'a b cd e\nf');
  assert.equal(normalizeWhitespace('a  b', { collapseSpaces: false }), 'a  b');
});

test('TXT-002/003: 줄바꿈 병합, 하이픈 복원, 빈 줄 문단 경계', () => {
  assert.equal(joinBlockLines(['This is a sen-', 'tence that wraps', 'across lines.']), 'This is a sentence that wraps across lines.');
  assert.deepEqual(splitParagraphs('First line\ncontinues.\n\nSecond para.\n\n\n\nThird.'), ['First line continues.', 'Second para.', 'Third.']);
});

test('TXT-005: "Chapter 1. 제목"처럼 번호 뒤 마침표가 있는 장 제목도 장으로 인식한다', async () => {
  const { structureText } = await import('../src/document/index.js');
  const r = structureText('Chapter 1. The Little Prince\n\nOnce when I was six. I saw it.\n\nChapter 2. The Pilot\n\nSo I lived.');
  const heads = r.paragraphs.filter((p) => p.block_type === 'heading').map((p) => [p.number, p.text]);
  assert.deepEqual(heads, [['Chapter 1', 'The Little Prince'], ['Chapter 2', 'The Pilot']]);
  assert.equal(r.sentenceCount, 3);
});

test('TXT-015: 구조 편집 입력의 문장부호 뒤 띄어쓰기 자동 보정(숫자·약어·말줄임·주소는 그대로)', () => {
  const cases = [
    ['Hello,world.It was fine!Really?Yes', 'Hello, world. It was fine! Really? Yes'],
    ['He said:go now;then stop.', 'He said: go now; then stop.'],
    ['It costs 1,000 dollars at 10:30 or 3.14 each.', 'It costs 1,000 dollars at 10:30 or 3.14 each.'],
    ['The U.S.A. is big.Wait...what?', 'The U.S.A. is big. Wait...what?'],
    ['Use e.g. this file.txt from www.site.com today.', 'Use e.g. this file.txt from www.site.com today.'],
    ['"Stop."She left.', '"Stop." She left.'],
    ['word , next . End ! Go ?', 'word, next. End! Go?'],
    ['See https://example.com/a,b or me@mail.com,ok', 'See https://example.com/a,b or me@mail.com,ok'],
    ['Mr.Smith arrived.', 'Mr. Smith arrived.'],
    ['line one.\nLine two,ok', 'line one.\nLine two, ok'],
  ];
  for (const [a, b] of cases) assert.equal(fixPunctSpacing(a), b, a);
  // 보정 후에는 문장이 제대로 나뉜다
  assert.deepEqual(splitSentences(fixPunctSpacing('It rained.We stayed home.')), ['It rained.', 'We stayed home.']);
});
