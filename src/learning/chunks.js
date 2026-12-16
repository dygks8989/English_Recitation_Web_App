/**
 * 끊어 읽기(의미 단위, chunk) 나누기 — 강의식 해석 단계(조건 chunks, SRS-CNT-020)가 쓴다. 순수 함수.
 * v0.29.0: 너무 잘게 쪼갠다는 사용자 의견에 따라 절(clause) 단위로 나눈다.
 *
 * 처리 로직(규칙 기반, 영어 문장):
 * 1. 절 경계에서 1차로 나눈다: 쉼표·쌍점·쌍반점·대시로 끝나는 단어 뒤, 종속 접속사·관계사(because, although, when,
 *    which, who, that …) 앞. 등위 접속사(and, but, or, so, yet)는 앞뒤가 모두 4단어 이상일 때만(절끼리일 때) 나눈다.
 *    관사·소유격·조동사·전치사 바로 뒤에서는 끊지 않는다("our / fathers" 같은 분리 방지).
 *    맨 앞 한 낱말 뒤 쉼표("But,")·쉼표 목록(time, patience, and …)·삽입구 안 등위 접속사·붙어 다니는 두 낱말(as soon as,
 *    next to, one of …) 사이에서는 끊지 않는다(v0.30.0 재검토).
 * 2. 긴 절(maxWords 12단어 초과)은 접속사·관계사 > 술어 시작(긴 주어 뒤 동사, 품사 태거 pos.js) > 등위 접속사 > 전치사 순으로,
 *    가운데에 가까운 자리에서 둘로 나눈다(그래도 길면 다시 둘로).
 * 3. 짧은 조각(minWords 4단어 미만)은 앞 조각(첫 조각이거나 접속사·관계사로 시작하면 다음 조각)에 붙이고, 붙일 수 없으면 이웃과 합쳐 2로 다시 나눈다. 붙여서 maxWords를 넘으면 그대로 둔다.
 */

import { tagWords } from './pos.js';

/** 절을 시작하는 말(종속 접속사·관계사·의문사). */
const CLAUSE_START = new Set(['because', 'although', 'though', 'while', 'whereas', 'if', 'unless', 'since', 'until', 'till',
  'when', 'whenever', 'where', 'wherever', 'that', 'which', 'who', 'whom', 'whose', 'whatever', 'whoever', 'whether', 'lest']);
/** 등위 접속사: 양쪽이 충분히 길 때만 절 경계로 본다. */
const COORD = new Set(['and', 'but', 'or', 'nor', 'so', 'yet']);
/** 긴 절을 둘로 나눌 때 앞에서 끊을 수 있는 말(전치사·to·접속사). */
const SPLIT_BEFORE = new Set([...CLAUSE_START, ...COORD, 'as', 'than', 'what', 'how', 'why',
  'in', 'on', 'at', 'for', 'with', 'from', 'by', 'into', 'onto', 'through', 'about', 'after', 'before', 'under', 'over', 'without', 'within',
  'during', 'against', 'among', 'between', 'toward', 'towards', 'upon', 'across', 'behind', 'beyond', 'like', 'unto', 'to']);

/** 이 말 바로 뒤에서는 끊지 않는다(관사·소유격·지시어·조동사·전치사 of). */
const GLUE_AFTER = new Set(['of', 'the', 'a', 'an', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'these', 'those', 'every', 'each',
  'any', 'some', 'no', 'all', 'not', 'very', 'so', 'too', 'more', 'most', 'shall', 'will', 'would', 'can', 'could', 'may', 'might', 'must', 'should',
  ...CLAUSE_START, ...COORD, ...SPLIT_BEFORE]);
