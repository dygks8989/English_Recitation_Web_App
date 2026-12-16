/**
 * 퀴즈 문항(SRS-CNT-016~019): 문장 기반 문항 5종의 자동 생성·직접 제작·채점.
 * 뜻 맞히기·단어 맞히기(wordBased)는 문장 대신 단어장 단어(ctx.vocab, 레이블로 고른 단어)로 낸다.
 *
 * 문항 = { id, quiz_type, answer_mode, difficulty, source, sentence_ids, payload, answer, source_quiz_id }
 * - blank: payload { blanks: [{s,e}], form } — 빈칸 정답은 원문에서 계산(blanks.js)
 * - word_order: payload { order: 섞인 단어 순번 } — 단어 순서 완전 일치 시 정답
 * - dictation: payload { rate, showCount, playLimit } — WRT-006 일치율 ≥ 통과 기준
 * - sentence_order: payload { order: 섞인 문장 순번 } (sentence_ids = 원문 순서) — 완전 일치 시 정답
 * - next_sentence: sentence_ids [제시, 정답], payload { clue: 'first'|'count'|'none' }, answer_mode write|speak
 *   — 쓰기 WRT-006·말하기 SPK-009 일치율 ≥ 통과 기준
 * - meaning·word: sentence_ids [], payload { vocabulary_id, term, meanings, format: 'input'|'choice', choices, clue, senses? }
 *   — 출제 시점의 표제어·뜻을 복사해 둔다(단어를 지워도 문항은 남는다). 채점은 단어 학습과 같은 규칙(SRS-WQZ-008).
 *   서술형 뜻(format input + senses[{pos, meanings}])은 품사 일치 + 뜻 유사도 90% 이상이면 정답(응답 { pos, text }).
 *   vocabulary_id가 'pkgw:원형'이면 단어장이 아닌 패키지 본문 단어(packageWordPool)다.
 *
 * 자동 생성 처리 로직(CNT-017):
 * 1. 유형별 출제 가능 대상(후보)을 만든다. 같은 유형 안에서 후보는 한 번만 쓴다.
 *    blank: 빈칸이 1개 이상 생기는 문장 / word_order: 난이도별 길이(하 ≤8, 중 9~15, 상 ≥16단어) 문장 /
 *    dictation: 모든 문장 / sentence_order: 문서상 연속한 n문장(하 3·중 5·상 8)의 모든 시작 위치 /
 *    next_sentence: 같은 문단 안에 다음 문장이 있는 문장(문단·문서의 마지막 문장 제외)
 * 2. 문제 수를 유형 수로 균등 배분하고 나머지는 먼저 고른 유형부터 1개씩 더한다.
 * 3. 어느 유형이든 배분량 > 후보 수면 생성하지 않고, 같은 배분 규칙으로 만들 수 있는 최대 문제 수를 알린다(E-QIZ-001).
 * 4. 후보는 시드 난수로 섞어 고르고, 결과는 유형 선택 순서대로 이어 붙인다.
 */
import { newId } from '../data/index.js';
import { generateBlanks, blankTokens, blankAnswer, blankCorrect, seededRandom, shuffled } from './blanks.js';
import { compareTexts } from './compare.js';
import { meaningsOf, meaningChoices, gradeWordAnswer, senseGroups, gradeMeaningAnswer } from '../words/index.js';

/** 문항 유형 7종(SRS-CNT-016). wordBased: 단어장 단어 대상(S6). */
export const QUIZ_TYPES = Object.freeze([
  { id: 'blank', no: 1, wordBased: false },
  { id: 'meaning', no: 2, wordBased: true },
  { id: 'word', no: 3, wordBased: true },
  { id: 'word_order', no: 4, wordBased: false },
  { id: 'dictation', no: 5, wordBased: false },
  { id: 'sentence_order', no: 6, wordBased: false },
  { id: 'next_sentence', no: 7, wordBased: false },
]);

/** 퀴즈 규모 제한(P-12, P-31). */
export const QUIZ_LIMITS = Object.freeze({ perContent: 500, generateMax: 200 });

