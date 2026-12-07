/**
 * 빈칸 문제(SRS-BLK-001~009): 토큰화, 자동 생성(개수·형태·난이도), 직접 지정, 채점, 힌트.
 *
 * 빈칸 위치는 문장을 공백으로 나눈 토큰 번호 [s, e](양끝 포함)로 저장한다(BLK-009 "빈칸 토큰 위치").
 * 토큰의 앞뒤 문장부호는 빈칸 밖에 남기고, 빈칸 정답은 첫 토큰 단어 시작 ~ 끝 토큰 단어 끝의 원문이다.
 *
 * 자동 생성 처리 로직:
 * 1. 빈칸 개수 = 고정 개수(1~10) 또는 단어 수 × 비율(10~100%, 반올림, 최소 1).
 * 2. 후보 단어와 우선순위를 난이도로 정한다(BLK-004).
 *    - 하: 모든 단어(불용어 포함). 문장 앞 1/2 위치, 4자 이하 단어를 앞세운다.
 *    - 중: 명사·동사(불용어 제외). 무작위 순서.
 *    - 상: 명사·동사·형용사·부사(불용어 제외). 6자 이상, 문장 뒤 1/2 위치를 앞세운다.
 *    같은 우선순위 안에서는 시드 난수로 섞는다(같은 시드 = 같은 문제, BLK-009).
 * 3. 형태별로 후보를 차례로 놓는다(BLK-003).
 *    - 한 단어: 빈칸마다 1단어(겹침만 금지).
 *    - 연속 구간: 후보 단어를 포함하는 인접 L단어(2~5). 다른 빈칸과 겹치거나 맞닿지 않게 한다(맞닿으면 한 칸처럼 보인다).
 *    - 분산: 1단어씩, 다른 빈칸과 인접하지 않게(인접 0건).
 *    - 혼합: 빈칸마다 한 단어(분산 규칙)·연속 구간 중 무작위.
 * 4. 놓을 수 없으면 가능한 최대 개수로 멈추고 부족(short)을 알린다.
 */
import { tagWords, STOPWORDS, POS_GROUPS } from './pos.js';
import { wordKey } from './compare.js';

/** 빈칸 규모 제한(파라미터 P-14, SRS-BLK-002/003). */
export const BLANK_LIMITS = Object.freeze({ perSentence: 10, spanMin: 2, spanMax: 5 });
export const BLANK_FORMS = Object.freeze(['single', 'span', 'scatter', 'mixed']);

/**
 * @typedef {{ raw: string, start: number, core: string, coreStart: number, coreEnd: number, word: boolean }} BlankToken
 * @typedef {{ s: number, e: number }} Blank 토큰 번호 범위(양끝 포함)
 * @typedef {{ mode: 'count'|'ratio', count: number, ratio: number, form: string, spanLen: number, difficulty: 'low'|'mid'|'high' }} BlankOptions
 */

/**
 * 문장을 공백 단위 토큰으로 나눈다. 단어 부분(core)은 앞뒤 문장부호를 뺀 영문자·숫자 구간.
 * @param {string} text
 * @returns {BlankToken[]}
 */
export function blankTokens(text) {
  const out = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[0];
    const a = raw.search(/[A-Za-z0-9]/);
    let b = raw.length;
    while (b > 0 && !/[A-Za-z0-9]/.test(raw[b - 1])) b--;
    const word = a !== -1;
    out.push({ raw, start: m.index, core: word ? raw.slice(a, b) : '', coreStart: m.index + (word ? a : 0), coreEnd: m.index + (word ? b : 0), word });
  }
  return out;
}

/**
 * 빈칸의 정답(원문 그대로).
 * @param {string} text
 * @param {BlankToken[]} toks
 * @param {Blank} b
 */
export function blankAnswer(text, toks, b) {
  return text.slice(toks[b.s].coreStart, toks[b.e].coreEnd);
}

