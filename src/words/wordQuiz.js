/**
 * 단어 학습(SRS-WQZ-001~011): 출제 대상 선택, 문제 만들기, 채점, 세션 진행(말미 재출제)을 순수 함수로 둔다.
 *
 * 문제 유형:
 * - meaning: 영어 표제어 → 한국어 뜻. format 'input'(입력) | 'choice'(4지선다, 다른 단어의 뜻으로 오답 보기)
 * - word: 한국어 뜻 → 영어 표제어 입력(화면이 발음 듣기 힌트를 준다)
 * - context: 문맥 문장(없으면 사전 예문)에서 표제어(활용형 포함)를 빈칸으로 → 원문 활용형 입력
 *
 * 채점(WQZ-008):
 * - 영어: 소문자화·앞뒤 공백 제거·연속 공백 1칸·둥근 따옴표 → ' 후 비교
 * - 한국어: 공백·문장부호·기호를 지운 뒤 저장된 뜻 목록 중 하나와 같으면 정답.
 *   뜻 목록 = 뜻마다 전체 문자열 + 쉼표·세미콜론·가운뎃점·빗금으로 나눈 조각 + 괄호 보충어를 뺀 형태
 */
import { wordTokens, normalizeWord } from './lemma.js';

/** 단어 학습 한도(P-값). */
export const WQZ_LIMITS = Object.freeze({ countMin: 5, countMax: 200, retryMax: 3, choices: 4 });
/** 문제 유형. */
export const WQZ_TYPES = Object.freeze(['meaning', 'word', 'context']);

/** 영어 비교 키. */
export const enKey = (s) => String(s ?? '').replace(/[’‘ʼ]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase();
/** 한국어 비교 키: 공백·문장부호·기호 제거. */
export const koKey = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');

/**
 * 단어의 한국어 뜻 목록(표시용 원문). 정답 비교는 koKey로 한다.
 * @param {{ senses: { ko?: string }[] }} vocab
 * @returns {string[]}
 */
export function meaningsOf(vocab) {
  const out = [];
  const add = (x) => { const s = String(x || '').trim(); if (s && !out.includes(s)) out.push(s); };
  for (const s of vocab.senses || []) {
    if (!s.ko) continue;
    add(s.ko);
    for (const part of s.ko.split(/[,;·/，；]/)) { add(part); add(part.replace(/\([^)]*\)|\[[^\]]*\]/g, '')); }
  }
  return out;
}

/**
 * 품사별 뜻 묶음(서술형 뜻 맞히기 채점용). 같은 품사는 하나로 합치고, 뜻은 쉼표·쌍반점으로 나눈 낱말과 괄호를 뺀 형태까지 넣는다.
 * @param {{ senses: { pos?: string, ko?: string }[] }} vocab
 * @returns {{ pos: string, meanings: string[] }[]}
 */
export function senseGroups(vocab) {
  /** @type {Map<string, string[]>} */
  const by = new Map();
  for (const s of vocab.senses || []) {
    if (!s.ko) continue;
    const pos = s.pos || 'other';
    if (!by.has(pos)) by.set(pos, []);
    const list = by.get(pos);
    const add = (x) => { const v = String(x || '').trim(); if (v && !list.includes(v)) list.push(v); };
    add(s.ko);
    for (const part of s.ko.split(/[,;·/，；]/)) { add(part); add(part.replace(/\([^)]*\)|\[[^\]]*\]/g, '')); }
  }
  return [...by].map(([pos, meanings]) => ({ pos, meanings }));
}

/** 서술형 뜻 맞히기 통과 기준(뜻 유사도 %, 사용자 요구). */
export const MEANING_PASS = 90;

/** 문자열 편집 거리(레벤슈타인). */
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** 뜻 비교용 정리: 괄호 속 설명·물결표·끝 어미('-하다/-하는/-한/-다/-는/-의' 등) 차이는 무시한다. */
const meaningCore = (s) => koKey(String(s ?? '').replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/[~∼]/g, ''))
  .replace(/(하다|하는|한|함|되다|되는|된|적인|적|스럽다|스러운|이다|다|는|은|인|의|게|히)$/u, '');