/** 일치율형 문항(받아쓰기·다음 문장 잇기)의 통과 기준(P-13 기본값). */
export const QUIZ_PASS_RATE = 80;

/** 난이도 규칙 표(CNT-017). */
export const QUIZ_RULES = Object.freeze({
  word_order: { low: [1, 8], mid: [9, 15], high: [16, Infinity] },
  dictation: { low: { rate: 0.8, showCount: true, playLimit: 0 }, mid: { rate: 1.0, showCount: false, playLimit: 0 }, high: { rate: 1.0, showCount: false, playLimit: 1 } },
  sentence_order: { low: 3, mid: 5, high: 8 },
  next_sentence: { low: 'first', mid: 'count', high: 'none' },
  blankCount: { low: 2, mid: 3, high: 4 },
  meaning: { low: 'choice', mid: 'input', high: 'input' }, // 하: 4지선다(보기가 모자라면 입력), 중·상: 입력
  word: { low: 'first', mid: 'count', high: 'none' }, // 단서: 하 첫 글자·글자 수, 중 글자 수, 상 없음(발음 듣기는 항상)
});

/** 단어 문항의 후보 키(문장 ID 자리에 쓴다). */
const VOCAB_PREFIX = 'vocab:';
const isWordType = (type) => QUIZ_TYPES.some((x) => x.id === type && x.wordBased);

/**
 * 문항의 출제 대상 키(재생성 시 중복 제외용): 문장 문항은 문장 ID, 단어 문항은 'vocab:ID'.
 * @param {any} item
 * @returns {string[]}
 */
export const quizTarget = (item) => (isWordType(item.quiz_type) ? [VOCAB_PREFIX + item.payload.vocabulary_id] : item.sentence_ids);

/** 문장의 단어(문장부호를 뗀 단어 부분). */
export const sentenceWords = (text) => blankTokens(text).filter((t) => t.word).map((t) => t.core);

/**
 * 원래 순서와 다르게 섞는다(2개 이상일 때). 같은 단어가 반복돼 어떻게 섞어도 같으면 그대로 둔다.
 * @param {string[]} items 표시 값(같은 값이면 같은 배치로 본다)
 * @param {() => number} rand
 * @returns {number[]} 섞인 순번
 */
export function shuffleOrder(items, rand) {
  const idx = items.map((_, i) => i);
  if (items.length < 2 || new Set(items).size < 2) return idx;
  for (let k = 0; k < 20; k++) {
    const o = shuffled(idx, rand);
    if (o.some((x, i) => items[x] !== items[i])) return o;
  }
  return [...idx.slice(1), idx[0]];
}

/**
 * 출제 문맥: 문서 문장(문서 순)과 출제 대상 문장 ID. 단어 문항은 vocab(출제 대상 단어)·vocabPool(4지선다 보기 후보 = 단어장 전체).
 * @typedef {{ docSentences: { id: string, text: string, paragraph_id?: string }[], targetIds: string[], vocab?: any[], vocabPool?: any[] }} QuizContext
 */

/** 문장 ID → 문서 순번. */
const orderOf = (ctx) => new Map(ctx.docSentences.map((s, i) => [s.id, i]));

/**
 * 유형별 후보(CNT-017 ①). 후보 = 문항을 만드는 데 필요한 문장 ID 목록.
 * @param {string} type
 * @param {'low'|'mid'|'high'} difficulty
 * @param {QuizContext} ctx
 * @param {{ blankForm?: string }} [opt]
 * @returns {string[][]}
 */
