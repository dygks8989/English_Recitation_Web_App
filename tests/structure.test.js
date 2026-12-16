import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectHeadings, matchPattern, looksLikeTitle, normalizeLevels } from '../src/document/headings.js';
import * as S from '../src/document/structure.js';
import { structureText } from '../src/document/index.js';

const lv = (texts, opt) => detectHeadings(texts, opt).headings.map((h) => h && [h.level, h.number, h.title]);

test('TXT-008: 7개 패턴 인식', () => {
  assert.deepEqual(matchPattern('Chapter 3: The Battle'), { kind: 'chapter', number: 'Chapter 3', title: 'The Battle' });
  assert.deepEqual(matchPattern('PART ONE'), { kind: 'part', number: 'PART ONE', title: '' });
  assert.equal(matchPattern('Section 2.1 Methods').kind, 'section');
  assert.deepEqual(matchPattern('제2장 전쟁과 평화'), { kind: 'jang', number: '제2장', title: '전쟁과 평화' });
  assert.equal(matchPattern('IV. Results').kind, 'roman');
  assert.equal(matchPattern('1. Introduction').kind, 'num1');
  assert.equal(matchPattern('1.2 Background').kind, 'num2');
  assert.equal(matchPattern('1.2.3 Details').kind, 'num3');
  const { verses } = detectHeadings(['3:16 For God so loved the world.', '3:17 For God sent not his Son.', '4:1 When therefore the Lord knew.']);
  assert.deepEqual(verses, [{ chapter: '3', number: '3:16' }, { chapter: '3', number: '3:17' }, { chapter: '4', number: '4:1' }]);
});

test('TXT-008: 번호 목록 문장·시각 표기는 제목이 아니다', () => {
  assert.equal(matchPattern('1. Read the text aloud.'), null);
  assert.equal(matchPattern('Chapter 3 was the longest chapter in the book, and everyone knew it.'), null);
  assert.deepEqual(detectHeadings(['We met at 10:30 today.', 'Fine.']).verses, [null, null]);
});

test('TXT-008: 레벨은 위계 순위(최대 3단계)', () => {
  assert.deepEqual(lv(['Part I', 'Chapter 1', 'Body text goes here.', '1.1 Origins', 'More body.', '1.1.1 Deep', 'Chapter 2']),
    [[1, 'Part I', ''], [2, 'Chapter 1', ''], null, [3, '1.1', 'Origins'], null, [3, '1.1.1', 'Deep'], [2, 'Chapter 2', '']]);
  assert.deepEqual([...normalizeLevels([2, 4, 2, 6])], [[2, 1], [4, 2], [6, 3]]);
});

test('TXT-007: 텍스트 특징 제목(대문자·단어 첫 글자 대문자, 종결부호 없음)', () => {
  assert.ok(looksLikeTitle('THE GETTYSBURG ADDRESS'));
  assert.ok(looksLikeTitle('A Speech at the Dedication of the Cemetery'));
  assert.ok(!looksLikeTitle('Four score and seven years ago.'));
  assert.ok(!looksLikeTitle('this is lower case'));
  assert.deepEqual(lv(['The Gettysburg Address', 'Four score and seven years ago our fathers brought forth.'], { useTitleHeuristic: true }),
    [[1, '', 'The Gettysburg Address'], null]);
  assert.deepEqual(lv(['The Gettysburg Address', 'Body.']), [null, null]);
});

test('structureText: 제목 문단은 문장 없이 제목, 장:절은 장·절 제목을 넣는다', () => {
  const s = structureText('Chapter 1\n\nIt was a bright cold day. Clocks struck.\n\nChapter 2\n\nThe end.');
  assert.deepEqual(s.paragraphs.map((p) => [p.block_type, p.number || '', p.sentences.length]), [['heading', 'Chapter 1', 0], ['paragraph', '', 2], ['heading', 'Chapter 2', 0], ['paragraph', '', 1]]);
  assert.equal(s.paragraphCount, 2);
  const v = structureText('3:16 For God so loved the world.\n\n3:17 For God sent his Son.\n\n4:1 When the Lord knew.');
  assert.deepEqual(v.paragraphs.filter((p) => p.block_type === 'heading').map((p) => [p.level, p.number]), [[1, '3'], [2, '3:16'], [2, '3:17'], [1, '4'], [2, '4:1']]);
});

