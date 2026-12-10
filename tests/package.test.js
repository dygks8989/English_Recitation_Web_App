// 패키지 무결성 검사·ID 재부여(SRS-PKG-011~013). 내보내기·삭제·가져오기 왕복과 오류 주입은 스모크 시험(브라우저 IndexedDB·OPFS)이 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPackage, remapIds, idMap, packageFileName, PKG_CHECKS, PKG_DATA_STORES } from '../src/learning/package.js';
import { STORES as S, DB_VERSION } from '../src/data/db.js';

const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HASH = 'a'.repeat(64);

/** 올바른 패키지 표본. */
function sample() {
  const doc = U(1), pkg = U(2), p1 = U(3), s1 = U(4), s2 = U(5), c1 = U(6), st1 = U(7), q1 = U(8), a1 = U(9), f1 = U(10), h1 = U(11), w1 = U(12);
  const stores = Object.fromEntries(PKG_DATA_STORES.map((s) => [s, []]));
  Object.assign(stores, {
    [S.documents]: [{ id: doc, title: 'Gettysburg' }],
    [S.packages]: [{ id: pkg, document_id: doc, name: 'Gettysburg' }],
    [S.paragraphs]: [{ id: p1, document_id: doc }],
    [S.sentences]: [{ id: s1, document_id: doc, paragraph_id: p1, text: 'Four score.' }, { id: s2, document_id: doc, paragraph_id: p1, text: 'Now we are.' }],
    [S.contents]: [{ id: c1, package_id: pkg, name: '암송' }],
    [S.contentSentences]: [{ content_id: c1, sentence_id: s1, order_no: 0 }],
    [S.contentSteps]: [{ id: st1, content_id: c1 }],
    [S.stepSentences]: [{ step_id: st1, sentence_id: s1, order_no: 0 }],
    [S.quizzes]: [{ id: `${st1}:${s1}`, content_id: c1, step_id: st1, sentence_ids_json: [s1] }, { id: q1, content_id: c1, step_id: null, sentence_ids_json: [s2] }],
    [S.audio]: [{ id: a1, cache_key: 'k1', file_id: f1, sentence_id: s1, document_id: doc }],
    [S.fileMeta]: [{ id: f1, opfs_path: `audio/${f1}.wav` }],
  });
  const history = { stores: {
    [S.learningHistory]: [{ id: h1, content_id: c1, started_at: '2026-12-01T00:00:00Z' }],
    [S.writingAttempts]: [{ id: w1, history_id: h1, sentence_ids: [s1] }],
    [S.speechAttempts]: [],
    [S.quizResults]: [],
  } };
  const files = ['data.json', 'history.json', `audio/${f1}.wav`].map((path) => ({ path, size: 10, sha256: HASH }));
  const manifest = { format: 'rpkg', format_version: 1, app_version: '0.1.0', schema_version: DB_VERSION, created_at: '2026-12-09T00:00:00Z',
    package_id: pkg, include_audio: true, include_history: true, files };
  return {
    manifest, data: { package_id: pkg, stores }, history,
    names: ['manifest.json', ...files.map((f) => f.path)],
    hashes: new Map(files.map((f) => [f.path, { size: 10, sha256: HASH }])),
    ids: { doc, pkg, s1, s2, c1, st1, a1, f1, h1 },
  };
}

const failedAt = (r) => r.checks.find((c) => c.status === 'fail')?.id;

test('TC-PKG-013: 올바른 패키지는 5개 항목을 모두 통과한다', () => {
  const r = checkPackage(sample());
  assert.equal(r.ok, true);
  assert.deepEqual(r.checks.map((c) => [c.id, c.status]), PKG_CHECKS.map((id) => [id, 'pass']));
});

