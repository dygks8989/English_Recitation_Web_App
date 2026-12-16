// 제목·장·절 인식 기준 말뭉치(SRS-TXT-007 ① F1 ≥ 0.90, SRS-TXT-008 ② 정확도 ≥ 90%).
// 문서마다 기대 제목(레벨·글)을 적고, structureText 결과와 비교해 전체 F1과 레벨 정확도를 잰다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { structureText } from '../src/document/index.js';
import { titleScore, detectHeadings } from '../src/document/headings.js';

const wrap = (s, w = 68) => {
  // 하드 줄바꿈(구텐베르크식 70자 안팎)
  const out = [];
  let line = '';
  for (const word of s.split(' ')) {
    if (line && (line + ' ' + word).length > w) { out.push(line); line = word; } else line = line ? line + ' ' + word : word;
  }
  if (line) out.push(line);
  return out.join('\n');
};
const P1 = 'Mr. and Mrs. Dursley, of number four, Privet Drive, were proud to say that they were perfectly normal, thank you very much. They were the last people you would expect to be involved in anything strange or mysterious.';
const P2 = 'Nearly ten years had passed since the Dursleys had woken up to find their nephew on the front step, but Privet Drive had hardly changed at all. The sun rose on the same tidy front gardens.';
const P3 = 'The escape of the Brazilian boa constrictor earned him his longest ever punishment. By the time he was allowed out of his cupboard again, the summer holidays had started.';