/** 시험용 모델: [장(레벨), 문단(문장들)] */
function model() {
  const m = S.fromStructure('doc', [
    { block_type: 'paragraph', text: '', sentences: ['Intro one.', 'Intro two.'] },
    { block_type: 'heading', level: 1, number: 'Chapter 1', text: 'Start', sentences: [] },
    { block_type: 'paragraph', text: '', sentences: ['A one.', 'A two.', 'A three.'] },
    { block_type: 'heading', level: 2, number: '1.1', text: 'Sub', sentences: [] },
    { block_type: 'paragraph', text: '', sentences: ['B one.'] },
    { block_type: 'heading', level: 1, number: 'Chapter 2', text: 'Next', sentences: [] },
    { block_type: 'paragraph', text: '', sentences: ['C one.', 'C two.'] },
  ]);
  return m;
}
const texts = (m) => S.liveSentences(m).map((x) => x.s.text);
const ids = (m) => S.liveSentences(m).map((x) => x.s.id);
const recordsOk = (r) => {
  const orders = r.sentences.filter((s) => !s.deleted_at).map((s) => s.order_no);
  assert.deepEqual(orders, orders.map((_, i) => i), '문장 순서 값 0..n-1');
  assert.deepEqual(r.paragraphs.map((p) => p.order_no), r.paragraphs.map((_, i) => i), '문단 순서 값');
  assert.equal(new Set(r.sentences.map((s) => s.order_no)).size, r.sentences.length, '중복 없음');
};

test('toRecords: 부모·형제 순서·문단 소속', () => {
  const r = S.toRecords(model());
  const [c1, c11, c2] = r.chapters;
  assert.deepEqual(r.chapters.map((c) => [c.level, c.parent_chapter_id, c.order_no]), [[1, null, 0], [2, c1.id, 0], [1, null, 1]]);
  assert.deepEqual(r.paragraphs.map((p) => p.parent_id), [null, c1.id, c11.id, c2.id]);
  recordsOk(r);
  const back = S.fromRecords('doc', r);
  assert.deepEqual(S.toRecords(back), r, '저장 후 다시 읽으면 구조 100% 일치');
  const tree = S.chapterTree(back);
  assert.deepEqual(tree.map((n) => [n.label, n.children.length]), [['Chapter 1 Start', 1], ['Chapter 2 Next', 0]]);
  assert.equal(tree[0].firstSentence, r.sentences[2].id);
});

test('TXT-005: 2개·5개 병합, 비인접 불가, 첫 ID 유지·흡수 기록', () => {
  const m = model();
  const all = ids(m);
  assert.ok(!S.canMerge(m, [all[0], all[2]]));
  assert.ok(!S.canMerge(m, [all[0]]));
  const keep = S.mergeSentences(m, [all[1], all[0]]);
  assert.equal(keep, all[0]);
  assert.equal(texts(m)[0], 'Intro one. Intro two.');
  assert.deepEqual(m.gone.map((g) => [g.id, g.merged_into]), [[all[1], all[0]]]);
  assert.equal(m.revisions[0].change_type, 'merge');
  const five = ids(m).slice(1, 6); // 장 경계를 넘는 5개
  assert.ok(S.canMerge(m, five));
  S.mergeSentences(m, five);
  assert.equal(texts(m)[1], 'A one. A two. A three. B one. C one.');
  recordsOk(S.toRecords(m));
});

test('TXT-006: 1회 분리 2문장, 반복 분리 3문장, 첫 부분 원래 ID', () => {
  const m = model();
  const id = ids(m)[2];
  S.editSentence(m, id, 'one two three four five six');
  const r1 = S.splitSentence(m, id, [2]);
  assert.equal(r1[0], id);
  assert.deepEqual(texts(m).slice(2, 4), ['one two', 'three four five six']);
  const r2 = S.splitSentence(m, r1[1], [2]);
  assert.deepEqual(texts(m).slice(2, 5), ['one two', 'three four', 'five six']);
  assert.equal(new Set([...r1, ...r2]).size, 3);
  assert.deepEqual(m.revisions.map((r) => r.change_type), ['edit', 'split', 'split']);
});

test('TXT-011: 수정 시 ID 유지·개정 이력 1건, 길이 제한', () => {
  const m = model();
  const id = ids(m)[0];
  assert.ok(S.editSentence(m, id, '  Changed   text. '));
  assert.equal(ids(m)[0], id);
  assert.equal(texts(m)[0], 'Changed text.');
  assert.deepEqual(m.revisions.map((r) => [r.sentence_id, r.prev_text]), [[id, 'Intro one.']]);
  assert.ok(!S.editSentence(m, id, 'Changed text.'));
  assert.throws(() => S.editSentence(m, id, ' '));
  assert.throws(() => S.editSentence(m, id, 'x'.repeat(S.SENTENCE_MAX + 1)));
});

