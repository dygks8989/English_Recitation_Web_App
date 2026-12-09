import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAudioInventory, audioKind } from '../src/audio/manage.js';
import { textHash } from '../src/audio/tts/cache.js';

const doc = { id: 'd1', title: 'Doc' };
const sents = [
  { id: 's1', document_id: 'd1', text: 'First one.', order_no: 0 },
  { id: 's2', document_id: 'd1', text: 'Second one, edited.', order_no: 1 },
  { id: 'sx', document_id: 'd1', text: 'Gone.', order_no: 2, deleted_at: '2026-01-01' },
  { id: 's3', document_id: 'd1', text: 'Third.', order_no: 3 },
];
const rec = async (id, o) => ({ id, voice: 'piper-en_US-ljspeech-medium', format: 'wav', size: 1000, created_at: '2026-12-01T00:00:00Z', document_id: null, sentence_id: null, ...o });

test('TC-MP3-007: 문서별 묶음·용량 합계·종류', async () => {
  const records = [
    await rec('a', { sentence_id: 's1', text_hash: await textHash('First one.'), size: 1500 }),
    await rec('b', { sentence_id: 's1', format: 'mp3', document_id: 'd1', text_hash: await textHash('First one.'), size: 700 }),
    await rec('c', { sentence_ids: ['s1', 's3'], format: 'mp3', document_id: 'd1', text_hash: await textHash('First one. Third.'), size: 3000 }),
    await rec('w', { text_hash: await textHash('hello'), size: 300 }), // 사전 발음 등 문장 없는 음성
  ];
  const groups = await buildAudioInventory(records, [doc], sents);
  assert.equal(groups.length, 2);
  const [g, other] = groups;
  assert.equal(g.documentId, 'd1');
  assert.equal(g.title, 'Doc');
  assert.equal(g.count, 3);
  assert.equal(g.size, 1500 + 700 + 3000);
  assert.deepEqual(g.items.map((i) => [i.id, i.kind, i.seq, i.seqTo]), [['a', 'wav', 1, null], ['b', 'mp3', 1, null], ['c', 'range', 1, 3]]);
  assert.equal(g.staleCount, 0);
  assert.equal(other.documentId, null);
  assert.equal(other.items[0].stale, false);
  assert.equal(audioKind({ format: 'mp3' }), 'mp3');
});

test('TC-TXT-011 ③: 수정·삭제된 문장의 음성은 오래된 음성', async () => {
  const records = [
    await rec('old', { sentence_id: 's2', text_hash: await textHash('Second one.'), size: 400 }), // 수정 전 원문
    await rec('new', { sentence_id: 's2', text_hash: await textHash('Second  one, edited. '), size: 500 }), // 정규화 후 같음
    await rec('del', { sentence_id: 'sx', document_id: 'd1', text_hash: await textHash('Gone.'), size: 100 }),
    await rec('rng', { sentence_ids: ['s2', 's3'], format: 'mp3', document_id: 'd1', text_hash: await textHash('Second one. Third.'), size: 900 }),
  ];
  const [g] = await buildAudioInventory(records, [doc], sents);
  const stale = Object.fromEntries(g.items.map((i) => [i.id, i.stale]));
  assert.deepEqual(stale, { old: true, new: false, del: true, rng: true });
  assert.equal(g.staleCount, 3);
  assert.equal(g.staleSize, 1400);
  assert.equal(g.items.find((i) => i.id === 'del').seq, null);
});

test('TC-MP3-007: 삭제된 문서의 음성은 제목 없이 묶인다', async () => {
  const records = [await rec('z', { sentence_id: 'q', document_id: 'gone-doc', text_hash: 'x' })];
  const [g] = await buildAudioInventory(records, [], []);
  assert.equal(g.documentId, 'gone-doc');
  assert.equal(g.title, null);
  assert.equal(g.items[0].stale, true);
});