test('TC-PKG-013: 5개 검사 항목별 손상 표본을 모두 거부하고 보고서에 오류를 남긴다', () => {
  const cases = {
    structure: [
      (x) => { x.manifest = null; },
      (x) => { delete x.manifest.package_id; },
      (x) => { x.names.push('evil.bin'); }, // manifest에 없는 항목
      (x) => { x.names = x.names.filter((n) => n !== 'data.json'); },
      (x) => { x.manifest.files.push({ path: '../x', size: 1, sha256: HASH }); },
    ],
    version: [
      (x) => { x.manifest.format_version = 99; },
      (x) => { x.manifest.schema_version = DB_VERSION + 1; },
      (x) => { x.manifest.schema_version = 3; },
    ],
    hash: [
      (x) => { x.hashes.set('data.json', { size: 10, sha256: 'b'.repeat(64) }); },
      (x) => { x.hashes.set('history.json', { size: 11, sha256: HASH }); },
      (x) => { x.hashes.delete(x.manifest.files[2].path); }, // CRC 오류 등으로 읽지 못함
    ],
    schema: [
      (x) => { x.data = undefined; }, // JSON 파싱 실패
      (x) => { x.data.stores[S.sentences][0].text = 5; },
      (x) => { x.data.stores[S.packages].push({ ...x.data.stores[S.packages][0], id: U(99) }); },
      (x) => { delete x.data.stores[S.quizzes]; },
      (x) => { x.history.stores[S.learningHistory] = 'x'; },
      (x) => { x.data.stores[S.contents].push({ ...x.data.stores[S.contents][0] }); }, // ID 중복
    ],
    refs: [
      (x) => { x.data.stores[S.contentSentences][0].sentence_id = U(77); }, // 콘텐츠→문장
      (x) => { x.data.stores[S.sentences][1].document_id = U(77); }, // 문장→문서
      (x) => { x.data.stores[S.audio][0].sentence_id = U(77); }, // 음성→문장
      (x) => { x.data.stores[S.fileMeta][0].opfs_path = 'audio/none.wav'; }, // 음성 파일 없음
      (x) => { x.data.stores[S.packages][0].document_id = U(77); },
      (x) => { x.history.stores[S.writingAttempts][0].history_id = U(77); },
    ],
  };
  for (const [id, list] of Object.entries(cases)) {
    for (const [i, damage] of list.entries()) {
      const x = sample();
      damage(x);
      const r = checkPackage(x);
      assert.equal(r.ok, false, `${id} #${i}`);
      assert.equal(failedAt(r), id, `${id} #${i}`);
      const c = r.checks.find((k) => k.id === id);
      assert.ok(c.errors.length > 0 && c.errors.every((e) => e.key.startsWith('pkg.chk.')), `${id} #${i}`);
      // 실패 뒤 항목은 건너뛴다.
      const after = r.checks.slice(PKG_CHECKS.indexOf(id) + 1);
      assert.ok(after.every((k) => k.status === 'skip'));
    }
  }
});

test('TC-PKG-012: 새 패키지로 가져오기 — 모든 ID와 참조를 새로 매긴다(빈칸 문항·파일 경로 포함)', () => {
  const x = sample();
  let n = 100;
  const map = idMap([x.data.stores, x.history.stores], () => U(n++));
  const st = remapIds(x.data.stores, map);
  const hs = remapIds(x.history.stores, map);
  const { ids } = x;
  const nw = (id) => map.get(id);
  assert.equal(st[S.documents][0].id, nw(ids.doc));
  assert.equal(st[S.packages][0].document_id, nw(ids.doc));
  assert.equal(st[S.sentences][0].paragraph_id, map.get(x.data.stores[S.paragraphs][0].id));
  assert.deepEqual(st[S.contentSentences][0], { content_id: nw(ids.c1), sentence_id: nw(ids.s1), order_no: 0 });
  assert.equal(st[S.quizzes][0].id, `${nw(ids.st1)}:${nw(ids.s1)}`);
  assert.equal(st[S.fileMeta][0].opfs_path, `audio/${nw(ids.f1)}.wav`);
  assert.equal(st[S.audio][0].file_id, nw(ids.f1));
  assert.equal(hs[S.writingAttempts][0].history_id, nw(ids.h1));
  assert.deepEqual(hs[S.writingAttempts][0].sentence_ids, [nw(ids.s1)]);
  // 바뀐 결과도 무결성 검사를 통과한다(새 ID 기준 참조가 맞다).
  const r = checkPackage({ ...x, data: { package_id: st[S.packages][0].id, stores: st }, history: { stores: hs },
    manifest: { ...x.manifest, package_id: st[S.packages][0].id, files: x.manifest.files.map((f) => (f.path.startsWith('audio/') ? { ...f, path: `audio/${nw(ids.f1)}.wav` } : f)) },
    names: x.names.map((p) => (p.startsWith('audio/') ? `audio/${nw(ids.f1)}.wav` : p)),
    hashes: new Map([...x.hashes].map(([p, v]) => [p.startsWith('audio/') ? `audio/${nw(ids.f1)}.wav` : p, v])) });
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  // 원문 텍스트·짧은 값은 바꾸지 않는다.
  assert.equal(st[S.sentences][0].text, 'Four score.');
  assert.equal(remapIds('k1', map), 'k1');
});

test('TC-PKG-011: 내보내기 파일 이름', () => {
  assert.equal(packageFileName('a/b:c', new Date(2026, 11, 9)), 'a_b_c-20261209.rpkg');
  assert.equal(packageFileName('', new Date(2026, 0, 2)), 'package-20260102.rpkg');
});

test('TC-VWR-012: 패키지의 하이라이트·메모 — 이전 패키지(저장소 없음)는 통과, 없는 문장을 가리키면 참조 오류', () => {
  const old = sample();
  delete old.data.stores[S.sentenceNotes];
  assert.equal(checkPackage(old).ok, true);
  const ok = sample();
  ok.data.stores[S.sentenceNotes] = [{ sentence_id: ok.ids.s1, document_id: ok.ids.doc, color: 'yellow', note: 'n' }];
  assert.equal(checkPackage(ok).ok, true);
  const bad = sample();
  bad.data.stores[S.sentenceNotes] = [{ sentence_id: U(88), document_id: bad.ids.doc, color: 'yellow', note: '' }];
  assert.equal(failedAt(checkPackage(bad)), 'refs');
});