test('TXT-012/013: 삭제·원위치 복원·원 문단 없으면 복원된 문장 문단·영구 삭제', () => {
  const m = model();
  const [, i2, a1, a2] = ids(m);
  S.deleteSentences(m, [i2, a2]);
  assert.deepEqual(texts(m), ['Intro one.', 'A one.', 'A three.', 'B one.', 'C one.', 'C two.']);
  const r = S.toRecords(m);
  assert.equal(r.sentences.filter((s) => s.deleted_at).length, 2);
  S.restoreSentence(m, a2);
  assert.deepEqual(texts(m).slice(1, 4), ['A one.', 'A two.', 'A three.']);
  assert.equal(ids(m)[2], a2);
  // 원 문단을 없애고 복원 → 끝의 "복원된 문장" 문단
  const firstPara = m.items[0];
  m.items.splice(0, 1);
  S.restoreSentence(m, i2);
  const last = m.items[m.items.length - 1];
  assert.ok(last.kind === 'para' && last.restored && last.sentences[0].id === i2);
  void firstPara; void a1;
  S.deleteSentences(m, [i2]);
  S.purgeSentence(m, i2);
  assert.ok(!S.toRecords(m).sentences.some((s) => s.id === i2));
});

test('TXT-010: 문장·문단 이동 후 순서 값 중복·누락 없음', () => {
  const m = model();
  const all = ids(m);
  S.moveSentence(m, all[2], -1); // 문단 처음 → 앞 문단 끝으로
  assert.deepEqual(texts(m).slice(0, 4), ['Intro one.', 'Intro two.', 'A one.', 'A two.']);
  assert.equal(S.liveSentences(m)[2].para.id, m.items[0].id);
  const pIdx = m.items.findIndex((x) => x.kind === 'para' && x.sentences[0]?.text === 'B one.');
  S.moveParagraph(m, m.items[pIdx].id, -1); // 1.1 제목 위로 → Chapter 1 소속
  const r = S.toRecords(m);
  recordsOk(r);
  const pB = r.paragraphs.find((p) => p.content === 'B one.');
  assert.equal(pB.parent_id, r.chapters[0].id);
  S.moveItem(m, 0, m.items.length - 1);
  recordsOk(S.toRecords(m));
});

test('TXT-009: 장·절 추가·삭제·이름·번호·승격/강등·문단 소속 변경', () => {
  const m = model();
  const intro = m.items[0].id;
  const id = S.addChapter(m, { level: 1, title: 'Prologue' }, intro);
  assert.equal(S.chapterTree(m)[0].label, 'Prologue');
  S.updateChapter(m, id, { title: 'Preface', number: '0' });
  assert.equal(S.chapterTree(m)[0].label, '0 Preface');
  const sub = m.items.find((x) => x.kind === 'chapter' && x.number === '1.1');
  assert.ok(S.shiftLevel(m, sub.id, -1));
  assert.equal(sub.level, 1);
  assert.ok(S.shiftLevel(m, sub.id, 1));
  assert.ok(!S.shiftLevel(m, sub.id, 1), '앞 장 레벨 + 1 이상 강등 불가');
  S.assignParagraph(m, intro, sub.id);
  assert.equal(S.toRecords(m).paragraphs.find((p) => p.id === intro).parent_id, sub.id);
  S.assignParagraph(m, intro, null);
  assert.equal(S.toRecords(m).paragraphs.find((p) => p.id === intro).parent_id, null);
  S.deleteChapter(m, id);
  assert.equal(S.toRecords(m).chapters.length, 3);
});

test('ERR-004: 의심 문장(3단어 미만·100단어 초과)', () => {
  assert.ok(S.isSuspect('Too short'));
  assert.ok(!S.isSuspect('This is fine.'));
  assert.ok(S.isSuspect(Array(101).fill('w').join(' ')));
});

test('redetect: 한 문장 제목 문단을 장·절로 바꾸고 문장은 휴지통으로', () => {
  const m = S.fromStructure('doc', [
    { block_type: 'paragraph', text: '', sentences: ['Chapter 1'] },
    { block_type: 'paragraph', text: '', sentences: ['Body sentence here.'] },
  ]);
  const n = S.redetect(m, (ts) => detectHeadings(ts).headings);
  assert.equal(n, 1);
  assert.deepEqual(m.items.map((i) => i.kind), ['chapter', 'para']);
  assert.equal(m.trash.length, 1);
});