export function quizCandidates(type, difficulty, ctx, opt = {}) {
  const order = orderOf(ctx);
  const targets = ctx.targetIds.filter((id) => order.has(id)).sort((a, b) => order.get(a) - order.get(b));
  const text = (id) => ctx.docSentences[order.get(id)].text;
  if (isWordType(type)) return (ctx.vocab || []).filter((v) => meaningsOf(v).length).map((v) => [VOCAB_PREFIX + v.id]);
  switch (type) {
    case 'blank': {
      const o = blankOpt(difficulty, opt.blankForm);
      return targets.filter((id) => generateBlanks(text(id), o, seededRandom(id)).blanks.length > 0).map((id) => [id]);
    }
    case 'word_order': {
      const [lo, hi] = QUIZ_RULES.word_order[difficulty];
      return targets.filter((id) => { const n = sentenceWords(text(id)).length; return n >= Math.max(2, lo) && n <= hi; }).map((id) => [id]);
    }
    case 'dictation': return targets.map((id) => [id]);
    case 'sentence_order': {
      const n = QUIZ_RULES.sentence_order[difficulty];
      const out = [];
      for (let i = 0; i + n <= targets.length; i++) {
        const win = targets.slice(i, i + n);
        if (order.get(win.at(-1)) - order.get(win[0]) === n - 1) out.push(win);
      }
      return out;
    }
    case 'next_sentence': {
      const out = [];
      for (const id of targets) {
        const i = order.get(id);
        const next = ctx.docSentences[i + 1];
        if (next && next.paragraph_id === ctx.docSentences[i].paragraph_id) out.push([id, next.id]);
      }
      return out;
    }
    default: return [];
  }
}

const blankOpt = (difficulty, form = 'scatter') => ({ mode: 'count', count: QUIZ_RULES.blankCount[difficulty], ratio: 30, form, spanLen: 2, difficulty });

/**
 * 균등 배분(CNT-017 ②).
 * @param {number} count
 * @param {number} k 유형 수
 * @returns {number[]}
 */
export function allocate(count, k) {
  const base = Math.floor(count / k);
  return Array.from({ length: k }, (_, i) => base + (i < count - base * k ? 1 : 0));
}

/**
 * 문항 하나를 만든다(후보 문장 → 문항).
 * @param {string} type
 * @param {string[]} ids 후보 문장 ID
 * @param {'low'|'mid'|'high'} difficulty
 * @param {QuizContext} ctx
 * @param {() => number} rand
 * @param {{ blankForm?: string, answerMode?: 'write'|'speak', source?: 'auto'|'manual' }} [opt]
 */
export function buildQuizItem(type, ids, difficulty, ctx, rand, opt = {}) {
  const order = orderOf(ctx);
  const text = (id) => ctx.docSentences[order.get(id)]?.text || '';
  const item = { id: newId(), quiz_type: type, answer_mode: null, difficulty, source: opt.source || 'auto', sentence_ids: [...ids], payload: {}, answer: '', source_quiz_id: null };
  switch (type) {
    case 'blank': {
      const s = text(ids[0]);
      const form = opt.blankForm || 'scatter';
      const { blanks } = generateBlanks(s, blankOpt(difficulty, form), rand);
      item.payload = { blanks, form };
      break;
    }
    case 'word_order': {
      const words = sentenceWords(text(ids[0]));
      item.payload = { order: shuffleOrder(words, rand) };
      break;
    }
    case 'dictation':
      item.payload = { ...QUIZ_RULES.dictation[difficulty] };
      break;
    case 'sentence_order':
      item.payload = { order: shuffleOrder(ids.map(text), rand) };
      break;
    case 'next_sentence':
      item.answer_mode = opt.answerMode === 'speak' ? 'speak' : 'write';
      item.payload = { clue: QUIZ_RULES.next_sentence[difficulty] };
      break;
    case 'meaning': case 'word': {
      const vid = String(ids[0]).slice(VOCAB_PREFIX.length);
      const v = (ctx.vocab || []).find((x) => x.id === vid) || (ctx.vocabPool || []).find((x) => x.id === vid);
      if (!v) throw new Error('vocab not found ' + vid);
      item.sentence_ids = [];
      const choices = type === 'meaning' && (opt.meaningFormat || QUIZ_RULES.meaning[difficulty]) === 'choice' ? meaningChoices(v, ctx.vocabPool || ctx.vocab || [], rand) : null;
      item.payload = { vocabulary_id: v.id, term: v.display, phonetic: v.phonetic || '', meanings: meaningsOf(v), format: choices ? 'choice' : 'input', choices,
        clue: type === 'word' ? QUIZ_RULES.word[difficulty] : null,
        // 서술형 뜻 맞히기: 품사별 뜻(품사 일치 + 뜻 유사도 90% 채점)
        senses: type === 'meaning' && !choices ? senseGroups(v) : undefined };
      break;
    }
    default: throw new Error('unsupported quiz type ' + type);
  }
  item.answer = quizAnswer(item, text);
  return item;
}