/**
 * 뜻 유사도(0~100): 글자 편집 거리 기반, 1 − 거리 ÷ 긴 쪽 길이. 어미 차이를 정리한 형태도 비교해 높은 쪽.
 * @param {string} a
 * @param {string} b
 */
export function meaningSimilarity(a, b) {
  const score = (x, y) => (!x || !y ? 0 : Math.round((1 - lev(x, y) / Math.max(x.length, y.length)) * 1000) / 10);
  return Math.max(score(koKey(a), koKey(b)), score(meaningCore(a), meaningCore(b)));
}

/**
 * 서술형 뜻 맞히기 채점: 품사가 맞고(품사 정보가 있는 단어) 그 품사의 뜻 중 하나와 유사도 90% 이상이면 정답.
 * @param {{ pos: string, meanings: string[] }[]} groups senseGroups 결과
 * @param {{ pos?: string, text: string } | string} response
 * @returns {{ correct: boolean, rate: number, posOk: boolean, needPos: boolean, best: string }}
 */
export function gradeMeaningAnswer(groups, response) {
  const r = typeof response === 'string' ? { text: response } : response || { text: '' };
  const needPos = groups.some((g) => g.pos && g.pos !== 'other');
  let best = { rate: 0, posOk: false, best: '' };
  for (const g of groups) {
    const posOk = !needPos || g.pos === 'other' || g.pos === r.pos;
    for (const m of g.meanings) {
      const rate = meaningSimilarity(r.text, m);
      // 품사가 맞는 쪽을 먼저, 같으면 유사도가 높은 쪽
      if ((posOk && !best.posOk) || (posOk === best.posOk && rate > best.rate)) best = { rate, posOk, best: m };
    }
  }
  return { correct: best.posOk && best.rate >= MEANING_PASS, rate: best.rate, posOk: best.posOk, needPos, best: best.best };
}

/** 대표 뜻(첫 뜻 전체). */
export const primaryMeaning = (vocab) => (vocab.senses || []).find((s) => s.ko)?.ko || '';

/** ISO 시각 → 로컬 날짜 'YYYY-MM-DD'. */
const localDate = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** 시드 난수 섞기(Fisher–Yates). */
export function shuffleWith(list, rand) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * 출제 대상 선택(WQZ-002~004).
 * 처리 순서: 레이블(합집합/교집합, 단어 중복 없음) → 범위(전체·등록 기간·오답률 상위 n·미학습·복습할 단어) → 순서(무작위·등록순) → 개수.
 * @param {{ vocab: any, labelIds: string[], stats: { total: number, correct: number, rate: number|null } }[]} items listVocabulary() 결과
 * @param {{ labels?: string[], mode?: 'or'|'and', range?: 'all'|'period'|'wrong'|'unlearned'|'due', from?: string, to?: string, top?: number,
 *   count?: number|'all', order?: 'random'|'date', now?: Date }} opt  range 'due' = 복습할 단어(next_review_at ≤ 지금, SRS-STA-006)
 * @param {() => number} [rand]
 * @returns {any[]} 단어 레코드
 */