test('purgeExpired: 30일 지난 휴지통 문장만 영구 삭제', () => {
  const m = { trash: [{ id: 'a', deleted_at: '2026-01-01T00:00:00Z' }, { id: 'b', deleted_at: '2026-01-25T00:00:00Z' }] };
  assert.equal(S.purgeExpired(/** @type {any} */ (m), Date.parse('2026-02-05T00:00:00Z')), 1);
  assert.deepEqual(m.trash.map((x) => x.id), ['b']);
});

test('TXT-009: 장·절을 어느 문장 앞뒤에도 넣고(문단 나눔), 한 칸·끌어 놓기로 옮기면 나뉜 문단이 다시 붙는다', () => {
  const m = S.fromStructure('doc', [{ block_type: 'paragraph', text: '', sentences: ['One.', 'Two.', 'Three.'] }]);
  const [a, b, c] = ids(m);
  const kinds = () => m.items.map((it) => (it.kind === 'chapter' ? `#${it.title}` : it.sentences.map((s) => s.text).join(' ')));
  const ch = S.insertChapterAt(m, { level: 1, title: 'H' }, b, 'before');
  assert.deepEqual(kinds(), ['One.', '#H', 'Two. Three.']);
  assert.equal(m.items[2].cont, true);
  assert.equal(S.chapterPosition(m, ch), 1);
  assert.ok(S.moveChapter(m, ch, 1));
  assert.deepEqual(kinds(), ['One. Two.', '#H', 'Three.'], '아래로 한 칸: 앞 문단에 다시 붙음');
  assert.ok(S.moveChapter(m, ch, -1));
  assert.ok(S.moveChapter(m, ch, -1));
  assert.deepEqual(kinds(), ['#H', 'One. Two. Three.'], '문단 처음: 나뉜 문단 없음');
  assert.ok(!S.moveChapter(m, ch, -1));
  assert.ok(S.placeChapter(m, ch, 3));
  assert.deepEqual(kinds(), ['One. Two. Three.', '#H'], '끝으로 끌어 놓기');
  const h2 = S.insertChapterAt(m, { level: 2, title: 'G' }, c, 'after');
  assert.deepEqual(kinds(), ['One. Two. Three.', '#G', '#H'], '뒤에서 넣으면 같은 자리 장·절 앞');
  assert.ok(S.moveChapter(m, h2, 1));
  assert.deepEqual(kinds(), ['One. Two. Three.', '#H', '#G'], '맞닿은 장·절은 순서만 바꿈');
  S.insertChapterAt(m, { level: 1, title: 'X' }, a, 'after');
  const r = S.toRecords(m);
  recordsOk(r);
  assert.deepEqual(S.toRecords(S.fromRecords('doc', r)), r, 'cont 저장·복원');
  const x = m.items.find((it) => it.kind === 'chapter' && it.title === 'X');
  S.deleteChapter(m, x.id);
  assert.deepEqual(kinds(), ['One. Two. Three.', '#H', '#G'], '삭제하면 다시 붙음');
  assert.deepEqual(ids(m), [a, b, c]);
});

test('TXT-009: 문장 앞 간격(줄바꿈·빈 줄) 저장', () => {
  const m = S.fromStructure('doc', [{ block_type: 'paragraph', text: '', sentences: ['One.', 'Two.'] }]);
  const [a, b] = ids(m);
  S.setGap(m, b, 2);
  S.setGap(m, a, 1);
  const r = S.toRecords(m);
  assert.deepEqual(r.sentences.map((s) => s.gap_before), [0, 2], '문단 첫 문장은 0');
  assert.equal(S.fromRecords('doc', r).items[0].sentences[1].gap, 2);
});