/** 붙어 다니는 두 낱말(사이에서 끊지 않음): as soon as, next to, in order to, rather than … */
const GLUE_PAIRS = new Set(['soon as', 'well as', 'such as', 'long as', 'far as', 'rather than', 'more than', 'less than', 'other than',
  'order to', 'next to', 'due to', 'according to', 'even though', 'even if', 'as if', 'as though', 'so that', 'now that', 'one of', 'out of',
  'because of', 'instead of', 'in front', 'front of', 'able to', 'going to', 'used to', 'have to', 'has to', 'had to', 'want to', 'wants to']);

/** 여러 낱말 종속 접속사의 첫 두 낱말(as soon as, even though …): 그 앞은 절 경계로 본다. */
const SUBORD_START = new Set(['as soon', 'as long', 'as if', 'as though', 'even though', 'even if', 'so that', 'now that', 'in order']);

const bare = (w) => w.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
const endsClause = (w) => /[,;:—–]["'”’)]*$/.test(w) || /--$/.test(w);
const endsComma = (w) => /,["'”’)]*$/.test(w);

/**
 * 문장을 의미 단위(절)로 나눈다.
 * @param {string} text
 * @param {{ minWords?: number, maxWords?: number }} [opt]
 * @returns {string[]} 구절들(이어 붙이면 원문 단어 순서 그대로)
 */
export function chunkSentence(text, opt = {}) {
  const minWords = opt.minWords ?? 4;
  const maxWords = opt.maxWords ?? 12;
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  if (words.length <= maxWords && !words.slice(0, -1).some(endsClause)) return [words.join(' ')];
  const low = words.map(bare);
  const tags = tagWords(words);
  const glued = (i) => GLUE_PAIRS.has(`${low[i - 1]} ${low[i]}`) || low[i] === 'of';
  const canBreakAt = (i) => i > 0 && i < words.length && !glued(i) && (endsClause(words[i - 1]) || !GLUE_AFTER.has(low[i - 1]));

  // 쉼표 목록(time, patience, and practice): 쉼표 사이 조각이 2단어 이하이면 그 앞뒤 쉼표에서 끊지 않는다.
  const commaAt = words.map((w, i) => (i < words.length - 1 && endsComma(w) ? i : -1)).filter((i) => i >= 0);
  const noCut = new Set();
  for (let k = 1; k < commaAt.length; k++) {
    // 쉼표 사이 낱말 수 = commaAt[k] - commaAt[k - 1]
    if (commaAt[k] - commaAt[k - 1] <= 2) { noCut.add(commaAt[k - 1] + 1); noCut.add(commaAt[k] + 1); }
  }

  // 1. 절 경계
  const cuts = [0];
  let lastClause = false; // 마지막 자름이 관계사·접속사 앞이었는지("which they / who …"처럼 2단어 조각 방지)
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1];
    const w = low[i];
    const sinceCut = i - cuts[cuts.length - 1];
    if (endsClause(prev)) {
      // 맨 앞 한 낱말("But, …")이나 쉼표 목록 사이에서는 끊지 않는다.
      if (sinceCut >= 2 && !noCut.has(i)) { cuts.push(i); lastClause = false; }
      continue;
    }
    if (GLUE_AFTER.has(low[i - 1]) || glued(i)) continue;
    if (CLAUSE_START.has(w) && sinceCut >= (lastClause ? minWords : 2) && words.length - i >= 2) { cuts.push(i); lastClause = true; }
    else if (COORD.has(w) && sinceCut >= 4 && words.length - i > 4) {
      // 바로 뒤 4단어 안에 쉼표가 오면 삽입구("and so dedicated,")이므로 끊지 않는다.
      const nextComma = words.findIndex((x, j) => j >= i && endsComma(x));
      if (nextComma < 0 || nextComma - i >= 4) { cuts.push(i); lastClause = false; }
    }
  }
  cuts.push(words.length);
  /** @type {[number, number][]} */
  let parts = [];
  for (let k = 0; k + 1 < cuts.length; k++) parts.push([cuts[k], cuts[k + 1]]);

  // 2. 긴 절은 둘로(재귀). 자리마다 비용 = 가운데에서 먼 정도 + 종류 벌점:
  //    접속사·관계사 앞 0 < 술어 시작(명사·부사 뒤의 조동사·be·have, "the book you lent me / is one …") 0.05
  //    < 등위 접속사 0.1 < 전치사·to 0.15. 마땅한 자리가 없으면 가운데에 가장 가까운 끊을 수 있는 곳.
  const kindCost = (i) => {
    const w = low[i];
    if (CLAUSE_START.has(w) || SUBORD_START.has(`${w} ${low[i + 1] || ''}`)) return 0;
    if ((tags[i] === 'AUX' || tags[i] === 'VERB') && /^(NOUN|ADV|NUM)$/.test(tags[i - 1]) && i >= 3) return 0.05;
    if (COORD.has(w)) return 0.1;
    if (SPLIT_BEFORE.has(w)) return 0.15;
    return null;
  };
  const splitLong = ([s, e]) => {
    if (e - s <= maxWords) return [[s, e]];
    const mid = (s + e) / 2;
    let best = -1;
    let bestCost = Infinity;
    for (let i = s + 3; i <= e - 3; i++) {
      if (!canBreakAt(i)) continue;
      const k = kindCost(i);
      if (k == null) continue;
      const cost = Math.abs(i - mid) / (e - s) + k;
      if (cost < bestCost) { best = i; bestCost = cost; }
    }
    if (best < 0 || Math.abs(best - mid) > (e - s) * 0.35) {
      // 끊을 말이 없거나 너무 치우치면 가운데 근처의 끊을 수 있는 곳
      best = -1;
      for (let d = 0; d <= (e - s) / 2; d++) {
        for (const i of [Math.round(mid) + d, Math.round(mid) - d]) if (i > s + 1 && i < e - 1 && canBreakAt(i)) { best = i; break; }
        if (best >= 0) break;
      }
      if (best < 0) return [[s, e]];
    }
    return [...splitLong([s, best]), ...splitLong([best, e])];
  };
  parts = parts.flatMap(splitLong);

  // 3. 짧은 조각은 앞(첫 조각이거나 접속사·관계사로 시작하면 뒤) 조각에 붙인다.
  //    어느 쪽에 붙여도 maxWords를 넘으면, 짧은 쪽 이웃과 합쳐 2의 규칙으로 다시 나눈다("The man / who is …" → "The man who … / is …").
  for (let k = 0; k < parts.length && parts.length > 1;) {
    const [s, e] = parts[k];
    if (e - s >= minWords) { k++; continue; }
    const prevLen = k > 0 ? parts[k - 1][1] - parts[k - 1][0] : Infinity;
    const nextLen = k + 1 < parts.length ? parts[k + 1][1] - parts[k + 1][0] : Infinity;
    // 접속사·관계사로 시작하는 조각은 절의 머리이므로 뒤에 붙이는 쪽을 먼저 본다.
    const head = CLAUSE_START.has(low[s]) && k + 1 < parts.length && nextLen + (e - s) <= maxWords;
    if (!head && k > 0 && prevLen + (e - s) <= maxWords && (prevLen <= nextLen || k + 1 >= parts.length || nextLen + (e - s) > maxWords)) {
      parts[k - 1] = [parts[k - 1][0], e]; parts.splice(k, 1);
    } else if (k + 1 < parts.length && nextLen + (e - s) <= maxWords) {
      parts[k + 1] = [s, parts[k + 1][1]]; parts.splice(k, 1);
    } else {
      const withNext = k + 1 < parts.length && (k === 0 || nextLen <= prevLen);
      const span = withNext ? [s, parts[k + 1][1]] : [parts[k - 1][0], e];
      const re = splitLong(span);
      if (re.length > 1 && re.every(([a, b]) => b - a >= minWords)) {
        parts.splice(withNext ? k : k - 1, 2, ...re);
        k = withNext ? k + re.length : k - 1 + re.length;
      } else k++;
    }
  }
  return parts.map(([s, e]) => words.slice(s, e).join(' '));
}