/**
 * 문항의 정답 표시 문자열.
 * @param {any} item
 * @param {(id: string) => string} text 문장 ID → 원문
 */
export function quizAnswer(item, text) {
  if (item.quiz_type === 'meaning') return item.payload.meanings?.[0] || '';
  if (item.quiz_type === 'word') return item.payload.term || '';
  const s0 = text(item.sentence_ids[0]);
  switch (item.quiz_type) {
    case 'blank': {
      const toks = blankTokens(s0);
      return (item.payload.blanks || []).map((b) => blankAnswer(s0, toks, b)).join(' / ');
    }
    case 'word_order': case 'dictation': return s0;
    case 'sentence_order': return item.sentence_ids.map(text).join(' ');
    case 'next_sentence': return text(item.sentence_ids[1]);
    default: return '';
  }
}

/**
 * 자동 생성(CNT-017).
 * @param {{ types: string[], count: number, difficulty: 'low'|'mid'|'high', blankForm?: string, answerMode?: 'write'|'speak', seed?: number|string }} p
 * @param {QuizContext} ctx
 * @returns {{ ok: true, items: any[] } | { ok: false, max: number }}
 */
export function generateQuiz(p, ctx) {
  const types = p.types.filter((t) => QUIZ_TYPES.some((x) => x.id === t));
  const count = Math.max(1, Math.min(QUIZ_LIMITS.generateMax, Math.round(p.count)));
  if (!types.length) return { ok: false, max: 0 };
  const cands = types.map((t) => quizCandidates(t, p.difficulty, ctx, p));
  const fits = (n) => allocate(n, types.length).every((k, i) => k <= cands[i].length);
  if (!fits(count)) {
    let max = count - 1;
    while (max > 0 && !fits(max)) max--;
    return { ok: false, max };
  }
  const rand = seededRandom(p.seed ?? Date.now());
  const items = [];
  allocate(count, types.length).forEach((k, i) => {
    for (const ids of shuffled(cands[i], rand).slice(0, k)) items.push(buildQuizItem(types[i], ids, p.difficulty, ctx, rand, p));
  });
  return { ok: true, items };
}

/**
 * 문항 재생성(CNT-017 ④): 같은 유형·난이도로 다른 대상(가능하면)을 골라 새로 만든다. ID와 출처는 유지한다.
 * @param {any} item
 * @param {QuizContext} ctx 출제 대상 = 콘텐츠 문장(없으면 원래 문장)
 * @param {string[][]} [exclude] 이미 쓰인 대상
 */
export function regenerateQuizItem(item, ctx, exclude = []) {
  const rand = seededRandom(Date.now() ^ Math.floor(Math.random() * 2 ** 31));
  const opt = { blankForm: item.payload.form, answerMode: item.answer_mode, source: item.source, meaningFormat: item.quiz_type === 'meaning' ? item.payload.format : undefined };
  const used = new Set(exclude.map((ids) => ids.join('|')));
  const pool = quizCandidates(item.quiz_type, item.difficulty, ctx, opt).filter((ids) => !used.has(ids.join('|')));
  const ids = pool.length ? pool[Math.floor(rand() * pool.length)] : quizTarget(item);
  const next = buildQuizItem(item.quiz_type, ids, item.difficulty, ctx, rand, opt);
  return { ...next, id: item.id, source_quiz_id: item.source_quiz_id };
}

/**
 * 채점(CNT-016). 응답 형식: blank 빈칸별 문자열 배열, word_order·sentence_order 배치한 순번 배열, 그 외 문자열.
 * @param {any} item
 * @param {any} response
 * @param {(id: string) => string} text
 * @param {{ strict?: boolean, ignoreFillers?: boolean }} [opt]
 * @returns {{ correct: boolean, rate: number | null, detail?: any }}
 */