export function selectQuizWords(items, opt = {}, rand = Math.random) {
  const labels = opt.labels || [];
  const seen = new Set();
  let list = items.filter((x) => {
    if (seen.has(x.vocab.id)) return false;
    seen.add(x.vocab.id);
    if (!labels.length) return true;
    const set = new Set(x.labelIds);
    return opt.mode === 'and' ? labels.every((l) => set.has(l)) : labels.some((l) => set.has(l));
  });
  switch (opt.range) {
    case 'period':
      list = list.filter((x) => { const d = localDate(x.vocab.created_at); return (!opt.from || d >= opt.from) && (!opt.to || d <= opt.to); });
      break;
    case 'unlearned':
      list = list.filter((x) => !x.stats.total);
      break;
    case 'due': {
      const at = (opt.now || new Date()).toISOString();
      list = list.filter((x) => x.vocab.next_review_at && x.vocab.next_review_at <= at);
      break;
    }
    case 'wrong': {
      // 학습 기록이 있는 단어만, 오답률 높은 순(같으면 오답 수 많은 순 → 표제어순) 상위 n개
      const wrongRate = (x) => (x.stats.total - x.stats.correct) / x.stats.total;
      list = list.filter((x) => x.stats.total > 0)
        .sort((a, b) => wrongRate(b) - wrongRate(a) || (b.stats.total - b.stats.correct) - (a.stats.total - a.stats.correct) || a.vocab.lemma.localeCompare(b.vocab.lemma))
        .slice(0, Math.max(1, opt.top || 10));
      break;
    }
    default: break;
  }
  const words = list.map((x) => x.vocab);
  const ordered = opt.order === 'date'
    ? words.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
    : shuffleWith(words, rand);
  const n = opt.count === 'all' || opt.count == null ? ordered.length : Math.max(WQZ_LIMITS.countMin, Math.min(WQZ_LIMITS.countMax, Math.round(opt.count)));
  return ordered.slice(0, n);
}

const POSSESSIVE = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their', 'thy', 'one\'s']);

/**
 * 문장에서 표제어(활용형 포함)가 나오는 구간(WQZ-007). 숙어는 단어마다 원형을 맞춰 보고,
 * one's·oneself 자리는 소유격·재귀 대명사와 맞춘다.
 * @param {string} text
 * @param {string} lemma 소문자 표제어(공백으로 단어 구분)
 * @param {(w: string) => string[]} lemmaOf 원형 후보
 * @returns {{ start: number, end: number } | null}
 */
export function findTermSpan(text, lemma, lemmaOf) {
  const toks = wordTokens(text);
  const parts = lemma.split(' ').filter(Boolean);
  if (!parts.length) return null;
  const fits = (tok, p) => {
    const w = normalizeWord(tok.text);
    if (p === "one's") return POSSESSIVE.has(w) || /'s$/i.test(tok.text.replace(/’/g, "'"));
    if (p === 'oneself') return /sel(f|ves)$/.test(w);
    return w === p || tok.text.toLowerCase() === p || lemmaOf(tok.text).includes(p);
  };
  for (let i = 0; i + parts.length <= toks.length; i++) {
    if (parts.every((p, j) => fits(toks[i + j], p))) return { start: toks[i].start, end: toks[i + parts.length - 1].end };
  }
  return null;
}

/**
 * 문맥 문제 재료: 연결된 문맥 문장 → 없으면 사전 예문(WQZ-007 ②). 표제어가 실제로 나오는 문장만 쓴다.
 * @param {any} vocab
 * @param {{ sentence_snapshot: string }[]} contexts
 * @param {(w: string) => string[]} lemmaOf
 * @param {() => number} rand
 * @returns {{ text: string, start: number, end: number, source: 'context'|'example' } | null}
 */
export function contextSentence(vocab, contexts, lemmaOf, rand) {
  const tryList = (texts, source) => {
    for (const text of shuffleWith(texts, rand)) {
      const span = findTermSpan(text, vocab.lemma, lemmaOf);
      if (span) return { text, ...span, source };
    }
    return null;
  };
  return tryList((contexts || []).map((c) => c.sentence_snapshot).filter(Boolean), 'context')
    || tryList((vocab.senses || []).flatMap((s) => s.examples || []).filter(Boolean), 'example');
}

/**
 * 문제 하나.
 * @typedef {{ key: string, vocabulary_id: string, type: 'meaning'|'word'|'context', format: 'input'|'choice',
 *   term: string, phonetic: string, meanings: string[], choices: string[] | null, answer: string,
 *   sentence: { text: string, start: number, end: number, source: 'context'|'example' } | null, fallback: boolean }} WordQuestion
 */

