/**
 * 제목·장·절 자동 인식(SRS-TXT-007, SRS-TXT-008).
 *
 * 처리 로직(자세한 단계는 detectHeadings):
 * 1. 장·절 패턴: Volume N, Book N, Part N, Chapter N, Section N, 제N장·제N절, 로마 숫자(I. II., 번호만 있는 줄 I / II), 계층 번호(1. / 1.1 / 1.1.1).
 *    80자 이하·종결부호(. ! ? ,)로 끝나지 않아야 한다(번호 목록 문장 "1. Read it." 오인 방지).
 * 2. 패턴이 없는 짧은 단독 줄은 원본에 제목 정보가 없을 때 점수(titleScore)로 본다(v0.30.0).
 * 3. 장:절 표기(3:16 …)로 시작하는 문단이 3개 이상이면 장·절을 만든다.
 * 4. 레벨은 패턴 위계 → 텍스트 특징 제목의 모양 순으로 매기고 3에서 자른다(최대 3단계).
 */

/** @typedef {{ kind: string, number: string, title: string }} HeadingMatch */

const RANK = ['volume', 'book', 'part', 'unit', 'module', 'act', 'chapter', 'lesson', 'jang', 'scene', 'section', 'jeol', 'roman', 'romanBare', 'num1', 'num2', 'num3', 'title'];
const WORDNUM = '(?:\\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const PATTERNS = [
  ['volume', new RegExp(`^((?:volume|vol\\.)\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['book', new RegExp(`^(book\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['act', new RegExp(`^(act\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['scene', new RegExp(`^(scene\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['part', new RegExp(`^(part\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  // 교재 단원(v0.34.0): Unit·Module = 큰 단원, Lesson = 장 아래
  ['unit', new RegExp(`^(unit\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['module', new RegExp(`^(module\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['lesson', new RegExp(`^(lesson\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['chapter', new RegExp(`^((?:chapter|chap\\.)\\s+${WORDNUM})\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['section', new RegExp(`^((?:section|sec\\.|§)\\s*${WORDNUM}(?:\\.\\d+)*)\\b[.:\\s—–-]*(.*)$`, 'i')],
  ['jang', /^(제\s*\d+\s*장)\s*[.:]?\s*(.*)$/],
  ['jeol', /^(제\s*\d+\s*절)\s*[.:]?\s*(.*)$/],
  ['roman', /^([IVXLC]{1,6}\.)\s+(\S.*)$/],
  ['romanBare', /^([IVXLC]{1,6})\.?()$/], // 로마 숫자만 있는 줄(다음 줄이 제목인 소설 형식). 번호가 이어질 때만 인정
  ['num3', /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.?)\s+(\S.*)$/],
  ['num2', /^(\d{1,3}\.\d{1,3}\.?)\s+(\S.*)$/],
  ['num1', /^(\d{1,3}\.)\s+(\S.*)$/],
];
// 종결부호. 줄표로 끝나는 줄("Here Anne spoke--", "began:--")은 말을 잇는 본문이므로 함께 본다(실제 소설 점검, v0.30.1).
const TERMINAL = /(?:[.!?,;]|:?--|[—–])[\s"'”’)\]]*$/;
const VERSE = /^(\d{1,3}):(\d{1,3})\s+\S/;

/**
 * 한 문단이 장·절 패턴 제목인지.
 * @param {string} text
 * @returns {HeadingMatch | null}
 */
export function matchPattern(text) {
  let s = text.trim();
  // 번호 뒤 마침표만 있는 장 줄("CHAPTER I.")은 마침표를 떼고 본다.
  if (/^(?:volume|vol\.|book|part|unit|module|lesson|act|scene|chapter|chap\.|section|sec\.)\s+[\dA-Za-z]+\.$/i.test(s)) s = s.slice(0, -1);
  if (s.length > 80) return null;
  if (TERMINAL.test(s)) {
    // 계층 번호 소제목은 Title Case 질문형도 제목("2.1 What Is Weather?"). "1. What causes it?" 같은 목록 질문은 아니다.
    const q = /^(\d{1,3}\.\d{1,3}(?:\.\d{1,3})?\.?)\s+(\S.*\?)$/.exec(s);
    if (!q || !looksLikeTitle(q[2].slice(0, -1))) return null;
    return { kind: q[1].split('.').filter(Boolean).length === 3 ? 'num3' : 'num2', number: q[1], title: q[2] };
  }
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
 * 텍스트 특징 제목 점수(SRS-TXT-007, v0.30.0). 패턴이 없는 짧은 단독 줄이 제목일 가능성을 점수로 본다.
 * 하드 조건(어기면 null): 80자·12단어 이하, 종결부호(. ! ? , ; :)로 끝나지 않음, 한 문장, 영문자 2개 이상.
 * 점수: 기본 2, 전체 대문자·Title Case +1, 6단어 이하 +1, 다음 문단이 긴 본문 +1, 앞에 빈 줄 2개 이상·쪽 나눔 +1,
 * 본문 첫 줄에서 떼어 낸 줄 +1, 굵게·가운데 정렬(원본 서식) +2 / 소문자 시작 −3, 따옴표로 시작(대화) −3,
 * 숫자·날짜만 −2, 다음 문단이 없음(서명·끝맺음) −3.
 * @param {string} text
 * @param {{ gapBefore?: number, split?: boolean, emph?: boolean }} meta
 * @param {string | undefined} next 다음 문단 글
 * @returns {{ score: number, style: string, text: string } | null} text: 제목 글(장식 마침표를 뗀)
 */
export function titleScore(text, meta = {}, next) {
  let s = text.trim();
  // 대문자 짧은 줄 끝의 마침표 하나는 제목 장식으로 본다("SIMPLE SUSAN.", "ETYMOLOGY.").
  if (/^[^a-z.!?]{2,60}\.$/.test(s) && s.split(/\s+/).length <= 8) s = s.slice(0, -1);
  if ((s.match(/\(/g) || []).length !== (s.match(/\)/g) || []).length) return null; // 짝 없는 괄호(등장인물 목록 "Rory O'Ryan )")
  if (!s || s.length > 80 || TERMINAL.test(s) || /[:]$/.test(s) || /[.!?]["'”’)]*\s+\S/.test(s)) return null;
  if (/^\[.*\]$/.test(s)) return null; // [Illustration] 같은 편집 표시
  const words = s.split(/\s+/);
  if (words.length > 12) return null;
  const letters = s.replace(/[^A-Za-z]/g, '');
  if (letters.length < 2) return null;
  const caps = letters === letters.toUpperCase();
  const title = looksLikeTitle(s);
  let score = 2;
  if (caps || title) score += 1;
  if (words.length <= 6) score += 1;
  const nextWords = next ? next.trim().split(/\s+/).length : 0;
  if (next && /^[A-Z0-9"“'‘(]/.test(next.trim()) && nextWords >= Math.max(12, words.length * 2)) score += 1;
  if ((meta.gapBefore || 0) >= 2) score += 1;
  if (meta.split) score += 1;
  if (meta.emph) score += 2;
  if (/^[a-z]/.test(s)) score -= 3;
  if (/^["“'‘]/.test(s)) score -= 3;
  if (/^\(.*\)$/.test(s)) score -= 2; // 괄호로 감싼 부연
  if (!/[A-Za-z]{3,}/.test(s.replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi, ''))) score -= 2;
  if (next == null) score -= 3;
  return { score, style: caps ? 'caps' : title ? 'title' : 'sentence', text: s };
}

/** 텍스트 특징 제목으로 인정하는 점수. 짧은 후보 줄이 연달아 나오면(시·대본·목록) 올린다. */
const TITLE_MIN = 4;
const TITLE_MIN_DENSE = 6;

/**
 * 문단 목록에서 제목·장·절을 찾는다(SRS-TXT-007/008).
 *
 * 처리 로직(v0.30.0 점수 방식):
 * 1. 장·절 패턴(matchPattern)은 그대로 제목. 단 번호만 있는 목록형(1. / I.)은 같은 종류가 번호를 이어 가거나
 *    (1, 2 …) Title Case일 때만 인정한다(본문 속 "1. Read it" 류 제외).
 * 2. 패턴이 없는 문단은 titleScore가 TITLE_MIN 이상이면 제목(useTitleHeuristic일 때만). 후보 줄이 연달아 있으면 TITLE_MIN_DENSE.
 * 3. 제목만 있는 패턴 줄("CHAPTER 1") 바로 다음의 짧은 제목 후보는 한 제목으로 합친다(merged).
 * 4. 레벨: 패턴은 고정 위계(Volume > Book > Part > Act > Chapter > …, 바로 뒤에 첫 번호 장이 오는 모양의 제목은 그 위), 텍스트 특징 제목은 모양(대문자 > Title Case > 문장형, 원본 서식 우선)으로
 *    무리를 나눠 패턴 뒤에 잇고 3에서 자른다. 그래서 "Chapter"가 없어도 대문자 줄은 장, Title Case 줄은 소제목이 된다.
 * 5. 장:절 표기(3:16 …)로 시작하는 문단이 3개 이상이면 장(레벨 1)·절(레벨 2)을 만든다.
 * @param {string[]} texts 문단 텍스트(문서 순서, 제목이 아닌 블록은 '')
 * @param {{ useTitleHeuristic?: boolean, meta?: ({ gapBefore?: number, split?: boolean, emph?: boolean } | undefined)[] }} [opt]
 * @returns {{ headings: ({ level: number, number: string, title: string, merged?: boolean, skip?: boolean } | null)[], verses: ({ chapter: string, number: string } | null)[] }}
 */
export function detectHeadings(texts, opt = {}) {
  const meta = opt.meta || [];
  const nextOf = (i) => { for (let j = i + 1; j < texts.length; j++) if (texts[j]) return texts[j]; return undefined; };
  /** @type {({ kind: string, number: string, title: string, style?: string, score?: number, merged?: boolean } | null)[]} */
  const raw = texts.map((t) => (t ? matchPattern(t) : null));

  // 1. 목록형 번호(num1·roman)는 번호가 이어지거나 Title Case 제목일 때만
  for (const kind of ['num1', 'roman', 'romanBare']) {
    const idx = raw.map((r, i) => (r?.kind === kind ? i : -1)).filter((i) => i >= 0);
    const vals = idx.map((i) => (kind === 'num1' ? parseInt(raw[i].number, 10) : romanValue(raw[i].number.replace('.', ''))));
    const drop = idx.filter((i, k) => {
      const seq = (k > 0 && vals[k - 1] + 1 === vals[k]) || (k + 1 < idx.length && vals[k] + 1 === vals[k + 1]);
      return !seq && !looksLikeTitle(raw[i].title);
    });
    for (const i of drop) raw[i] = null;
  }

  // 2. 텍스트 특징 제목(점수)
  if (opt.useTitleHeuristic && texts.filter(Boolean).length > 1) {
    const nextIdx = (i) => { for (let j = i + 1; j < texts.length; j++) if (texts[j]) return j; return -1; };
    const prevIdx = (i) => { for (let j = i - 1; j >= 0; j--) if (texts[j]) return j; return -1; };
    const scored = texts.map((t, i) => (t && !raw[i] ? titleScore(t, meta[i], nextOf(i)) : null));
    // 번호만 있는 장 줄("CHAPTER 2") 바로 뒤의 마침표 하나로 끝나는 짧은 줄("The Carpet-Bag.")도 그 장의 제목 후보로 본다.
    const titleAfterNumber = texts.map((t, i) => {
      if (!t || raw[i] || scored[i] || !/^[^.!?]{1,60}[.!?]$/.test(t.trim()) || t.trim().split(/\s+/).length > 8) return null;
      const p = prevIdx(i);
      if (p < 0 || !raw[p] || raw[p].kind === 'title' || raw[p].title) return null;
      const x = titleScore(t.trim().slice(0, -1), meta[i], nextOf(i));
      return x && x.score >= 3 ? t.trim().replace(/\.$/, '') : null; // "Hark!"는 그대로, "The Carpet-Bag."은 마침표를 뗀다
    });
    // 문장 부호가 여럿이어도 모든 낱말이 Title Case면 장 제목("Ahab's Boat and Crew.  Fedallah.")
    texts.forEach((t, i) => {
      if (titleAfterNumber[i] || !t || raw[i] || scored[i]) return;
      const s = t.trim();
      if (s.length > 80 || s.split(/\s+/).length > 14 || !/[.!?]$/.test(s)) return;
      const p = prevIdx(i);
      if (p < 0 || !raw[p] || raw[p].kind === 'title' || raw[p].title) return;
      if (looksLikeTitle(s.replace(/[.!?;]+|--/g, ' ').replace(/\s+/g, ' ').trim())) titleAfterNumber[i] = s.replace(/\.$/, '');
    });
    // 짧은 줄이 연달아 나오면(시·대사·목록) 그 줄들은 기준을 올린다. 제목 뒤에는 보통 본문이 온다.
    const isCand = (j) => j >= 0 && !!scored[j] && scored[j].score >= TITLE_MIN;
    titleAfterNumber.forEach((title, i) => {
      if (!title) return;
      const p = prevIdx(i);
      raw[p] = { ...raw[p], title, merged: true };
      raw[i] = { kind: 'merged-away', number: '', title: '' };
    });
    scored.forEach((x, i) => {
      if (!x) return;
      const min = isCand(nextIdx(i)) || (isCand(prevIdx(i)) && !raw[prevIdx(i)]) ? TITLE_MIN_DENSE : TITLE_MIN;
      // 3. "CHAPTER 1" + 다음 줄 제목 → 하나로(점수 기준은 낮춘다: 장 번호 바로 뒤의 짧은 줄은 거의 제목)
      const prev = (() => { for (let j = i - 1; j >= 0; j--) if (texts[j]) return j; return -1; })();
      if (prev >= 0 && raw[prev] && raw[prev].kind !== 'title' && !raw[prev].title && !raw[prev].merged && x.score >= 3) {
        raw[prev] = { ...raw[prev], title: texts[i].trim(), merged: true };
        raw[i] = { kind: 'merged-away', number: '', title: '' };
        return;
      }
      if (x.score >= min) raw[i] = { kind: 'title', number: '', title: x.text, style: (meta[i]?.emph ? 'emph-' : '') + x.style, score: x.score };
    });
  }

  // 4. 레벨: 패턴 종류는 고정 위계, 텍스트 특징 제목은 모양별 무리(대문자 > Title Case > 문장형, 원본 서식 먼저)
  const STYLE_ORDER = ['emph-caps', 'emph-title', 'emph-sentence', 'caps', 'title', 'sentence'];
  const kinds = RANK.filter((k) => k !== 'title' && raw.some((r) => r?.kind === k));
  // 텍스트 특징 제목 바로 다음 제목이 첫 번호 장(CHAPTER I / 1)이면 그 모양의 제목은 장보다 위(작품·이야기 제목)로 본다.
  const firstNo = /^(?:\S+\s+)?(?:1|i|one)\.?$/i;
  // 두 번 이상 보일 때만(여러 이야기 모음). 한 번이면 헌사·서문일 수 있다.
  const aboveCount = new Map();
  raw.forEach((r, i) => {
    if (r?.kind !== 'title') return;
    let j = i + 1;
    while (j < raw.length && (!raw[j] || raw[j].kind === 'merged-away')) j++;
    if (raw[j] && raw[j].kind !== 'title' && firstNo.test(raw[j].number)) aboveCount.set(r.style, (aboveCount.get(r.style) || 0) + 1);
  });
  const above = new Set([...aboveCount].filter(([, n]) => n >= 2).map(([st]) => st));
  const styles = STYLE_ORDER.filter((st) => raw.some((r) => r?.kind === 'title' && r.style === st));
  const top = styles.filter((st) => above.has(st));
  const rest = styles.filter((st) => !above.has(st));
  const rankOf = (r) => (r.kind !== 'title' ? top.length + kinds.indexOf(r.kind)
    : above.has(r.style) ? top.indexOf(r.style) : top.length + kinds.length + rest.indexOf(r.style));
  const headings = raw.map((r) => {
    if (!r) return null;
    if (r.kind === 'merged-away') return { level: 0, number: '', title: '', skip: true }; // 앞 장 제목에 합쳐진 줄
    return { level: Math.min(rankOf(r) + 1, 3), number: r.number, title: r.title, ...(r.merged ? { merged: true } : {}) };
  });
  const verseHits = texts.map((t) => VERSE.exec(t.trim()));
  const useVerses = verseHits.filter(Boolean).length >= 3;
  const verses = verseHits.map((m) => (useVerses && m ? { chapter: m[1], number: `${m[1]}:${m[2]}` } : null));
  return { headings, verses };
}

/** 로마 숫자 값(I~C 범위). */
function romanValue(s) {
  const V = { I: 1, V: 5, X: 10, L: 50, C: 100 };
  let n = 0;
  for (let i = 0; i < s.length; i++) { const a = V[s[i]] || 0, b = V[s[i + 1]] || 0; n += a < b ? -a : a; }
  return n;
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
