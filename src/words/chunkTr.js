/**
 * 끊어 읽기 해석 다듬기(순수 함수): 구절마다 따로 번역한 결과를 문장 구조·문맥에 맞게 고친다.
 * 무료 기계 번역은 구절을 문맥 없이 옮기므로 (1) 문체가 높임말·해라체로 섞이고 (2) think·say 뒤의 절이 "~다고"가 되지 않으며
 * (3) you를 구절마다 당신·여러분·너희로 다르게 옮긴다. 문장 전체 번역(문맥이 있는 번역)을 기준으로 다음을 맞춘다.
 * - 문체: 해라체(~다)로 통일(합니다 → 한다, 있습니다 → 있다, 것입니다 → 것이다).
 * - 역할: 앞 구절이 생각·말 동사(think, say, believe …)로 끝나면 이 구절은 그 내용 → "~다고"(마침표 없음).
 *         when·if·because 같은 접속사로 시작하는 종속절 → 끝 마침표를 뗀다("~할 때").
 * - 2인칭: 문장 전체 번역에 쓴 말(너희·여러분·당신)로 바꾸고 뒤 조사(을/를·은/는·이/가·과/와)를 맞춘다.
 */

const HANGUL = 0xac00;
const isHangul = (ch) => !!ch && ch.charCodeAt(0) >= HANGUL && ch.charCodeAt(0) <= 0xd7a3;
/** 받침 번호(0 = 없음). */
const jong = (ch) => (isHangul(ch) ? (ch.charCodeAt(0) - HANGUL) % 28 : -1);
const withJong = (ch, j) => String.fromCharCode(ch.charCodeAt(0) - jong(ch) + j);
const J_N = 4, J_B = 17, J_SS = 20; // ㄴ, ㅂ, ㅆ

/** "~ㅂ니다"를 "~다"로 바꿔도 되는(형용사·이다) 줄기 끝 글자. 나머지는 동사로 보고 "~ㄴ다". */
const ADJ_VOWEL = new Set(['크', '쁘', '프', '싸', '짜', '느리', '아니', '다르', '빠르', '어리', '흐리', '이']);
/** "~습니다"를 "~다"로 바꾸는(형용사·있다·없다) 받침 있는 줄기. 나머지 동사는 "~는다". */
const ADJ_CONS = new Set(['좋', '많', '작', '같', '넓', '높', '낮', '깊', '짧', '싫', '옳', '적', '얕', '굵', '늦', '있', '없', '맑', '밝', '젊', '좁', '검', '붉', '희', '괜찮', '않', '싶', '길']);

/** 끝 문장부호를 떼어 [본문, 부호]. */
function splitPunct(s) {
  const m = /^(.*?)([.!?;:,。…\s]*)$/su.exec(String(s || ''));
  return [m[1], m[2].trim()];
}

/**
 * 높임말 끝을 해라체로: "끌어낼 것입니다." → "끌어낼 것이다.", "오고 있습니다" → "오고 있다", "봉사합니다" → "봉사한다".
 * 물음·청유·명령은 그대로 둔다.
 * @param {string} ko
 */
export function toPlainStyle(ko) {
  const [body, punct] = splitPunct(ko);
  if (/[?？]$/.test(String(ko).trim())) return ko;
  let out = body;
  if (/입니다$/.test(out)) out = out.replace(/입니다$/, '이다');
  else if (/습니다$/.test(out)) {
    const stem = out.slice(0, -3);
    const last = stem.slice(-1);
    const tail2 = stem.slice(-2);
    // 과거·미래(했·겠 등 ㅆ 받침), 형용사·있다·없다 → 다 / 받침 있는 동사 → 는다(먹습니다 → 먹는다)
    out = stem + (jong(last) === J_SS || ADJ_CONS.has(last) || ADJ_CONS.has(tail2) || /겠$/.test(stem) ? '다' : '는다');
  } else if (/니다$/.test(out) && jong(out.slice(-3, -2)) === J_B) {
    const ch = out.slice(-3, -2);
    const base = withJong(ch, 0);
    const stem = out.slice(0, -3) + base;
    const adj = ADJ_VOWEL.has(base) || ADJ_VOWEL.has(stem.slice(-2));
    out = adj ? `${stem}다` : `${out.slice(0, -3)}${withJong(ch, J_N)}다`; // 합니다 → 한다, 큽니다 → 크다
  } else if (/해요$/.test(out)) out = out.replace(/해요$/, '한다');
  else if (/(있|없)어요$/.test(out)) out = out.replace(/어요$/, '다');
  else if (/이에요$|예요$/.test(out)) out = out.replace(/이에요$|예요$/, (m) => (m === '예요' ? '다' : '이다'));
  return out + (punct ? (punct.includes('.') ? '.' : punct) : '');
}