/**
 * 4지선다 보기(WQZ-005): 정답 + 다른 단어의 대표 뜻 3개. 정답의 어느 뜻과도 같지 않고 보기끼리 겹치지 않는다(koKey 기준).
 * 모자라면 null(입력형으로 낸다).
 * @param {any} vocab
 * @param {any[]} pool 보기 후보 단어(단어장 전체)
 * @param {() => number} rand
 */
export function meaningChoices(vocab, pool, rand) {
  const answer = primaryMeaning(vocab);
  if (!answer) return null;
  const used = new Set(meaningsOf(vocab).map(koKey));
  const picks = [];
  for (const v of shuffleWith(pool, rand)) {
    if (v.id === vocab.id) continue;
    const m = primaryMeaning(v);
    const k = koKey(m);
    if (!k || used.has(k)) continue;
    used.add(k);
    picks.push(m);
    if (picks.length === WQZ_LIMITS.choices - 1) break;
  }
  if (picks.length < WQZ_LIMITS.choices - 1) return null;
  return shuffleWith([answer, ...picks], rand);
}

/**
 * 출제 단어 → 문제 목록. 유형은 고른 유형을 무작위 순서로 돌아가며 배정하고,
 * 문맥 문장·예문이 없으면 문맥 유형 대신 다른 고른 유형(없으면 뜻 입력)으로 낸다. 한국어 뜻이 없으면 뜻·단어 유형을 낼 수 없어 문맥형, 그것도 없으면 뺀다.
 * @param {any[]} words
 * @param {{ types: string[], meaningFormat?: 'input'|'choice' }} opt
 * @param {{ pool: any[], contextsOf: (vocabId: string) => any[], lemmaOf: (w: string) => string[], rand: () => number }} env
 * @returns {WordQuestion[]}
 */
export function buildWordQuestions(words, opt, env) {
  const types = (opt.types || []).filter((x) => WQZ_TYPES.includes(x));
  const cycle = shuffleWith(types.length ? types : ['meaning'], env.rand);
  const out = [];
  words.forEach((v, i) => {
    const meanings = meaningsOf(v);
    const want = cycle[i % cycle.length];
    const order = [want, ...cycle.filter((x) => x !== want), 'meaning'];
    let q = null;
    for (const type of order) {
      q = makeQuestion(v, type, meanings, opt, env);
      if (q) { q.fallback = type !== want; break; }
    }
    if (!q) q = makeQuestion(v, 'context', meanings, opt, env);
    if (q) out.push(q);
  });
  return out;
}

function makeQuestion(v, type, meanings, opt, env) {
  const base = { key: `${v.id}:${type}`, vocabulary_id: v.id, type, format: 'input', term: v.display, phonetic: v.phonetic || '',
    meanings, choices: null, answer: '', sentence: null, fallback: false };
  if (type === 'meaning') {
    if (!meanings.length) return null;
    const choices = opt.meaningFormat === 'choice' ? meaningChoices(v, env.pool, env.rand) : null;
    return { ...base, format: choices ? 'choice' : 'input', choices, answer: primaryMeaning(v) };
  }
  if (type === 'word') return meanings.length ? { ...base, answer: v.display } : null;
  const sentence = contextSentence(v, env.contextsOf(v.id), env.lemmaOf, env.rand);
  return sentence ? { ...base, sentence, answer: sentence.text.slice(sentence.start, sentence.end) } : null;
}

/**
 * 채점(WQZ-008).
 * @param {WordQuestion} q
 * @param {string} response
 */
export function gradeWordAnswer(q, response) {
  const r = String(response ?? '');
  if (!r.trim()) return false;
  if (q.type === 'meaning') {
    if (q.format === 'choice') return r === q.answer;
    const k = koKey(r);
    return !!k && q.meanings.some((m) => koKey(m) === k);
  }
  if (q.type === 'word') return [q.answer, q.term].some((a) => enKey(a) === enKey(r));
  return enKey(r) === enKey(q.answer);
}