/** @type {{ name: string, text: string, expect: [number, string][] }[]} 기대 = [레벨, "번호 제목"] 순서 */
const CORPUS = [
  {
    name: '소설: CHAPTER 번호 줄 + 다음 줄 제목(하드 줄바꿈)',
    text: `CHAPTER I\n\nThe Boy Who Lived\n\n${wrap(P1)}\n\n${wrap(P2)}\n\n\nCHAPTER II\n\nThe Vanishing Glass\n\n${wrap(P3)}\n\n${wrap(P1)}`,
    expect: [[1, 'CHAPTER I The Boy Who Lived'], [1, 'CHAPTER II The Vanishing Glass']],
  },
  {
    name: '에세이: 문장형 소제목(빈 줄 사이)',
    text: `Why we read slowly\n\n${P1}\n\n${P2}\n\nThe cost of speed\n\n${P3}\n\n${P2}\n\nA better habit\n\n${P1}`,
    expect: [[1, 'Why we read slowly'], [1, 'The cost of speed'], [1, 'A better habit']],
  },
  {
    name: '보고서: 본문 바로 위에 붙은 소제목(빈 줄 없음)',
    text: `Introduction\n${wrap(P1)}\n\nBackground\n${wrap(P2)}\n${wrap(P3)}\n\nOur Findings\n${wrap(P3)}`,
    expect: [[1, 'Introduction'], [1, 'Background'], [1, 'Our Findings']],
  },
  {
    name: '대화가 많은 글: 짧은 대사는 제목이 아님',
    text: `${P1}\n\n“Yes,” she said.\n\n“Where are you going”\n\n${P2}\n\nHe laughed and walked away.\n\n${P3}`,
    expect: [],
  },
  {
    name: '시: 짧은 줄 연속은 제목이 아님',
    text: 'The Road Not Taken\n\nTwo roads diverged in a yellow wood\nAnd sorry I could not travel both\nAnd be one traveler, long I stood\n\nThen took the other, as just as fair\nAnd having perhaps the better claim\nBecause it was grassy and wanted wear\n\nI shall be telling this with a sigh\nSomewhere ages and ages hence',
    expect: [[1, 'The Road Not Taken']],
  },
  {
    name: '번호 소제목과 본문 속 번호 목록',
    text: `1. Introduction\n\n${P1}\n\n1. Read the text aloud.\n\n2. Methods\n\n${P2}\n\n3. Results\n\n${P3}`,
    expect: [[1, '1. Introduction'], [1, '2. Methods'], [1, '3. Results']],
  },
  {
    name: 'Chapter 표시 없는 장(대문자) + 소제목(Title Case)',
    text: `THE OLD HOUSE\n\n${P1}\n\nA Visitor at Night\n\n${P2}\n\nThe Locked Door\n\n${P3}\n\nTHE JOURNEY SOUTH\n\n${P2}\n\nAcross the River\n\n${P1}`,
    expect: [[1, 'THE OLD HOUSE'], [2, 'A Visitor at Night'], [2, 'The Locked Door'], [1, 'THE JOURNEY SOUTH'], [2, 'Across the River']],
  },
  {
    name: '연설: 맨 위 제목, 끝의 날짜·서명은 제목이 아님',
    text: `The Gettysburg Address\n\n${P1}\n\n${P2}\n\nNovember 19, 1863\n\nAbraham Lincoln`,
    expect: [[1, 'The Gettysburg Address']],
  },
  {
    name: '로마 숫자 절',
    text: `I. The Beginning\n\n${P1}\n\nII. The Middle\n\n${P2}\n\nIII. The End\n\n${P3}`,
    expect: [[1, 'I. The Beginning'], [1, 'II. The Middle'], [1, 'III. The End']],
  },
  {
    name: 'Part > Chapter 위계와 장 제목 합치기',
    text: `PART ONE\n\nChapter 1\n\nA Quiet Town\n\n${P1}\n\nChapter 2\n\nStrangers\n\n${P2}\n\nPART TWO\n\nChapter 3\n\nThe Storm\n\n${P3}`,
    expect: [[1, 'PART ONE'], [2, 'Chapter 1 A Quiet Town'], [2, 'Chapter 2 Strangers'], [1, 'PART TWO'], [2, 'Chapter 3 The Storm']],
  },
  // 아래는 실제 구텐베르크 소설 형식에서 찾은 사례(v0.30.1)
  {
    name: '실제 소설: 줄표로 끝나는 대사 도입 줄은 제목이 아님(Persuasion·Alice)',
    text: `Chapter 1\n\n\n${wrap(P1)}\n\nHere Anne spoke--\n\n${wrap(P2)}\n\nAlice folded her hands, and began:--\n\n${wrap(P3)}`,
    expect: [[1, 'Chapter 1']],
  },
  {
    name: '실제 소설: VOLUME > CHAPTER(마침표 붙은 번호 줄 포함, Emma)',
    text: `VOLUME I\n\nCHAPTER I.\n\n\n${wrap(P1)}\n\nCHAPTER II.\n\n\n${wrap(P2)}\n\nVOLUME II\n\nCHAPTER I.\n\n\n${wrap(P3)}`,
    expect: [[1, 'VOLUME I'], [2, 'CHAPTER I'], [2, 'CHAPTER II'], [1, 'VOLUME II'], [2, 'CHAPTER I']],
  },
  {
    name: '실제 소설: 로마 숫자만 있는 줄 + 대문자 제목, [Illustration] 제외(Buster Bear)',
    text: `I\n\nBUSTER BEAR GOES FISHING\n\n\n${wrap(P1)}\n\n[Illustration]\n\n${wrap(P2)}\n\nII\n\nLITTLE JOE OTTER GETS EVEN\n\n\n${wrap(P3)}`,
    expect: [[1, 'I BUSTER BEAR GOES FISHING'], [1, 'II LITTLE JOE OTTER GETS EVEN']],
  },
  {
    name: '실제 소설: 마침표로 끝나는 장 제목과 여러 문장 Title Case 제목(Moby Dick)',
    text: `ETYMOLOGY.\n\n${wrap(P1)}\n\nCHAPTER 1\n\nLoomings.\n\n${wrap(P2)}\n\nCHAPTER 43\n\nHark!\n\n${wrap(P3)}\n\nCHAPTER 50\n\nAhab's Boat and Crew.  Fedallah.\n\n${wrap(P1)}\n\nBOOK I. (FOLIO), CHAPTER I. (SPERM WHALE).--This whale, among the\nEnglish of old vaguely known as the Trumpa whale, and the Physeter\nwhale, is the present Cachalot of the French.`,
    expect: [[2, 'ETYMOLOGY'], [1, 'CHAPTER 1 Loomings'], [1, 'CHAPTER 43 Hark!'], [1, "CHAPTER 50 Ahab's Boat and Crew. Fedallah"]],
  },
  {
    name: '실제 모음집: 이야기 제목 > CHAPTER, 등장인물 목록·SCENE(Parent\'s Assistant)',
    text: `SIMPLE SUSAN.\n\n\n\nCHAPTER I.\n\n${wrap(P1)}\n\nCHAPTER II.\n\n${wrap(P2)}\n\nTHE MIMIC.\n\nCHAPTER I.\n\n${wrap(P3)}\n\nRory O'Ryan     )\n\nSCENE I.\n\n${wrap(P1)}`,
    expect: [[1, 'SIMPLE SUSAN'], [2, 'CHAPTER I'], [2, 'CHAPTER II'], [1, 'THE MIMIC'], [2, 'CHAPTER I'], [3, 'SCENE I']],
  },
];