test('TXT-015: 본문 추가 — 등록처럼 구조화해 처음·끝·문장 뒤(문단 가운데면 나눔)에 넣는다', () => {
  const m = S.fromStructure('doc', [{ block_type: 'paragraph', text: '', sentences: ['One.', 'Two.', 'Three.'] }]);
  const [a, b, c] = ids(m);
  const kinds = () => m.items.map((it) => (it.kind === 'chapter' ? `#${it.title}` : it.sentences.map((s) => s.text).join(' ')));
  const add = structureText('Chapter 2: More\n\nFour is here. Five is here.\n\nSix is here.');
  assert.equal(add.sentenceCount, 3);
  const r1 = S.insertParagraphs(m, add.paragraphs, { after: a });
  assert.deepEqual(kinds(), ['One.', '#More', 'Four is here. Five is here.', 'Six is here.', 'Two. Three.'], '문단 가운데: 나눠서 사이에');
  assert.equal(r1.sentences.length, 3);
  assert.equal(r1.items.length, 3);
  assert.deepEqual(ids(m).filter((id) => [a, b, c].includes(id)), [a, b, c], '기존 문장 ID 유지');
  S.insertParagraphs(m, structureText('Start here.').paragraphs, 'start');
  S.insertParagraphs(m, structureText('Chapter 9\n\nEnd here.', { detect: false }).paragraphs, 'end');
  assert.deepEqual(kinds().at(0), 'Start here.');
  assert.deepEqual(kinds().slice(-2), ['Chapter 9', 'End here.'], '자동 인식 끔: 제목도 문단');
  S.insertParagraphs(m, structureText('Last.').paragraphs, { after: c });
  assert.deepEqual(kinds().slice(-4), ['Two. Three.', 'Last.', 'Chapter 9', 'End here.'], '문단 끝 문장 뒤: 나누지 않고 그 문단 다음');
  assert.deepEqual(S.insertParagraphs(m, structureText('  ').paragraphs, 'end'), { items: [], sentences: [] });
  const rec = S.toRecords(m);
  recordsOk(rec);
  assert.deepEqual(S.toRecords(S.fromRecords('doc', rec)), rec);
});

test('TXT-012 ④: 문단 삭제 = 문장은 휴지통, 문단 제거, 나뉜 뒤 문단의 이어짐 해제, 복원은 복원 문단으로', () => {
  const m = model();
  const a = m.items.find((it) => it.kind === 'para' && it.sentences[0]?.text === 'A one.');
  assert.equal(S.deleteParagraph(m, a.id), 3);
  assert.ok(!m.items.some((it) => it.id === a.id));
  assert.deepEqual(m.trash.map((t) => t.text), ['A one.', 'A two.', 'A three.']);
  recordsOk(S.toRecords(m));
  S.restoreSentence(m, m.trash[0].id);
  S.restoreSentence(m, m.trash[0].id);
  const restored = m.items.find((it) => it.kind === 'para' && it.restored);
  assert.deepEqual(restored.sentences.map((s) => s.text), ['A one.', 'A two.']);

  const m2 = S.fromStructure('doc', [{ block_type: 'paragraph', text: '', sentences: ['One.', 'Two.'] }]);
  const two = m2.items[0].sentences[1].id;
  S.insertChapterAt(m2, { level: 1, title: 'H' }, two, 'before');
  assert.equal(m2.items[2].cont, true);
  S.deleteParagraph(m2, m2.items[0].id);
  assert.ok(!m2.items[1].cont, '앞부분이 지워지면 이어짐 해제');
  const empty = { kind: 'para', id: 'e', block_type: 'paragraph', sentences: [] };
  m2.items.push(/** @type {any} */ (empty));
  assert.equal(S.deleteParagraph(m2, 'e'), 0, '빈 문단도 지운다');
  assert.ok(!m2.items.some((it) => it.id === 'e'));
});

test('TXT-007: 문장에서 새 문단으로 시작·앞 문단에 붙이기', () => {
  const m = S.fromStructure('doc', [{ block_type: 'paragraph', text: '', sentences: ['One.', 'Two.', 'Three.'] }]);
  const [a, b] = ids(m);
  const paras = () => m.items.map((it) => it.sentences.map((s) => s.text).join(' '));
  assert.equal(S.splitParagraphAt(m, a), null);
  S.setGap(m, b, 2);
  assert.ok(S.splitParagraphAt(m, b));
  assert.deepEqual(paras(), ['One.', 'Two. Three.']);
  assert.equal(m.items[1].sentences[0].gap, 0);
  const r = S.toRecords(m);
  assert.equal(r.paragraphs.length, 2);
  assert.equal(r.sentences.find((s) => s.id === b).paragraph_id, m.items[1].id);
  assert.equal(S.joinParagraphWithPrevious(m, a), false);
  assert.ok(S.joinParagraphWithPrevious(m, b));
  assert.deepEqual(paras(), ['One. Two. Three.']);
});
