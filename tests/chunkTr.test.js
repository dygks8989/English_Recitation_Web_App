import test from 'node:test';
import assert from 'node:assert/strict';
import { refineChunkTranslations, toPlainStyle, asQuoted } from '../src/words/chunkTr.js';

test('끊어 읽기 해석: 문체 통일·인용절 ~다고·종속절 마침표·2인칭을 문장 전체 해석에 맞춘다', () => {
  const chunks = ['They will put you out of the synagogue;', 'in fact, the time is coming', 'when anyone who kills you will think', 'they are offering a service to God.'];
  const kos = ['그들은 당신을 회당에서 쫓아낼 것입니다.', '사실, 때가 오고 있습니다', '당신을 죽이는 사람은 누구나 생각할 때.', '그들은 하나님께 봉사하고 있습니다.'];
  assert.deepEqual(refineChunkTranslations(chunks, kos, '그들이 너희를 회당에서 쫓아낼 것이다.'), [
    '그들은 너희를 회당에서 쫓아낼 것이다.',
    '사실, 때가 오고 있다',
    '너희를 죽이는 사람은 누구나 생각할 때',
    '그들은 하나님께 봉사하고 있다고',
  ]);
  // 빈 번역은 그대로 비워 둔다
  assert.deepEqual(refineChunkTranslations(['a b', 'c d'], ['', '좋습니다']), ['', '좋다']);
});

test('해라체 변환·인용 꼴', () => {
  const cases = { '먹습니다.': '먹는다.', '좋습니다': '좋다', '했습니다.': '했다.', '합니다': '한다', '갑니다.': '간다.', '큽니다': '크다', '아닙니다': '아니다', '것입니다.': '것이다.', '있어요': '있다', '정말입니까?': '정말입니까?' };
  for (const [a, b] of Object.entries(cases)) assert.equal(toPlainStyle(a), b, a);
  assert.equal(asQuoted('봉사하고 있습니다.'), '봉사하고 있다고');
  assert.equal(asQuoted('그의 것입니다'), '그의 것이라고');
});
