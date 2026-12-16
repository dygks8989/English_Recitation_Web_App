/**
 * 끊어 읽기(의미 단위, chunk) 나누기 — 강의식 해석 단계(조건 chunks, SRS-CNT-020)가 쓴다. 순수 함수.
 * v0.29.0: 너무 잘게 쪼갠다는 사용자 의견에 따라 절(clause) 단위로 나눈다.
 *
 * 처리 로직(규칙 기반, 영어 문장):
 * 1. 절 경계에서 1차로 나눈다: 쉼표·쌍점·쌍반점·대시로 끝나는 단어 뒤, 종속 접속사·관계사(because, although, when,
 *    which, who, that …) 앞. 등위 접속사(and, but, or, so, yet)는 앞뒤가 모두 4단어 이상일 때만(절끼리일 때) 나눈다.
 *    관사·소유격·조동사·전치사 바로 뒤에서는 끊지 않는다("our / fathers" 같은 분리 방지).
 * 2. 긴 절(maxWords 12단어 초과)은 가운데에 가장 가까운 전치사·to·접속사 앞에서 둘로 나눈다(그래도 길면 다시 둘로).
 * 3. 짧은 조각(minWords 4단어 미만)은 앞 조각(첫 조각이거나 접속사·관계사로 시작하면 다음 조각)에 붙인다. 붙여서 maxWords를 넘으면 그대로 둔다.
 */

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

const bare = (w) => w.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
const endsClause = (w) => /[,;:—–]["'”’)]*$/.test(w) || /--$/.test(w);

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
  const canBreakAt = (i) => i > 0 && i < words.length && !GLUE_AFTER.has(bare(words[i - 1])) && !endsClause(words[i - 1]) || (i > 0 && endsClause(words[i - 1]));

  // 1. 절 경계
  const cuts = [0];
  let lastClause = false; // 마지막 자름이 관계사·접속사 앞이었는지("which they / who …"처럼 2단어 조각 방지)
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1];
    const w = bare(words[i]);
    const sinceCut = i - cuts[cuts.length - 1];
    if (endsClause(prev)) { cuts.push(i); lastClause = false; continue; }
    if (GLUE_AFTER.has(bare(prev))) continue;
    if (CLAUSE_START.has(w) && sinceCut >= (lastClause ? minWords : 2) && words.length - i >= 2) { cuts.push(i); lastClause = true; }
    else if (COORD.has(w) && sinceCut >= 4 && words.length - i > 4) { cuts.push(i); lastClause = false; }
  }
  cuts.push(words.length);
  /** @type {[number, number][]} */
  let parts = [];
  for (let k = 0; k + 1 < cuts.length; k++) parts.push([cuts[k], cuts[k + 1]]);

  // 2. 긴 절은 가운데에 가까운 끊을 자리에서 둘로(재귀)
  const splitLong = ([s, e]) => {
    if (e - s <= maxWords) return [[s, e]];
    const mid = (s + e) / 2;
    let best = -1;
    for (let i = s + 2; i <= e - 2; i++) {
      if (!canBreakAt(i) || !SPLIT_BEFORE.has(bare(words[i]))) continue;
      if (best < 0 || Math.abs(i - mid) < Math.abs(best - mid)) best = i;
    }
    if (best < 0 || Math.abs(best - mid) > (e - s) * 0.35) {
      // 끊을 말이 없거나 너무 치우치면 가운데 근처의 붙임말 뒤가 아닌 곳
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

  // 3. 짧은 조각은 앞(첫 조각이면 뒤) 조각에 붙인다
  for (let k = 0; k < parts.length && parts.length > 1;) {
    const [s, e] = parts[k];
    if (e - s >= minWords) { k++; continue; }
    const prevLen = k > 0 ? parts[k - 1][1] - parts[k - 1][0] : Infinity;
    const nextLen = k + 1 < parts.length ? parts[k + 1][1] - parts[k + 1][0] : Infinity;
    // 접속사·관계사로 시작하는 조각은 절의 머리이므로 뒤에 붙이는 쪽을 먼저 본다.
    const head = CLAUSE_START.has(bare(words[s])) && k + 1 < parts.length && nextLen + (e - s) <= maxWords;
    if (!head && k > 0 && prevLen + (e - s) <= maxWords && (prevLen <= nextLen || k + 1 >= parts.length || nextLen + (e - s) > maxWords)) {
      parts[k - 1] = [parts[k - 1][0], e]; parts.splice(k, 1);
    } else if (k + 1 < parts.length && nextLen + (e - s) <= maxWords) {
      parts[k + 1] = [s, parts[k + 1][1]]; parts.splice(k, 1);
    } else k++;
  }
  return parts.map(([s, e]) => words.slice(s, e).join(' '));
}