/**
 * 단어 학습 세션(WQZ-009/010): 문제를 차례로 내고, 오답은 세션 말미에 다시 낸다(단어당 최대 retry회, 맞히면 그만).
 * 요약은 본 출제(round 0) 기준: 문제 수·정답 수·정답률·오답 목록. 말미 재출제 결과는 따로 센다.
 */
export class WordQuizSession {
  /**
   * @param {WordQuestion[]} questions
   * @param {{ retry?: number, clock?: () => number }} [opt]
   */
  constructor(questions, opt = {}) {
    this.questions = questions;
    this.retry = Math.max(0, Math.min(WQZ_LIMITS.retryMax, opt.retry ?? WQZ_LIMITS.retryMax));
    this.clock = opt.clock || (() => Date.now());
    /** @type {{ q: WordQuestion, round: number }[]} */
    this.queue = questions.map((q) => ({ q, round: 0 }));
    this.pos = 0;
    /** @type {{ q: WordQuestion, round: number, response: string, correct: boolean, accepted: boolean, ms: number, at: number }[]} */
    this.attempts = [];
    this.shownAt = this.clock();
  }

  /** 현재 문제(없으면 null = 끝). */
  get current() { return this.queue[this.pos] || null; }
  /** 끝났는가. */
  get done() { return this.pos >= this.queue.length; }
  /** 현재 문제를 보여 준 시각(응답 시간 기준). */
  show() { this.shownAt = this.clock(); }

  /**
   * 답하기. 틀렸고 재출제 횟수가 남으면 말미에 다시 넣는다.
   * @param {string} response
   */
  answer(response) {
    const cur = this.current;
    if (!cur) throw new Error('session done');
    const at = this.clock();
    const correct = gradeWordAnswer(cur.q, response);
    const att = { q: cur.q, round: cur.round, response: String(response ?? ''), correct, accepted: false, ms: Math.max(0, at - this.shownAt), at };
    this.attempts.push(att);
    if (!correct && cur.round < this.retry) this.queue.push({ q: cur.q, round: cur.round + 1 });
    return att;
  }

  /** 마지막 응답을 "정답으로 인정"(WQZ-008 ②): 정답 처리하고 그 문제의 재출제를 거둔다. */
  accept() {
    const att = this.attempts.at(-1);
    if (!att || att.correct) return att;
    att.correct = true;
    att.accepted = true;
    const k = this.queue.findIndex((x, i) => i > this.pos && x.q === att.q);
    if (k > 0) this.queue.splice(k, 1);
    return att;
  }

  /** 다음 문제로. */
  next() { this.pos++; this.show(); return this.current; }

  /** 진행 위치: 본 출제 n/N 또는 재출제 m/M. */
  progress() {
    const n = this.questions.length;
    return { index: this.pos, total: this.queue.length, main: n, inRetry: this.pos >= n };
  }

  /** 세션 요약(WQZ-009). */
  summary() {
    const first = this.attempts.filter((a) => a.round === 0);
    const correct = first.filter((a) => a.correct).length;
    const total = this.questions.length;
    const wrong = first.filter((a) => !a.correct).map((a) => a.q);
    const retried = this.attempts.filter((a) => a.round > 0);
    const recovered = new Set(retried.filter((a) => a.correct).map((a) => a.q.key));
    return { total, answered: first.length, correct, rate: total ? Math.round((correct / total) * 100) : 0, wrong,
      retries: retried.length, recovered: wrong.filter((q) => recovered.has(q.key)).length };
  }
}

/**
 * 시도 → word_quiz_results 레코드(WQZ-011).
 * @param {{ q: WordQuestion, round: number, response: string, correct: boolean, accepted: boolean, ms: number, at: number }} att
 * @param {string} sessionId
 * @param {string} id
 */
export function wordResultRecord(att, sessionId, id) {
  return { id, session_id: sessionId, vocabulary_id: att.q.vocabulary_id, quiz_type: att.q.type, format: att.q.format,
    response: att.response, is_correct: att.correct, accepted: att.accepted, response_ms: att.ms, round: att.round,
    created_at: new Date(att.at).toISOString() };
}
