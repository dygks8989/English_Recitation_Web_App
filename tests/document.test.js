import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitSentences, ABBREVIATIONS } from '../src/document/segment.js';
import { normalizeWhitespace, splitParagraphs, joinBlockLines } from '../src/document/normalize.js';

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