/** 문자열 해시(FNV-1a 32비트) — 시드 계산용. */
export function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * 시드 난수(mulberry32). 같은 시드는 같은 수열을 낸다.
 * @param {number | string} seed
 * @returns {() => number} [0, 1)
 */
export function seededRandom(seed) {
  let a = typeof seed === 'string' ? hashString(seed) : seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 난수로 섞은 사본(Fisher–Yates).
 * @template T
 * @param {T[]} xs
 * @param {() => number} rand
 * @returns {T[]}
 */
export function shuffled(xs, rand) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 목표 빈칸 개수(BLK-003).
 * @param {number} wordCount
 * @param {BlankOptions} opt
 */
export function blankTarget(wordCount, opt) {
  if (!wordCount) return 0;
  if (opt.mode === 'ratio') return Math.max(1, Math.round((wordCount * opt.ratio) / 100));
  return Math.min(opt.count, BLANK_LIMITS.perSentence);
}

/**
 * 난이도별 후보 단어 번호(단어 순번, 우선순위 순).
 * @param {BlankToken[]} words 단어 토큰만
 * @param {'low'|'mid'|'high'} difficulty
 * @param {() => number} rand
 * @returns {number[]}
 */
export function blankCandidates(words, difficulty, rand) {
  const n = words.length;
  const tags = tagWords(words.map((w) => w.core));
  const idx = shuffled(words.map((_, i) => i), rand); // 같은 점수 안의 순서를 섞는다
  const isStop = (i) => STOPWORDS.has(words[i].core.toLowerCase().replace(/’/g, "'"));
  if (difficulty === 'low') {
    const score = (i) => (i < n / 2 ? 2 : 0) + (words[i].core.length <= 4 ? 1 : 0);
    return idx.sort((a, b) => score(b) - score(a));
  }
  const group = POS_GROUPS[difficulty === 'high' ? 'high' : 'mid'];
  const ok = idx.filter((i) => !isStop(i) && group.has(tags[i]) && /[A-Za-z]/.test(words[i].core));
  if (difficulty === 'mid') return ok;
  const score = (i) => (words[i].core.length >= 6 ? 2 : 0) + (i >= n / 2 ? 1 : 0);
  return ok.sort((a, b) => score(b) - score(a));
}

/**
 * 빈칸 자동 생성(BLK-001/003/004).
 * @param {string} text 문장
 * @param {BlankOptions} opt
 * @param {() => number} rand
 * @returns {{ blanks: Blank[], target: number, short: boolean }}
 */
export function generateBlanks(text, opt, rand) {
  const toks = blankTokens(text);
  const wordTok = toks.map((t, i) => (t.word ? i : -1)).filter((i) => i >= 0); // 단어 순번 → 토큰 번호
  const words = wordTok.map((i) => toks[i]);
  const n = words.length;
  const target = blankTarget(n, opt);
  const cands = blankCandidates(words, opt.difficulty, rand);
  const used = new Array(n).fill(false);
  /** @type {[number, number][]} 단어 순번 범위 */
  const placed = [];
  const free = (a, b, gap) => {
    for (let i = a - gap; i <= b + gap; i++) if (i >= 0 && i < n && used[i]) return false;
    return a >= 0 && b < n;
  };
  const spanLen = Math.max(BLANK_LIMITS.spanMin, Math.min(BLANK_LIMITS.spanMax, opt.spanLen || 2));
  for (const c of cands) {
    if (placed.length >= target) break;
    const form = opt.form === 'mixed' ? (rand() < 0.5 ? 'scatter' : 'span') : opt.form;
    let range = null;
    if (form === 'span' && n >= 2) {
      const L = Math.min(spanLen, n);
      // 후보 단어를 포함하는 구간 중 가장 앞의 빈 자리(후보에서 시작 → 왼쪽으로 밀기)
      for (let a = c; a >= c - L + 1 && !range; a--) if (free(a, a + L - 1, 1)) range = [a, a + L - 1];
    } else if (form === 'single' || form === 'span') {
      if (free(c, c, 0)) range = [c, c];
    } else if (free(c, c, 1)) range = [c, c]; // scatter·mixed의 한 단어: 인접 금지
    if (!range) continue;
    for (let i = range[0]; i <= range[1]; i++) used[i] = true;
    placed.push(range);
  }
  const blanks = placed.sort((a, b) => a[0] - b[0]).map(([a, b]) => ({ s: wordTok[a], e: wordTok[b] }));
  return { blanks, target, short: blanks.length < target };
}

/**
 * 직접 지정: 한 단어 탭(BLK-002). 이미 빈칸이면 해제, 아니면 추가(문장당 10개 제한).
 * @param {Blank[]} blanks
 * @param {number} tok 토큰 번호
 * @returns {{ blanks: Blank[], error?: string }}
 */
export function toggleBlank(blanks, tok) {
  const hit = blanks.find((b) => tok >= b.s && tok <= b.e);
  if (hit) return { blanks: blanks.filter((b) => b !== hit) };
  if (blanks.length >= BLANK_LIMITS.perSentence) return { blanks, error: 'blank.err.limit' };
  return { blanks: [...blanks, { s: tok, e: tok }].sort((a, b) => a.s - b.s) };
}

/**
 * 직접 지정: 연속 구간(시작~끝 토큰, 2~5단어). 겹치는 기존 빈칸은 구간으로 합친다.
 * @param {Blank[]} blanks
 * @param {BlankToken[]} toks
 * @param {number} a
 * @param {number} b
 * @returns {{ blanks: Blank[], error?: string }}
 */
export function addSpan(blanks, toks, a, b) {
  const s = Math.min(a, b);
  const e = Math.max(a, b);
  const words = toks.slice(s, e + 1).filter((x) => x.word).length;
  if (words < BLANK_LIMITS.spanMin || words > BLANK_LIMITS.spanMax) return { blanks, error: 'blank.err.span' };
  const rest = blanks.filter((x) => x.e < s || x.s > e);
  if (rest.length >= BLANK_LIMITS.perSentence) return { blanks, error: 'blank.err.limit' };
  return { blanks: [...rest, { s, e }].sort((x, y) => x.s - y.s) };
}

/**
 * 빈칸 답 비교(BLK-006): 앞뒤 공백 제거·대소문자 무시(문장부호도 무시).
 * 엄격 모드는 대소문자·문장부호를 구분한다(’ → ' 와 연속 공백만 통일).
 * @param {string} answer
 * @param {string} input
 * @param {boolean} [strict]
 */
export function blankCorrect(answer, input, strict = false) {
  const norm = (s) => String(s || '').replace(/[‘’ʼ]/g, "'").trim().replace(/\s+/g, ' ');
  if (strict) return norm(answer) === norm(input) && norm(input) !== '';
  const keys = (s) => norm(s).split(/[\s—–]+/).map((w) => wordKey(w)).filter(Boolean).join(' ');
  const k = keys(input);
  return k !== '' && k === keys(answer);
}

/**
 * 문장 하나의 빈칸 채점.
 * @param {string[]} answers 빈칸별 정답
 * @param {string[]} inputs 빈칸별 입력
 * @param {boolean} [strict]
 * @returns {{ ok: boolean[], correct: number, total: number, rate: number }} rate: 문장별 정답률(%)
 */
export function gradeBlanks(answers, inputs, strict = false) {
  const ok = answers.map((a, i) => blankCorrect(a, inputs[i], strict));
  const correct = ok.filter(Boolean).length;
  return { ok, correct, total: answers.length, rate: answers.length ? Math.round((correct / answers.length) * 1000) / 10 : 0 };
}

/**
 * 정답 힌트(BLK-007). 1단계: 첫 글자, 2단계: 글자 수와 첫·끝 글자. 3단계(문장 음성)는 화면이 재생한다.
 * @param {string} answer
 * @param {1|2} level
 * @returns {{ first: string, last?: string, length?: number }}
 */
export function blankHint(answer, level) {
  const letters = answer.replace(/\s+/g, ' ');
  return level === 1 ? { first: letters[0] } : { first: letters[0], last: letters.at(-1), length: letters.replace(/ /g, '').length };
}

/**
 * 단계 ⑨의 빈칸 문제 생성 옵션(단계 조건 settings.blanks → BlankOptions).
 * @param {any} b settings.blanks
 * @returns {BlankOptions}
 */
export const blankOptions = (b) => ({ mode: b.mode, count: b.count, ratio: b.ratio, form: b.form, spanLen: b.spanLen, difficulty: b.difficulty });

/**
 * 단계·문장의 자동 빈칸(같은 단계 시드 + 문장 ID + 조건이면 항상 같은 결과, BLK-009).
 * @param {{ settings: { blanks: any } }} step
 * @param {{ id: string, text: string }} sentence
 */
export function autoBlanksFor(step, sentence) {
  const b = step.settings.blanks;
  const key = [b.seed, sentence.id, b.mode, b.count, b.ratio, b.form, b.spanLen, b.difficulty].join(':');
  return generateBlanks(sentence.text, blankOptions(b), seededRandom(key));
}

/** 자동 빈칸이 조건과 맞는지 확인하는 키(조건이 바뀌면 자동 문제를 다시 만든다). */
export const blankGenKey = (b) => [b.seed, b.mode, b.count, b.ratio, b.form, b.spanLen, b.difficulty].join(':');

/**
 * 단계의 문장별 빈칸 문제를 맞춘다(편집 화면 저장 전): 대상에서 빠진 문장은 지우고, 없거나 조건이 바뀐 자동 문제는 다시 만든다.
 * 직접 지정(manual) 문제는 유지한다.
 * @param {any} step blank_items: { [sentenceId]: { blanks, manual, gen, answer } } — answer: 빈칸 정답(' / '로 이음)
 * @param {Map<string, { id: string, text: string }>} byId
 * @returns {boolean} 바뀌었으면 true
 */
export function syncStepBlanks(step, byId) {
  const items = step.blank_items || {};
  const gen = blankGenKey(step.settings.blanks);
  const next = {};
  let changed = !step.blank_items;
  for (const sid of step.sentence_ids) {
    const s = byId.get(sid);
    if (!s) continue;
    const cur = items[sid];
    const keep = cur && (cur.manual || cur.gen === gen);
    const item = keep ? cur : { blanks: autoBlanksFor(step, s).blanks, manual: false, gen };
    const toks = blankTokens(s.text);
    const answer = item.blanks.map((x) => blankAnswer(s.text, toks, x)).join(' / ');
    if (!keep || item.answer !== answer) changed = true;
    next[sid] = { ...item, answer };
  }
  if (Object.keys(items).some((k) => !(k in next))) changed = true;
  step.blank_items = next;
  return changed;
}

/**
 * 학습 시 문장의 빈칸 문제: 저장된 문제가 있으면 그대로, 없으면 같은 규칙으로 생성한다.
 * @param {any} step
 * @param {{ id: string, text: string }} sentence
 * @returns {{ blanks: Blank[], answers: string[], tokens: BlankToken[] }}
 */
export function stepBlanksFor(step, sentence) {
  const tokens = blankTokens(sentence.text);
  const saved = step.blank_items?.[sentence.id]?.blanks;
  const valid = saved && saved.every((b) => b.s <= b.e && b.e < tokens.length && tokens[b.s].word && tokens[b.e].word);
  const blanks = valid ? saved : autoBlanksFor(step, sentence).blanks;
  return { blanks, tokens, answers: blanks.map((b) => blankAnswer(sentence.text, tokens, b)) };
}
