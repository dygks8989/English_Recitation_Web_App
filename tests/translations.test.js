import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickTranslation, buildTranslationText, buildPlainText } from '../src/document/translations.js';

const label = (c) => [c.number, c.title].filter(Boolean).join(' ');

test('VWR-011: 내 번역 우선, 저장 기계 번역은 원문·보낸 글이 같을 때만', () => {
  const m = { sentence_id: 'a', document_id: 'd', user_text: null, machine_text: '안녕', machine_for: 'Hi.', machine_src: 'Hi.', provider: 'mymemory', updated_at: '' };
  assert.deepEqual(pickTranslation(m, 'Hi.', 'Hi.'), { text: '안녕', source: 'machine', provider: 'mymemory' });
  assert.equal(pickTranslation(m, 'Hello.', 'Hello.'), null, '문장을 고치면 새로 번역');
  assert.equal(pickTranslation(m, 'Hi.', 'Hi 보혜사.'), null, '내 사전 뜻이 바뀌면 새로 번역');
  assert.deepEqual(pickTranslation(m, 'Hi.'), { text: '안녕', source: 'machine', provider: 'mymemory' }, '보낸 글을 모르면 원문만 비교');
  assert.deepEqual(pickTranslation({ ...m, user_text: '반가워' }, 'Changed.', 'x'), { text: '반가워', source: 'user', provider: null });
  assert.equal(pickTranslation(undefined, 'Hi.'), null);
});

test('VWR-019·020: 번역본(번역 없는 문장은 영어 그대로)·전체 본문', () => {
  const items = [
    { kind: 'chapter', id: 'c', number: '1', title: 'Intro' },
    { kind: 'para', id: 'p1', sentences: [{ id: 'a', text: 'Hi.' }, { id: 'b', text: 'Bye.' }] },
    { kind: 'para', id: 'p2', sentences: [{ id: 'x', text: 'Go.' }] },
  ];
  const map = new Map([
    ['a', { sentence_id: 'a', document_id: 'd', user_text: '안녕.', machine_text: null, machine_for: null, machine_src: null, provider: null, updated_at: '' }],
    ['x', { sentence_id: 'x', document_id: 'd', user_text: null, machine_text: '가.', machine_for: 'Go.', machine_src: 'Go.', provider: 'browser', updated_at: '' }],
  ]);
  assert.deepEqual(buildTranslationText(items, map, label), { text: '1 Intro\n\n안녕. Bye.\n\n가.', translated: 2, total: 3 });
  assert.equal(buildPlainText(items, label), '1 Intro\n\nHi. Bye.\n\nGo.');
});
