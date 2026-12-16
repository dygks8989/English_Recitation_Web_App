import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readRate, isFinished } from '../src/document/reading.js';
import { buildReadRecord } from '../src/learning/readTime.js';
import { dailyRows } from '../src/learning/stats.js';
import { packageSeconds } from '../src/learning/packageStats.js';

test('VWR-016: 독해율 = 책갈피 앞 문장 비율, 마지막 문장 뒤 = 완독', () => {
  const order = ['a', 'b', 'c', 'd'];
  assert.equal(readRate(null, order), 0);
  assert.equal(readRate({ sentence_id: 'a', where: 'before' }, order), 0);
  assert.equal(readRate({ sentence_id: 'b', where: 'after' }, order), 50);
  assert.equal(readRate({ sentence_id: 'd', where: 'before' }, order), 75);
  assert.equal(readRate({ sentence_id: 'd', where: 'after' }, order), 100);
  assert.equal(readRate({ sentence_id: 'zz', where: 'after' }, order), 0);
  assert.equal(isFinished({ sentence_id: 'd', where: 'after' }, order), true);
  assert.equal(isFinished({ sentence_id: 'd', where: 'before' }, order), false);
});

test('STA-012: 읽은 시간은 패키지 학습 시간·일별 학습 시간에 들어간다', () => {
  const r = buildReadRecord({ packageId: 'P', documentId: 'D', name: 'Doc', startedAt: '2026-01-02T03:00:00Z', endedAt: '2026-01-02T03:05:00Z', seconds: 300 });
  assert.equal(r.method, 'read');
  assert.equal(packageSeconds([r], 'P', new Set()), 300);
  const rows = [...dailyRows({ history: [r], attempts: [], wordResults: [] }).values()];
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].method, rows[0].seconds, rows[0].sessions], ['read', 300, 1]);
});
