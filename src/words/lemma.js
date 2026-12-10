/**
 * 단어 정규화·원형 복원(SRS-DIC-002)과 구의 원형 후보(SRS-DIC-008).
 *
 * 처리 로직:
 * 1. 정규화: 둥근 따옴표 → ', 앞뒤 문장부호 제거, 소유격 's / s' 제거, 소문자화.
 * 2. 원형 후보 = 활용형 사전(lemmas.json: went → go, studies → study, children → child)
 *    → 없으면 고어 표(begat → beget, spake → speak) → 없으면 접미사 규칙(-ies/-ied → y, -es/-s, -ed/-ing의 e 복원·자음 중복 제거, -er/-est)
 *    중 사전에 있는 것 → 없으면 하이픈을 뺀 형태(battle-field → battlefield). 마지막에 원래 형태(사전에 따로 있을 때: running "달리기").
 *    단, 접미사 규칙 후보만 있고 원래 형태가 표제어면 원래 형태가 먼저다(his ≠ hi + s).
 * 3. 구: 단어마다 [원래 형태, 원형 후보…]를 두고(소유격 대명사 → one's, 재귀대명사 → oneself 포함)
 *    조합을 만들어 표제어와 대조한다(brought forth → bring forth). 조합 수는 상한을 둔다.
 */

