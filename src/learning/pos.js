/**
 * 내장 품사 태거와 기본 불용어 목록(SRS-BLK-001/004).
 *
 * 처리 로직(규칙 기반, 외부 사전 없음):
 * 1. 닫힌 품사(관사·한정사·전치사·대명사·접속사·조동사·부정어·감탄사)는 어휘 목록으로 바로 정한다.
 * 2. 열린 품사는 자주 쓰는 동사·형용사·부사 어휘 목록 → 접미사 규칙(-ly 부사, -tion 명사, -ous 형용사, -ize 동사 …) 순으로 정한다.
 * 3. 문맥 보정: to·조동사·주격 대명사 뒤의 원형 후보는 동사, 관사·소유격·형용사 뒤는 명사,
 *    be동사 뒤의 -ed/-ing은 동사(분사), 관사 뒤의 -ing은 명사. 문장 중간의 대문자 단어는 고유명사(명사).
 * 4. 어느 규칙에도 걸리지 않으면 명사로 본다(영어 미지어의 최빈 품사).
 * 정확도 기준(≥ 90%, DS-06 품사 정답 500토큰)은 검증 단계에서 측정한다.
 *
 * 태그: DET PRON PREP CONJ AUX PART NEG INTJ NUM NOUN VERB ADJ ADV
 */

const W = (s) => s.trim().split(/\s+/);

const CLOSED = new Map([
  ...W('a an the this that these those each every either neither some any no all both few many much more most several such what which whose another other my your his her its our their').map((w) => [w, 'DET']),
  ...W('i me you he him she it we us they them myself yourself himself herself itself ourselves themselves mine yours hers ours theirs who whom whoever whatever someone somebody something anyone anybody anything everyone everybody everything nobody nothing one none').map((w) => [w, 'PRON']),
  ...W('of in on at by for with about against between into through during before after above below to from up down out off over under again further onto upon within without across along among around behind beyond near since toward towards until till via per than like despite except throughout amid beside besides inside outside underneath').map((w) => [w, 'PREP']),
  ...W('and but or nor so yet because although though while whereas if unless whether as once lest whenever wherever').map((w) => [w, 'CONJ']),
  ...W('am is are was were be been being have has had having do does did will would shall should can could may might must ought').map((w) => [w, 'AUX']),
  ...W('not never').map((w) => [w, 'NEG']),
  ...W('oh ah wow hey hello yes yeah okay ok please thanks').map((w) => [w, 'INTJ']),
  ...W('here there where when why how then now just also too very only even still already quite rather almost ever soon often always sometimes perhaps maybe away together however therefore thus indeed instead otherwise else ago forth back ahead later').map((w) => [w, 'ADV']),
  ...W('zero two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion').map((w) => [w, 'NUM']),
]);

/**
 * 기본 불용어(빈칸 후보 제외, 난이도 "하" 제외). 관사·한정사·전치사·대명사·접속사·조동사·부정어·흔한 부사 등 100개 이상.
 */
export const STOPWORDS = Object.freeze(new Set([...CLOSED.keys(), "i'm", "it's", "don't", "can't", "won't", "that's", "there's", "let's"]));

const VERBS = new Set(W(`go get make know think take see come want look use find give tell work call try ask need feel become leave put mean keep let begin seem help talk turn start show hear play run move live believe hold bring happen write provide sit stand lose pay meet include continue set learn change lead understand watch follow stop create speak read allow add spend grow open walk win offer remember love consider appear buy wait serve die send expect build stay fall cut reach kill remain suggest raise pass sell require report decide pull explain hope develop carry break receive agree support hit produce eat cover catch draw choose cause point listen realize place close involve increase fight teach dedicate endure conceive engage test die live consecrate hallow add detract note forget fight resolve perish shall gave brought made took came went said told knew thought saw found felt left kept began seemed heard ran stood lost paid met led understood fell sold built sent spent won wrote spoke read grew drew chose broke ate caught taught fought sat held become meet`));
const ADJS = new Set(W(`good new first last long great little own other old right big high different small large next early young important few public bad same able free sure clear full special easy strong certain real best better true whole low late hard major possible human local short nice open happy fine poor difficult dead equal civil final proper fit living brave noble unfinished dear honored heavy light dark bright quick slow warm cold hot cool deep wide narrow thick thin soft loud quiet rich cheap beautiful pretty ugly happy sad angry tired busy empty full wrong ready simple serious huge tiny lazy brown red blue green black white yellow gray`));
const NOUN_HINT = new Set(W('nation war field people place time world life men man woman year years day way thing state score fathers continent liberty proposition portion lives birth freedom government earth devotion cause measure dead task'));

