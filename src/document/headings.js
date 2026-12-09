/**
 * 제목·장·절 자동 인식(SRS-TXT-007, SRS-TXT-008).
 *
 * 처리 로직:
 * 1. 문단마다 장·절 패턴을 먼저 본다: Part N, Chapter N, Section N, 제N장·제N절, 로마 숫자(I. II.), 계층 번호(1. / 1.1 / 1.1.1).
 *    패턴 제목도 80자 이하·종결부호(. ! ? ,)로 끝나지 않아야 한다(번호 목록 문장 "1. Read it." 오인 방지).
 * 2. 패턴이 없는 문단은 원본에 제목 정보가 없을 때만 텍스트 특징으로 본다: 80자 이하, 12단어 이하, 한 문장,
 *    종결부호 없음, 전체 대문자이거나 단어 첫 글자 대문자(4글자 이상 단어 전부), 앞뒤 빈 줄(문단 경계라 항상 충족).
 * 3. 장:절 표기(3:16 …)로 시작하는 문단이 3개 이상이면 장 번호가 바뀔 때 장(레벨 1)을, 문단마다 절(레벨 2)을 만든다.
 * 4. 레벨: 나온 종류를 고정 위계(Part > Chapter > 제N장 > Section > 제N절 > 로마 > 1 > 1.1 > 1.1.1 > 일반 제목)로
 *    정렬한 순위를 레벨로 쓰고 3에서 자른다(최대 3단계).
 */

/** @typedef {{ kind: string, number: string, title: string }} HeadingMatch */

const RANK = ['part', 'chapter', 'jang', 'section', 'jeol', 'roman', 'num1', 'num2', 'num3', 'title'];
const WORDNUM = '(?:\\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const PATTERNS = [
  ['part', new RegExp(`^(part\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['chapter', new RegExp(`^((?:chapter|chap\\.)\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['section', new RegExp(`^((?:section|sec\\.|§)\\s*${WORDNUM}(?:\\.\\d+)*)\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['jang', /^(제\s*\d+\s*장)\s*[.:]?\s*(.*)$/],
  ['jeol', /^(제\s*\d+\s*절)\s*[.:]?\s*(.*)$/],
  ['roman', /^([IVXLC]{1,6}\.)\s+(\S.*)$/],
  ['num3', /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.?)\s+(\S.*)$/],
  ['num2', /^(\d{1,3}\.\d{1,3}\.?)\s+(\S.*)$/],
  ['num1', /^(\d{1,3}\.)\s+(\S.*)$/],
];
const TERMINAL = /[.!?,;]["'”’)\]]*$/;
const VERSE = /^(\d{1,3}):(\d{1,3})\s+\S/;

/**
 * 한 문단이 장·절 패턴 제목인지.
 * @param {string} text
 * @returns {HeadingMatch | null}
 */
export function matchPattern(text) {
  const s = text.trim();
  if (s.length > 80 || TERMINAL.test(s)) return null;
  for (const [kind, re] of PATTERNS) {
    const m = re.exec(s);
    if (m) return { kind, number: m[1].trim(), title: (m[2] || '').trim() };
  }
  return null;
}

/**
 * 텍스트 특징만으로 제목인지(SRS-TXT-007).
 * @param {string} text
 */
export function looksLikeTitle(text) {
  const s = text.trim();
  if (!s || s.length > 80 || TERMINAL.test(s) || /[.!?]\s/.test(s)) return false;
  const words = s.split(/\s+/);
  if (words.length > 12) return false;
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 2) return false;
  if (letters === letters.toUpperCase()) return true;
  const SMALL = /^(a|an|the|and|or|but|of|in|on|at|to|for|by|with|from|as|nor|vs\.?)$/i;
  return /^[A-Z0-9"“'‘(]/.test(words[0]) && words.every((w, i) => i === 0 || SMALL.test(w) || !/^[a-z]/.test(w));
}

/**
 * 문단 목록에서 제목·장·절을 찾는다.
 * @param {string[]} texts 문단 텍스트(문서 순서)
 * @param {{ useTitleHeuristic?: boolean }} [opt] 원본에 제목 정보가 없을 때 true
 * @returns {{ headings: ({ level: number, number: string, title: string } | null)[], verses: ({ chapter: string, number: string } | null)[] }}
 */
export function detectHeadings(texts, opt = {}) {
  const raw = texts.map((t) => matchPattern(t) || (opt.useTitleHeuristic && texts.length > 1 && looksLikeTitle(t) ? { kind: 'title', number: '', title: t.trim() } : null));
  const kinds = RANK.filter((k) => raw.some((r) => r?.kind === k));
  const headings = raw.map((r) => r && { level: Math.min(kinds.indexOf(r.kind) + 1, 3), number: r.number, title: r.title });
  const verseHits = texts.map((t) => VERSE.exec(t.trim()));
  const useVerses = verseHits.filter(Boolean).length >= 3;
  const verses = verseHits.map((m) => (useVerses && m ? { chapter: m[1], number: `${m[1]}:${m[2]}` } : null));
  return { headings, verses };
}

/**
 * 원본 제목 레벨(1~6)을 1~3 위계로 맞춘다: 나온 레벨을 오름차순 순위로 바꾸고 3에서 자른다.
 * @param {number[]} levels
 * @returns {Map<number, number>}
 */
export function normalizeLevels(levels) {
  const uniq = [...new Set(levels)].sort((a, b) => a - b);
  return new Map(uniq.map((l, i) => [l, Math.min(i + 1, 3)]));
}