/** 단어 토큰(문자 위치 포함). 하이픈·아포스트로피로 이어진 단어는 하나로 본다. */
const WORD_RE = /[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g;

/**
 * 문장 안 단어 토큰.
 * @param {string} text
 * @returns {{ text: string, start: number, end: number }[]}
 */
export function wordTokens(text) {
  const out = [];
  for (const m of text.matchAll(WORD_RE)) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/**
 * 비교용 형태: 소문자, 둥근 따옴표 → ', 앞뒤 비단어 문자·소유격 제거.
 * @param {string} word
 */
export function normalizeWord(word) {
  let w = String(word || '').replace(/[’‘]/g, "'").trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  w = w.replace(/'s$/i, '');
  return w.toLowerCase();
}

/** 활용형 사전에 없는 고어·성경 어형(암송 원문에 자주 나옴). */
const ARCHAIC = Object.freeze({
  begat: 'beget', begot: 'beget', spake: 'speak', brake: 'break', bare: 'bear', sware: 'swear', clave: 'cleave',
  hast: 'have', hath: 'have', hadst: 'have', art: 'be', wast: 'be', wert: 'be', doth: 'do', dost: 'do', didst: 'do',
  shalt: 'shall', wilt: 'will', canst: 'can', couldst: 'could', shouldst: 'should', wouldst: 'would', mayest: 'may',
  saith: 'say', goeth: 'go', cometh: 'come', knoweth: 'know', maketh: 'make', giveth: 'give', taketh: 'take', loveth: 'love',
  thee: 'thou', thy: 'thou', thine: 'thou', ye: 'you', whosoever: 'whoever', whatsoever: 'whatever',
});

/**
 * 접미사 규칙 후보(사전 확인 전).
 * @param {string} w 정규화된 단어
 */
export function suffixCandidates(w) {
  const out = [];
  const add = (x) => { if (x && x.length > 1 && x !== w && !out.includes(x)) out.push(x); };
  const undouble = (x) => (/([b-df-hj-np-tv-z])\1$/.test(x) ? x.slice(0, -1) : null);
  if (/ies$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/ied$/.test(w)) add(w.slice(0, -3) + 'y');
  if (/ying$/.test(w)) add(w.slice(0, -4) + 'ie');
  if (/(s|x|z|ch|sh|o)es$/.test(w)) add(w.slice(0, -2));
  if (/[^s]s$/.test(w)) add(w.slice(0, -1));
  if (/(eth|est)$/.test(w)) { const b = w.slice(0, -3); add(b); add(b + 'e'); } // 고어 3인칭·2인칭 어미
  for (const suf of ['ed', 'ing', 'er', 'est']) {
    if (!w.endsWith(suf) || w.length <= suf.length + 2) continue;
    const b = w.slice(0, -suf.length);
    add(b); add(b + 'e'); add(undouble(b));
    if (/i$/.test(b) && suf !== 'ing') add(b.slice(0, -1) + 'y');
  }
  if (/'d$|n't$/.test(w)) add(w.replace(/'d$|n't$/, ''));
  // -ly 부사 → 형용사(nobly → noble, happily → happy, basically → basic, quickly → quick)
  if (/ly$/.test(w) && w.length > 4) {
    if (/ily$/.test(w)) add(w.slice(0, -3) + 'y');
    if (/bly$|ply$|tly$|dly$/.test(w)) add(w.slice(0, -1) + 'e');
    if (/ically$/.test(w)) add(w.slice(0, -4));
    add(w.slice(0, -2));
  }
  return out;
}

/**
 * 원형 후보(앞일수록 우선). 사전에 있는 것만 남기되, 하나도 없으면 정규화한 단어를 돌려준다.
 * @param {string} word 원문 단어
 * @param {{ lemmas: Record<string, string | string[]>, has: (w: string) => boolean }} dict
 * @returns {string[]}
 */
export function lemmaCandidates(word, dict) {
  const w = normalizeWord(word);
  if (!w) return [];
  const out = [];
  const add = (x) => { if (x && !out.includes(x)) out.push(x); };
  const listed = dict.lemmas[w];
  if (listed) for (const x of [listed].flat()) add(x);
  if (ARCHAIC[w]) add(ARCHAIC[w]);
  if (!out.length) for (const x of suffixCandidates(w)) if (dict.has(x)) add(x);
  // 하이픈 표기 변이(battle-field → battlefield, to-day → today)
  if (!out.length && w.includes('-') && !dict.has(w)) {
    const joined = w.replace(/-/g, '');
    if (dict.has(joined)) add(joined); else for (const x of suffixCandidates(joined)) if (dict.has(x)) add(x);
  }
  const known = out.filter((x) => dict.has(x));
  const unknown = out.filter((x) => !dict.has(x));
  // 활용형 사전·고어 표에 없고 접미사 규칙으로만 만든 후보는 추측이다. 원래 형태가 그 자체로 표제어면
  // 원래 형태를 먼저 둔다(his → hi "안녕", news → new, yes → ye, gas → ga 같은 오복원 방지).
  const guessed = !listed && !ARCHAIC[w];
  const res = guessed && dict.has(w) ? [w, ...known] : [...known];
  if (dict.has(w) && !res.includes(w)) res.push(w);
  if (!res.length) res.push(...unknown, w);
  return [...new Set(res)];
}

const POSSESSIVE = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their', 'thy']);
const REFLEXIVE = new Set(['myself', 'yourself', 'himself', 'herself', 'itself', 'ourselves', 'yourselves', 'themselves', 'thyself']);
/** 구 조합 상한(단어 5개 × 후보 몇 개면 충분). */
const MAX_COMBOS = 64;

/**
 * 구의 표제어 후보(원래 형태 먼저, 이어서 원형 조합).
 * @param {string[]} words 원문 단어(2~5개)
 * @param {{ lemmas: Record<string, string | string[]>, has: (w: string) => boolean }} dict
 * @returns {string[]}
 */
export function phraseCandidates(words, dict) {
  const options = words.map((x) => {
    const w = String(x).replace(/[’‘]/g, "'").toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9']+$/g, '');
    const opts = [w];
    const listed = dict.lemmas[w];
    if (listed) opts.push(...[listed].flat());
    else if (ARCHAIC[w]) opts.push(ARCHAIC[w]);
    else opts.push(...suffixCandidates(w).filter((c) => dict.has(c)).slice(0, 2));
    if (POSSESSIVE.has(w)) opts.push("one's");
    if (REFLEXIVE.has(w)) opts.push('oneself');
    return [...new Set(opts)];
  });
  let combos = [''];
  for (const opts of options) {
    const next = [];
    for (const c of combos) for (const o of opts) { if (next.length < MAX_COMBOS) next.push(c ? `${c} ${o}` : o); }
    combos = next;
  }
  return [...new Set(combos)];
}
