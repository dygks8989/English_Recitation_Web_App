/**
 * 내장 사전 뜻 다듬기(SRS-DIC-003)와 문맥 품사 순서(SRS-DIC-002).
 *
 * 처리 로직:
 * 1. cleanKo: 원본 뜻 문자열의 표시용 정리 — 문법 설명형 대명사 뜻("삼인칭 남성 여격 … '그에게', '그를'")은 따옴표 안 뜻만,
 *    "(부록: …)"·«분야» 꼬리표·〔영어 설명〕·"~ (in sth/sb)" 문형 표기·영어로만 된 괄호·앞쪽 문법 꼬리표("(타동사)")를 지우고,
 *    세미콜론을 쉼표로, 짝이 안 맞는 괄호와 앞뒤 문장부호를 정리한다.
 * 2. refineSenses: 정리 후 빈 뜻은 버리고, 설명문형 뜻(알파벳 글자 이름, "~의 비교급", "~을 나타낼 때 씀" 등)은 뒤로 보낸다.
 *    대표 뜻 보정표(PRIMARY)가 있으면 그 뜻을 맨 앞에 두고 같은 품사·같은 첫 뜻은 겹치지 않게 뺀다.
 * 3. orderByPos: 문장 속 품사(태거 태그)에 맞는 품사의 뜻을 앞으로(같은 순위 안에서는 원래 순서 유지).
 */
import { normalizePos } from './provider.js';
import { PRIMARY } from './supplement.js';

/** 설명문형(뜻이 아니라 문법·글자 설명) — 다른 뜻이 있으면 뒤로. */
const META = /알파벳|비교급|최상급|과거분사|과거 및|과거형|복수형|나타낼 때|나타냄|쓰인다|대신에 쓰이는|함께 쓰여|줄여 부르는|줄어든 꼴|흔히 복수형/;
/** 문법 꼬리표(앞에 붙은 괄호). */
const LEAD_TAG = /^\s*\((?:타동사|자동사|타|자|속어|격식|비격식|주로 비격식|구어|한정적 형용사|가산\/불가산|가산|불가산|보통 [^)]*|주로 [^)]*)\)\s*/;

/**
 * 표시용 한국어 뜻 정리.
 * @param {string} ko
 * @returns {string}
 */
export function cleanKo(ko) {
  let s = String(ko || '').normalize('NFC');
  // 대명사 문법 설명: 따옴표 안 뜻만
  if (/인칭|대명사/.test(s)) {
    const q = [...s.matchAll(/'([^']+)'/g)].map((m) => m[1].trim()).filter(Boolean);
    if (q.length) s = q.join(', ');
  }
  s = s.replace(/\(부록:[^)]*\)?/g, '')
    .replace(/〔[^〕]*〕?/g, '')
    .replace(/«[^»]*»\s*/g, '')
    .replace(/~\s*\([^)]*\)\s*\|?/g, ' ')
    .replace(/\((?=[^)]*[A-Za-z])[A-Za-z0-9 ;,.'"/:\-–—…]+\)?/g, (m) => (/^\([A-Za-z]{1,4}\)$/.test(m) ? m : ' '));
  for (let i = 0; i < 3 && LEAD_TAG.test(s); i++) s = s.replace(LEAD_TAG, '');
  s = s.replace(/\s*;\s*/g, ', ').replace(/\s*\|\s*/g, ', ').replace(/\s+/g, ' ').trim();
  // 짝 없는 여는 괄호 뒤를 버리고, 짝 없는 닫는 괄호는 지운다
  const open = s.lastIndexOf('('), close = s.lastIndexOf(')');
  if (open > close) s = s.slice(0, open);
  let depth = 0;
  s = [...s].filter((c) => { if (c === '(') depth++; else if (c === ')') { if (!depth) return false; depth--; } return true; }).join('');
  s = s.replace(/^[\s,;:·]+|[\s,;:·]+$/g, '').replace(/\.\s*$/, '').replace(/\(\s*\)/g, '').replace(/,\s*,/g, ',').trim();
  // 너무 긴 설명문은 첫 쉼표·마침표 앞까지(뜻 목록이면 그대로)
  if (s.length > 40) { const cut = s.search(/[.]\s/); if (cut > 6) s = s.slice(0, cut); }
  return s;
}

/**
 * 뜻 목록 다듬기(표제어 하나).
 * @param {string} term
 * @param {{ pos: string, ko: string, en: string, examples: string[] }[]} senses
 */
export function refineSenses(term, senses) {
  const cleaned = senses.map((x) => ({ ...x, ko: cleanKo(x.ko) })).filter((x) => x.ko || x.en);
  const good = cleaned.filter((x) => !META.test(x.ko));
  const meta = cleaned.filter((x) => META.test(x.ko));
  let out = good.length ? [...good, ...meta] : cleaned;
  const primary = PRIMARY[String(term).toLowerCase()];
  if (primary) {
    const head = primary.map(([pos, ko]) => ({ pos: normalizePos(pos), ko, en: '', examples: [] }));
    // 보정 뜻과 같은 품사·같은 첫 뜻이거나, 뜻 조각이 모두 보정 뜻에 들어 있는 원래 뜻은 뺀다(중복 표시 방지).
    const parts = (ko) => ko.split(/[,/]/).map((x) => x.replace(/\(.*?\)/g, '').trim()).filter(Boolean);
    const first = (ko) => parts(ko)[0] || '';
    const seen = new Set(head.map((x) => `${x.pos}|${first(x.ko)}`));
    const covered = new Set(head.flatMap((x) => parts(x.ko)));
    out = [...head, ...out.filter((x) => !seen.has(`${x.pos}|${first(x.ko)}`) && !(parts(x.ko).length && parts(x.ko).every((p) => covered.has(p))))];
  }
  return out;
}

/** 태거 태그 → 사전 품사(앞일수록 잘 맞음). */
export const TAG_POS = Object.freeze({
  DET: ['determiner', 'pronoun'], PRON: ['pronoun', 'determiner'], PREP: ['preposition', 'adverb'], CONJ: ['conjunction'],
  AUX: ['verb'], NEG: ['adverb'], INTJ: ['interjection', 'other'], ADV: ['adverb'], NUM: ['numeral', 'noun'],
  NOUN: ['noun', 'proper'], VERB: ['verb'], ADJ: ['adjective', 'other'], PART: ['preposition', 'other'],
});

/**
 * 문맥 품사에 맞는 뜻을 앞으로.
 * @template {{ pos: string }} S
 * @param {S[]} senses
 * @param {string | null | undefined} tag 태거 태그
 * @returns {S[]}
 */
export function orderByPos(senses, tag) {
  const want = tag ? TAG_POS[tag] : null;
  if (!want) return senses;
  const rank = (s) => { const i = want.indexOf(s.pos); return i < 0 ? want.length : i; };
  return senses.map((s, i) => [s, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

/** 이 품사 태그에 맞는 뜻이 있는지. @param {{ pos: string }[]} senses @param {string | null | undefined} tag */
export const hasPos = (senses, tag) => !!tag && !!TAG_POS[tag] && senses.some((s) => TAG_POS[tag].includes(s.pos));