const found = (text) => structureText(text).paragraphs.filter((p) => p.block_type === 'heading').map((p) => [p.level, [p.number, p.text].filter(Boolean).join(' ')]);

test('TXT-007/008: 기준 말뭉치 15종 — 제목 F1 ≥ 0.90, 레벨 정확도 ≥ 90%', () => {
  let tp = 0, fp = 0, fn = 0, levelOk = 0;
  const misses = [];
  for (const doc of CORPUS) {
    const got = found(doc.text);
    const want = doc.expect;
    const gotTexts = got.map((g) => g[1]);
    const wantTexts = want.map((w) => w[1]);
    for (const g of got) {
      const k = wantTexts.indexOf(g[1]);
      if (k >= 0) { tp++; if (want[k][0] === g[0]) levelOk++; else misses.push(`${doc.name}: 레벨 ${g[1]} ${g[0]}≠${want[k][0]}`); } else { fp++; misses.push(`${doc.name}: 오인 ${g[1]}`); }
    }
    for (const w of want) if (!gotTexts.includes(w[1])) { fn++; misses.push(`${doc.name}: 놓침 ${w[1]}`); }
  }
  const precision = tp / (tp + fp || 1);
  const recall = tp / (tp + fn || 1);
  const f1 = (2 * precision * recall) / (precision + recall || 1);
  assert.ok(f1 >= 0.9, `F1 ${f1.toFixed(3)} ${misses.join(' | ')}`);
  assert.ok(levelOk / (tp || 1) >= 0.9, `레벨 정확도 ${levelOk}/${tp} ${misses.join(' | ')}`);
  // 현재 규칙은 말뭉치 전체를 정확히 맞힌다(회귀 방지).
  assert.deepEqual(misses, []);
});

test('TXT-007: 제목 점수 — 문장형 소제목은 인정, 대사·서명·소문자는 감점', () => {
  const body = P1;
  assert.ok(titleScore('The cost of speed', {}, body).score >= 4);
  assert.ok(titleScore('“Where are you going”', {}, body).score < 4);
  assert.ok(titleScore('Abraham Lincoln', {}, undefined).score < 4);
  assert.ok(titleScore('and then he left', {}, body).score < 4);
  assert.equal(titleScore('It was late.', {}, body), null);
  assert.ok(titleScore('Summary of results', { emph: true }, body).score >= 6, '굵게·가운데는 강한 단서');
});

test('TXT-008: 번호가 이어지지 않는 목록형 번호는 제목이 아님', () => {
  const r = detectHeadings(['1. read it', P1, '7. go home', P2], { useTitleHeuristic: true }).headings;
  assert.deepEqual(r, [null, null, null, null]);
});

test('TXT-007: 본문에 붙은 제목 줄을 떼어 낸다(하드 줄바꿈 마지막 줄은 그대로)', () => {
  const s = structureText(`Background\n${wrap(P2)}\n\n${wrap(P3)}`);
  assert.deepEqual(s.paragraphs.map((p) => p.block_type), ['heading', 'paragraph', 'paragraph']);
  // 하드 줄바꿈 문단: 마지막 줄이 짧아도 제목으로 떼지 않는다
  const t = structureText(wrap(P1 + ' ' + P2));
  assert.deepEqual(t.paragraphs.map((p) => p.block_type), ['paragraph']);
});
