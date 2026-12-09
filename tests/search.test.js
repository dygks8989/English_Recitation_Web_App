import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchSentences } from '../src/document/search.js';

const S = ['The cat sat on the mat.', 'Concatenate THE strings.', "The cat's toy is here.", 'A  cat   sat quietly.'].map((text) => ({ text }));

test('기본: 대소문자 무시·부분 일치', () => {
  assert.deepEqual(searchSentences(S, 'the').map((x) => x.i), [0, 0, 1, 2]);
  assert.deepEqual(searchSentences(S, 'cat').map((x) => x.i), [0, 1, 2, 3]);
});

test('대소문자 구분', () => {
  assert.deepEqual(searchSentences(S, 'THE', { caseSensitive: true }).map((x) => [x.i, x.start]), [[1, 12]]);
});

test('완전 단어 일치: 단어 안쪽·아포스트로피 붙은 형태는 제외', () => {
  assert.deepEqual(searchSentences(S, 'cat', { wholeWord: true }).map((x) => x.i), [0, 3]);
  assert.deepEqual(searchSentences(S, 'the', { caseSensitive: true, wholeWord: true }).map((x) => x.i), [0]);
});

test('구문: 공백 수 무시, 범위 반환, 빈 검색어', () => {
  const r = searchSentences(S, 'cat sat');
  assert.deepEqual(r.map((x) => [x.i, S[x.i].text.slice(x.start, x.end)]), [[0, 'cat sat'], [3, 'cat   sat']]);
  assert.deepEqual(searchSentences(S, '   '), []);
  assert.deepEqual(searchSentences(S, 'mat.').length, 1);
  assert.deepEqual(searchSentences(S, '(cat').length, 0);
});

test('10,000문장 검색 1초 이내(SRS-VWR-008 ②, Node 기준 참고값)', () => {
  const big = Array.from({ length: 10000 }, (_, i) => ({ text: `Sentence number ${i} talks about the history of a nation.` }));
  const t0 = performance.now();
  const r = searchSentences(big, 'history', { wholeWord: true });
  assert.equal(r.length, 10000);
  assert.ok(performance.now() - t0 < 1000);
});