/** 생각·말 내용을 받는 동사(앞 구절이 이것으로 끝나면 다음 구절은 "~다고"). */
const REPORT_VERBS = /\b(think|thinks|thought|believe|believes|believed|know|knows|knew|say|says|said|feel|feels|felt|hope|hopes|hoped|realize|realizes|realized|suppose|supposes|supposed|guess|guessed|claim|claims|claimed|expect|expects|expected|imagine|imagined|understand|understood|find|found|mean|means|meant|show|shows|showed|admit|admits|admitted|insist|insisted|wish|declare|declared|confess|confessed|deny|denied|doubt)\s*(that)?\s*[,;:]?$/i;
/** 종속절을 여는 접속사(이 구절은 뒤에 이어지므로 마침표 없음). */
const SUBORDINATE = /^(when|whenever|while|if|unless|because|since|as|although|though|even though|after|before|until|till|once|where|wherever|so that|in order that)\b/i;

/**
 * "~다"로 끝나는 절을 인용 꼴로: "있다" → "있다고", "것이다" → "것이라고".
 * @param {string} ko
 */
export function asQuoted(ko) {
  const [body] = splitPunct(toPlainStyle(ko));
  if (/이다$/.test(body)) return body.replace(/이다$/, '이라고');
  if (/다$/.test(body)) return `${body}고`;
  return body;
}

const YOU = ['너희', '여러분', '당신'];
/** 문장 전체 번역이 쓴 2인칭(없으면 null). */
function youOf(whole) {
  for (const w of YOU) if (new RegExp(`(^|[\\s"'“(])${w}`).test(whole || '')) return w;
  return null;
}
const PARTICLES = [['을', '를'], ['은', '는'], ['이', '가'], ['과', '와'], ['이라고', '라고'], ['으로', '로']];
/** 2인칭을 target으로 바꾸고 바로 뒤 조사를 받침에 맞춘다. */
function unifyYou(ko, target) {
  if (!target) return ko;
  const hasFinal = jong(target.slice(-1)) > 0;
  return YOU.filter((w) => w !== target).reduce((s, w) => s.replace(new RegExp(`(^|[\\s"'“(])${w}(이라고|으로|을|를|은|는|이|가|과|와)?`, 'g'), (m, pre, p) => {
    let part = p || '';
    if (part) {
      const pair = PARTICLES.find(([a, b]) => a === part || b === part);
      if (pair) part = hasFinal ? pair[0] : pair[1];
    }
    return pre + target + part;
  }), ko);
}

/**
 * 구절 번역을 문맥에 맞게 다듬는다.
 * @param {string[]} chunks 영어 구절(문장 순서)
 * @param {string[]} kos 구절마다 따로 번역한 우리말(빈 값 가능)
 * @param {string} [whole] 문장 전체 번역(문맥 기준)
 * @returns {string[]}
 */
export function refineChunkTranslations(chunks, kos, whole = '') {
  const you = youOf(whole);
  return chunks.map((en, k) => {
    let ko = String(kos[k] || '').trim();
    if (!ko) return '';
    ko = unifyYou(toPlainStyle(ko), you);
    const prev = k > 0 ? chunks[k - 1].trim() : '';
    const lead = en.trim().replace(/^[,;:\s]+/, '');
    if (prev && REPORT_VERBS.test(prev) && !SUBORDINATE.test(lead) && !/^(to|and|or|but)\b/i.test(lead)) {
      // 생각·말의 내용인 절: "그들이 하나님께 봉사하고 있다고"
      return asQuoted(ko);
    }
    if (SUBORDINATE.test(lead) && k < chunks.length - 1) return splitPunct(ko)[0];
    return ko;
  });
}