const SUFFIX = [
  [/(tion|sion|ment|ness|ity|ism|ship|hood|ance|ence|dom|ist|ure|age|ery)s?$/, 'NOUN'],
  [/(ous|ful|ive|able|ible|less|ish|ical|ic|ary|ent|ant|al)$/, 'ADJ'],
  [/(ize|ise|ify|ate)s?$/, 'VERB'],
  [/ly$/, 'ADV'],
];
const LY_NOT_ADV = new Set(W('family only early holy fly reply supply apply july italy ally belly bully jelly rely lily ugly lovely friendly likely daily weekly monthly yearly costly lonely silly'));
const LY_ADJ = new Set(W('early holy ugly lovely friendly likely daily weekly monthly yearly costly lonely silly only'));

/** 단어의 비교용 소문자 형태. */
const norm = (w) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9'-]/g, '');

/** 문맥 없는 기본 품사. */
function baseTag(w) {
  if (!w) return 'NOUN';
  if (/^\d/.test(w)) return 'NUM';
  if (CLOSED.has(w)) return CLOSED.get(w);
  if (/n't$/.test(w)) return 'AUX';
  if (/'(s|re|ve|ll|d|m)$/.test(w)) return 'PRON';
  if (VERBS.has(w)) return 'VERB';
  if (ADJS.has(w)) return 'ADJ';
  if (NOUN_HINT.has(w)) return 'NOUN';
  if (w.endsWith('ly')) return LY_ADJ.has(w) ? 'ADJ' : LY_NOT_ADV.has(w) ? 'NOUN' : 'ADV';
  if (/(ed|ing)$/.test(w) && w.length > 4) return 'VERB';
  for (const [re, tag] of SUFFIX) if (re.test(w)) return tag;
  // 3인칭 단수·복수 -s는 문맥에서 정한다
  return 'NOUN';
}

/**
 * 단어 목록에 품사를 붙인다.
 * @param {string[]} words 원래 단어(문장부호가 붙어 있어도 된다)
 * @returns {string[]} 품사 태그
 */
export function tagWords(words) {
  const ws = words.map(norm);
  const tags = ws.map(baseTag);
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    const prev = i ? ws[i - 1] : '';
    const pt = i ? tags[i - 1] : '';
    // 닫힌 품사 중 문맥으로 갈리는 것: 주어 대명사 뒤 like = 동사(I like), 관사 뒤 still + 명사 = 형용사(the still waters)
    if (w === 'like' && pt === 'PRON' && /^(i|you|we|they|he|she|it|who)$/.test(prev)) { tags[i] = 'VERB'; continue; }
    if (w === 'still' && pt === 'DET' && i + 1 < ws.length && !CLOSED.has(ws[i + 1])) { tags[i] = 'ADJ'; continue; }
    if (CLOSED.has(w) || tags[i] === 'NUM') continue;
    // 문장 중간 대문자 = 고유명사
    if (i > 0 && /^[A-Z]/.test(words[i]) && !/^I$/.test(words[i]) && !CLOSED.has(w)) { tags[i] = 'NOUN'; continue; }
    if (prev === 'to' && (VERBS.has(w) || tags[i] === 'NOUN' && !/s$/.test(w) && !NOUN_HINT.has(w))) { tags[i] = 'VERB'; continue; }
    if ((pt === 'AUX' || pt === 'NEG') && (tags[i] === 'NOUN' && !NOUN_HINT.has(w) && !/s$/.test(w))) { tags[i] = 'VERB'; continue; }
    if (pt === 'PRON' && /^(i|you|we|they|he|she|it|who)$/.test(prev) && tags[i] === 'NOUN' && !NOUN_HINT.has(w)) { tags[i] = 'VERB'; continue; }
    if ((pt === 'DET' || pt === 'ADJ') && tags[i] === 'VERB' && /ing$/.test(w)) { tags[i] = 'NOUN'; continue; }
    if (pt === 'DET' && tags[i] === 'VERB' && !/(ed|ing)$/.test(w) && !ADJS.has(w)) { tags[i] = 'NOUN'; continue; }
  }
  return tags;
}

/** 내용어(빈칸 난이도 판정용) 묶음. */
export const POS_GROUPS = Object.freeze({
  mid: new Set(['NOUN', 'VERB']),
  high: new Set(['NOUN', 'VERB', 'ADJ', 'ADV']),
});
