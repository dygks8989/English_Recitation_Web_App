/**
 * 끊어 읽기(의미 단위, chunk) 나누기 — 강의식 해석 단계(조건 chunks, SRS-CNT-020)가 쓴다. 순수 함수.
 *
 * 처리 로직(규칙 기반, 영어 문장):
 * 1. 공백으로 단어를 나눈다(문장 부호는 단어에 붙은 채로 둔다).
 * 2. 쉼표·쌍점·쌍반점·대시로 끝나는 단어 뒤에서 끊는다(구절이 2단어 이상일 때).
 * 3. 접속사·관계사·전치사·to 앞에서 끊는다. 단, 지금 구절이 minWords(3) 이상이고 남은 단어가 2개 이상일 때만
 *    (짧은 구절이 잘게 쪼개지지 않게).
 * 4. 구절이 maxWords(7)를 넘으면 위 끊을 자리가 없어도 끊는다(관사·전치사 바로 뒤는 피하고, maxWords + 3에서는 무조건).
 *    2~4 모두 관사·소유격·조동사·접속사·전치사 바로 뒤에서는 끊지 않는다("our / fathers" 같은 분리 방지).
 * 5. 마지막 구절이 한 단어면 앞 구절에 붙인다.
 */

const BREAK_BEFORE = new Set([
  // 접속사·관계사
  'and', 'but', 'or', 'nor', 'so', 'yet', 'because', 'although', 'though', 'while', 'whereas', 'if', 'unless', 'since', 'until', 'till',
  'when', 'whenever', 'where', 'wherever', 'that', 'which', 'who', 'whom', 'whose', 'what', 'whatever', 'whoever', 'how', 'why', 'whether', 'as', 'than',
  // 전치사(of는 앞 명사에 붙여 둔다)
  'in', 'on', 'at', 'for', 'with', 'from', 'by', 'into', 'onto', 'through', 'about', 'after', 'before', 'under', 'over', 'without', 'within',
  'during', 'against', 'among', 'between', 'toward', 'towards', 'upon', 'across', 'behind', 'beyond', 'like', 'unto',
  'to',
]);

/** 이 말 바로 뒤에서는 끊지 않는다(관사·소유격·지시어 + 위 접속사·전치사). */
const DETERMINERS = new Set(['of', 'the', 'a', 'an', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'these', 'those', 'every', 'each',
  'any', 'some', 'no', 'all', 'not', 'very', 'so', 'too', 'more', 'most', 'shall', 'will', 'would', 'can', 'could', 'may', 'might', 'must', 'should']);

const bare = (w) => w.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, '');
const endsClause = (w) => /[,;:—–]["'”’)]*$/.test(w) || /--$/.test(w);

/**
 * 문장을 의미 단위로 나눈다.
 * @param {string} text
 * @param {{ minWords?: number, maxWords?: number }} [opt]
 * @returns {string[]} 구절들(이어 붙이면 원문 단어 순서 그대로)
 */
export function chunkSentence(text, opt = {}) {
  const minWords = opt.minWords ?? 3;
  const maxWords = opt.maxWords ?? 7;
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= minWords) return words.length ? [words.join(' ')] : [];
  /** @type {string[][]} */
  const out = [];
  let cur = [];
  words.forEach((w, i) => {
    const left = words.length - i;
    if (cur.length && left >= 2) {
      const prev = cur[cur.length - 1];
      const p = bare(prev);
      const glued = DETERMINERS.has(p) || BREAK_BEFORE.has(p);
      const breakHere = (endsClause(prev) && cur.length >= 2)
        || (!glued && BREAK_BEFORE.has(bare(w)) && cur.length >= minWords)
        || (!glued && cur.length >= maxWords)
        || cur.length >= maxWords + 3;
      if (breakHere) { out.push(cur); cur = []; }
    }
    cur.push(w);
  });
  if (cur.length) {
    if (cur.length === 1 && out.length) out[out.length - 1].push(cur[0]);
    else out.push(cur);
  }
  return out.map((c) => c.join(' '));
}