export function gradeQuizItem(item, response, text, opt = {}) {
  if (isWordType(item.quiz_type)) {
    const p = item.payload;
    // 서술형 뜻 맞히기(품사별 뜻이 있는 문항): 품사 일치 + 뜻 유사도 ≥ 90%
    if (item.quiz_type === 'meaning' && p.format === 'input' && p.senses?.length) {
      const g = gradeMeaningAnswer(p.senses, response);
      return { correct: g.correct, rate: g.rate, detail: { posOk: g.posOk, needPos: g.needPos, best: g.best } };
    }
    if (response && typeof response === 'object') response = response.text;
    return { correct: gradeWordAnswer({ type: item.quiz_type, format: p.format, meanings: p.meanings, answer: quizAnswer(item, text), term: p.term }, String(response ?? '')), rate: null };
  }
  const s0 = text(item.sentence_ids[0]);
  switch (item.quiz_type) {
    case 'blank': {
      const toks = blankTokens(s0);
      const answers = item.payload.blanks.map((b) => blankAnswer(s0, toks, b));
      const ok = answers.map((a, i) => blankCorrect(a, response?.[i], !!opt.strict));
      const n = ok.filter(Boolean).length;
      return { correct: n === answers.length && answers.length > 0, rate: answers.length ? Math.round((n / answers.length) * 1000) / 10 : 0, detail: { ok } };
    }
    case 'word_order': {
      const words = sentenceWords(s0);
      const order = item.payload.order;
      const placed = (response || []).map((k) => words[order[k]]);
      return { correct: placed.length === words.length && placed.every((w, i) => w === words[i]), rate: null };
    }
    case 'sentence_order': {
      const texts = item.sentence_ids.map(text);
      const placed = (response || []).map((k) => texts[item.payload.order[k]]);
      return { correct: placed.length === texts.length && placed.every((w, i) => w === texts[i]), rate: null };
    }
    case 'dictation': case 'next_sentence': {
      const ref = item.quiz_type === 'dictation' ? s0 : text(item.sentence_ids[1]);
      const speech = item.quiz_type === 'next_sentence' && item.answer_mode === 'speak';
      const res = compareTexts([ref], String(response || ''), { strict: !speech && !!opt.strict, speech, ignoreFillers: opt.ignoreFillers !== false });
      return { correct: res.rate >= QUIZ_PASS_RATE, rate: res.rate, detail: res };
    }
    default: return { correct: false, rate: null };
  }
}

/**
 * 다음 문장 잇기 단서(CNT-017 난이도): 하 첫 단어·단어 수, 중 단어 수, 상 없음.
 * @param {any} item
 * @param {(id: string) => string} text
 * @returns {{ first: string | null, count: number | null }}
 */
export function nextSentenceClue(item, text) {
  const words = sentenceWords(text(item.sentence_ids[1]));
  const clue = item.payload.clue;
  return { first: clue === 'first' ? words[0] : null, count: clue === 'none' ? null : words.length };
}

/**
 * 단어 맞히기 단서(난이도): 하 첫 글자·글자 수, 중 글자 수, 상 없음. 글자 수는 공백을 뺀 글자 수(구는 단어별).
 * @param {any} item
 * @returns {{ first: string | null, lengths: number[] | null }}
 */
export function wordClue(item) {
  const words = String(item.payload.term || '').split(/\s+/).filter(Boolean);
  const clue = item.payload.clue;
  return { first: clue === 'first' ? words[0]?.[0] || null : null, lengths: clue === 'none' ? null : words.map((w) => w.length) };
}

/**
 * 문항 직접 제작 시 빈 문항(CNT-018). 대상 문장을 고른 뒤 buildQuizItem/빈칸 지정으로 채운다.
 * @param {string} type
 * @param {string[]} ids
 * @param {QuizContext} ctx
 * @param {{ difficulty?: 'low'|'mid'|'high', answerMode?: 'write'|'speak' }} [opt]
 */
export function manualQuizItem(type, ids, ctx, opt = {}) {
  const rand = seededRandom(Date.now() ^ Math.floor(Math.random() * 2 ** 31));
  return buildQuizItem(type, ids, opt.difficulty || 'mid', ctx, rand, { ...opt, source: 'manual' });
}
