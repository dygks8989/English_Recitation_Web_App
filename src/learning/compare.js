/**
 * 텍스트 비교·일치율(SRS 3.4절, SRS-WRT-003~006, SRS-SPK-005~009).
 *
 * 처리 로직:
 * 1. 토큰화: 공백·대시(—, –)로 나눈 원래 단어(raw)마다 비교 키(key)를 만든다.
 *    - 기본: 소문자화, ’→', 하이픈 제거(battle-field = battlefield), 영문자·숫자·단어 안 아포스트로피만 남긴다.
 *      문장부호만 있는 토큰은 버린다.
 *    - 엄격 모드(쓰기 설정): 대소문자·문장부호를 그대로 비교한다(’→'만 통일).
 * 2. 말하기 동치(speech: true, SRS-SPK-005): 원문·인식 결과 양쪽을 같은 정규형으로 바꾼다.
 *    - 숫자: 수 단어(0~1,000)를 숫자로(seven → 7, one hundred and five → 105). 여러 단어가 1토큰이 된다.
 *    - 축약형: 두 조각으로 풀어 쓴다(I'm → i am, isn't → is not, can't → can not).
 *      's(is/has)·'d(would/had)처럼 풀이가 둘인 조각은 기호로 두고 비교 시 양쪽 모두와 같다고 본다(sameKey).
 *    - 영국 철자를 미국 철자로(colour → color, 복수·과거형 접미사 포함).
 *    - 간투어(um, uh, er …)는 인식 결과에서 제거(옵션, SRS-SPK-007).
 *    토큰 가중치 w로 N·누락 수는 원문 단어 수 기준을 유지한다(수 구 = 단어 수, 축약 조각 = 0.5씩).
 * 3. 정렬: 단어 단위 최소 편집 거리(삽입·삭제·대체 비용 1) DP. 같은 비용 경로가 여럿이면
 *    일치 > 철자 유사 대체 > 삽입 > 삭제 > 비유사 대체 순으로 고른다(되짚기 우선순위).
 *    이 우선순위 덕분에 단어 위치만 바뀐 경우가 누락·추가 쌍으로 정렬되어 순서 오류로 잡힌다.
 * 4. 분류(SRS-WRT-004):
 *    - 대체 쌍의 문자 편집 거리 ≤ max(1, ⌊원문 단어 길이/3⌋) → 철자 오류(S). 넘으면 누락 1 + 추가 1.
 *    - 누락과 추가가 같은 키면 순서 오류 1건(O)으로 묶는다(앞에서부터 차례로 짝짓기).
 * 5. 일치율 = max(0, (N − (M + A + S + O)) / N) × 100, 소수점 첫째 자리 반올림(SRS-WRT-006).
 *
 * @typedef {{ raw: string, key: string, w: number, sent: number }} RefToken
 * @typedef {{ raw: string, key: string }} HypToken
 * @typedef {{ type: 'eq'|'miss'|'extra'|'spell'|'order', r?: number, h?: number, pair?: number }} DiffOp
 * @typedef {{ N: number, M: number, A: number, S: number, O: number }} DiffCounts
 * @typedef {{ ref: RefToken[], hyp: HypToken[], ops: DiffOp[], counts: DiffCounts, rate: number }} CompareResult
 */

/**
 * 축약형 → 풀어 쓴 형태(SRS-SPK-005, 50개 이상). 's(is/has)·'d(would/had)는 풀이가 둘이라 기호 그대로 두고
 * 비교할 때 양쪽 모두와 같다고 본다(AMBIGUOUS).
 */
export const CONTRACTIONS = Object.freeze(Object.fromEntries([
  ...['i'].map((p) => [`${p}'m`, [p, 'am']]),
  ...['you', 'we', 'they', 'who', 'what', 'there'].map((p) => [`${p}'re`, [p, 'are']]),
  ...['i', 'you', 'we', 'they', 'who', 'would', 'could', 'should', 'might', 'must'].map((p) => [`${p}'ve`, [p, 'have']]),
  ...['i', 'you', 'he', 'she', 'it', 'we', 'they', 'that', 'there', 'who', 'what'].map((p) => [`${p}'ll`, [p, 'will']]),
  ...['i', 'you', 'he', 'she', 'it', 'we', 'they', 'who', 'that', 'there'].map((p) => [`${p}'d`, [p, "'d"]]),
  ...['he', 'she', 'it', 'that', 'there', 'here', 'what', 'who', 'where', 'how', 'when', 'why'].map((p) => [`${p}'s`, [p, "'s"]]),
  ...['is', 'are', 'was', 'were', 'have', 'has', 'had', 'do', 'does', 'did', 'would', 'could', 'should', 'must', 'need', 'might', 'ought']
    .map((p) => [`${p}n't`, [p, 'not']]),
  ["let's", ['let', 'us']], ["can't", ['can', 'not']], ['cannot', ['can', 'not']], ["won't", ['will', 'not']], ["shan't", ['shall', 'not']],
  ['gonna', ['going', 'to']], ['wanna', ['want', 'to']], ['gotta', ['got', 'to']],
]));

/** 풀이가 둘 이상인 축약 조각. */
const AMBIGUOUS = { "'s": new Set(['is', 'has']), "'d": new Set(['would', 'had']) };

/**
 * 비교 키 동치(축약 조각 's·'d는 is/has·would/had와 같다).
 * @param {string} a
 * @param {string} b
 */
export function sameKey(a, b) {
  return a === b || !!AMBIGUOUS[a]?.has(b) || !!AMBIGUOUS[b]?.has(a);
}

/**
 * 말하기 동음어(SRS-SPK-005): 소리만으로는 음성 인식이 구별할 수 없는 단어·약어 묶음.
 * 정확히 발음해도 인식기가 다른 철자를 고를 수 있으므로 말하기 비교에서만 같은 단어로 본다(쓰기는 구별).
 * 수 단어는 정규형(숫자)으로 적는다(four → 4).
 */
export const HOMOPHONES = Object.freeze([
  ['to', 'too', '2'], ['for', 'fore', '4'], ['won', '1'], ['ate', '8'], ['there', 'their', "they're"], ['your', "you're"],
  ['its', "it's"], ['whose', "who's"], ['hear', 'here'], ['know', 'no'], ['knew', 'new'], ['knows', 'nose'], ['knight', 'night'],
  ['write', 'right', 'rite'], ['wright', 'right'], ['by', 'buy', 'bye'], ['see', 'sea'], ['seen', 'scene'], ['be', 'bee'],
  ['meet', 'meat'], ['weak', 'week'], ['wait', 'weight'], ['way', 'weigh'], ['whole', 'hole'], ['hour', 'our'], ['wear', 'where'],
  ['which', 'witch'], ['weather', 'whether'], ['would', 'wood'], ['peace', 'piece'], ['plain', 'plane'], ['pair', 'pear'],
  ['principal', 'principle'], ['rain', 'reign', 'rein'], ['road', 'rode'], ['role', 'roll'], ['sail', 'sale'], ['sent', 'cent', 'scent'],
  ['son', 'sun'], ['some', 'sum'], ['steal', 'steel'], ['tail', 'tale'], ['threw', 'through'], ['flour', 'flower'], ['made', 'maid'],
  ['mail', 'male'], ['allowed', 'aloud'], ['blew', 'blue'], ['brake', 'break'], ['cell', 'sell'], ['dear', 'deer'], ['die', 'dye'],
  ['fair', 'fare'], ['heal', 'heel'], ['heard', 'herd'], ['higher', 'hire'], ['in', 'inn'], ['led', 'lead'], ['lessen', 'lesson'],
  ['passed', 'past'], ['red', 'read'], ['soul', 'sole'], ['stair', 'stare'], ['their', "there're"], ['vain', 'vein'], ['waist', 'waste'],
  ['great', 'grate'], ['bear', 'bare'], ['eye', 'i'], ['oh', 'o', 'owe'], ['ok', 'okay'], ['mr', 'mister'], ['mrs', 'missus'],
  ['dr', 'doctor'], ['st', 'saint'], ['till', 'til', 'until'], ['alright', 'all right'], ['everyday', 'every day'],
].map((g) => g.filter((w) => !w.includes(' '))));

/** 단어 → 동음어 묶음 번호들. */
const SOUND = new Map();
HOMOPHONES.forEach((g, i) => { for (const w of g) SOUND.set(w, [...(SOUND.get(w) || []), i]); });

/**
 * 말하기 비교의 단어 동치: sameKey + 동음어(축약형은 정규형 조각으로 비교되므로 묶음의 축약형은 참고용).
 * @param {string} a
 * @param {string} b
 */
export function sameSpoken(a, b) {
  if (sameKey(a, b)) return true;
  const ga = SOUND.get(a);
  const gb = SOUND.get(b);
  return !!ga && !!gb && ga.some((i) => gb.includes(i));
}

/** 영국 철자 → 미국 철자(기본형). 접미사 s/es/ed/ing/er/ers/ful/ite/able도 처리한다. */
export const UK_US = Object.freeze({
  colour: 'color', favour: 'favor', honour: 'honor', labour: 'labor', neighbour: 'neighbor', behaviour: 'behavior',
  flavour: 'flavor', humour: 'humor', rumour: 'rumor', harbour: 'harbor', armour: 'armor', vapour: 'vapor', odour: 'odor',
  glamour: 'glamor', parlour: 'parlor', endeavour: 'endeavor', valour: 'valor', vigour: 'vigor', savour: 'savor',
  centre: 'center', theatre: 'theater', metre: 'meter', litre: 'liter', fibre: 'fiber', calibre: 'caliber', sombre: 'somber',
  organise: 'organize', realise: 'realize', recognise: 'recognize', apologise: 'apologize', criticise: 'criticize',
  emphasise: 'emphasize', memorise: 'memorize', organisation: 'organization', civilisation: 'civilization', analyse: 'analyze',
  paralyse: 'paralyze', defence: 'defense', offence: 'offense', licence: 'license', pretence: 'pretense',
  travelled: 'traveled', travelling: 'traveling', traveller: 'traveler', cancelled: 'canceled', cancelling: 'canceling',
  labelled: 'labeled', modelling: 'modeling', jewellery: 'jewelry', grey: 'gray', programme: 'program', catalogue: 'catalog',
  dialogue: 'dialog', analogue: 'analog', practise: 'practice', tyre: 'tire', aluminium: 'aluminum', mould: 'mold',
  plough: 'plow', ageing: 'aging', judgement: 'judgment', enrol: 'enroll', fulfil: 'fulfill', skilful: 'skillful',
  cosy: 'cozy', pyjamas: 'pajamas', sceptical: 'skeptical', manoeuvre: 'maneuver', oestrogen: 'estrogen', storey: 'story',
});

/** 간투어(SRS-SPK-007). */
export const FILLERS = Object.freeze(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'hmm', 'hm', 'mm', 'mhm']);
const FILLER_SET = new Set(FILLERS);

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SMALL = new Map([...UNITS.map((w, i) => [w, i]), ...TEENS.map((w, i) => [w, 10 + i])]);
const TENS_MAP = new Map(TENS.map((w, i) => [w, i * 10]).filter(([w]) => w));
const COMPOUND = new RegExp(`^(${TENS.filter(Boolean).join('|')})(${UNITS.slice(1).join('|')})$`); // twentyfive(하이픈 제거형)

/**
 * 원래 단어 목록으로 나눈다.
 * @param {string} text
 * @returns {string[]}
 */
function splitRaw(text) {
  return String(text || '').replace(/[—–]/g, ' ').split(/\s+/).filter(Boolean);
}

/**
 * 원래 단어의 비교 키.
 * @param {string} raw
 * @param {boolean} strict
 */
export function wordKey(raw, strict = false) {
  const s = raw.replace(/[‘’ʼ]/g, "'");
  if (strict) return s;
  return s.toLowerCase().replace(/-/g, '').replace(/[^a-z0-9']/g, '').replace(/^'+|'+$/g, '');
}

/** 1~99 수 단어(1토큰) 값. */
function below100(k) {
  if (SMALL.has(k)) return SMALL.get(k);
  if (TENS_MAP.has(k)) return TENS_MAP.get(k);
  const m = COMPOUND.exec(k);
  return m ? TENS_MAP.get(m[1]) + SMALL.get(m[2]) : null;
}

/**
 * keys[i]부터 수 단어 구(0~1,000)를 읽는다.
 * 형식: [1~9|a] hundred [and] [1~99] | (one|a) thousand | 1~99 (twenty five처럼 띄어 쓴 형태 포함)
 * @param {string[]} keys
 * @param {number} i
 * @returns {{ value: number, len: number } | null}
 */
function parseNumber(keys, i) {
  const k0 = keys[i];
  const k1 = keys[i + 1];
  if ((k0 === 'one' || k0 === 'a') && k1 === 'thousand') return { value: 1000, len: 2 };
  let value = 0;
  let len = 0;
  const lead = k0 === 'a' ? 1 : SMALL.has(k0) && SMALL.get(k0) >= 1 && SMALL.get(k0) <= 9 ? SMALL.get(k0) : null;
  if (lead != null && k1 === 'hundred') {
    value = lead * 100;
    len = 2;
    const tail = keys[i + len] === 'and' && below100(keys[i + len + 1] || '') != null ? 1 : 0;
    const rest = readBelow100(keys, i + len + tail);
    if (rest) { value += rest.value; len += tail + rest.len; }
    return { value, len };
  }
  return readBelow100(keys, i);
}

/** 1~99(twenty five처럼 두 토큰 포함). */
function readBelow100(keys, i) {
  const v = below100(keys[i] || '');
  if (v == null) return null;
  if (TENS_MAP.has(keys[i])) {
    const u = SMALL.get(keys[i + 1]);
    if (u != null && u >= 1 && u <= 9) return { value: v + u, len: 2 };
  }
  return { value: v, len: 1 };
}

/** 영국 철자 → 미국 철자(접미사 포함). */
function usSpelling(k) {
  if (UK_US[k]) return UK_US[k];
  for (const suf of ['s', 'es', 'ed', 'ing', 'er', 'ers', 'ful', 'ite', 'able', 'ation', 'ations']) {
    if (k.endsWith(suf)) {
      const base = k.slice(0, -suf.length);
      if (UK_US[base]) return UK_US[base] + suf;
      if (UK_US[base + 'e']) return UK_US[base + 'e'].replace(/e$/, '') + suf; // organised → organized
    }
  }
  return k;
}

/**
 * 말하기 동치 정규형: 수 단어 구는 숫자 1토큰으로 합치고(가중치 = 단어 수), 축약형은 두 조각으로 나눈다(가중치 0.5씩).
 * 조각의 raw는 첫 조각에만 두고 둘째 조각은 ''(화면은 오류일 때만 키를 보인다).
 * @param {RefToken[]} toks
 * @returns {RefToken[]}
 */
function speechCanon(toks) {
  /** @type {RefToken[]} */
  const out = [];
  const keys = toks.map((x) => x.key);
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    const num = /^\d+$/.test(keys[i]) ? null : parseNumber(keys, i);
    if (num && toks.slice(i, i + num.len).every((x) => x.sent === t.sent)) { // 같은 문장 안에서만 합친다
      const part = toks.slice(i, i + num.len);
      out.push({ raw: part.map((x) => x.raw).join(' '), key: String(num.value), w: num.len, sent: t.sent });
      i += num.len;
      continue;
    }
    const exp = CONTRACTIONS[keys[i]];
    if (exp) {
      out.push({ raw: t.raw, key: exp[0], w: 0.5, sent: t.sent }, { raw: '', key: exp[1], w: 0.5, sent: t.sent });
    } else {
      out.push({ ...t, key: usSpelling(keys[i]) });
    }
    i += 1;
  }
  return out;
}

/**
 * 문장(들)을 비교 토큰으로 만든다.
 * @param {string | string[]} text 문자열 또는 문장 배열(토큰에 문장 번호 sent가 붙는다)
 * @param {{ strict?: boolean, speech?: boolean, dropFillers?: boolean }} [opt]
 * @returns {RefToken[]}
 */
export function tokenize(text, opt = {}) {
  const list = Array.isArray(text) ? text : [text];
  let toks = list.flatMap((s, sent) => splitRaw(s).map((raw) => ({ raw, key: wordKey(raw, !!opt.strict), w: 1, sent })))
    .filter((x) => x.key);
  if (opt.dropFillers) toks = toks.filter((x) => !FILLER_SET.has(x.key));
  return opt.speech ? speechCanon(toks) : toks;
}

/**
 * 붙여 쓰기 차이 보정: 이웃한 두 토큰을 이어 붙인 키가 상대편에만 있으면 한 토큰으로 합친다
 * (battle field ↔ battlefield). 두 단어가 상대편에 각각 있으면 합치지 않는다.
 * @template {{ raw: string, key: string, w?: number, sent?: number }} T
 * @param {T[]} toks
 * @param {Set<string>} other 상대편 키 집합
 * @returns {T[]}
 */
function joinCompounds(toks, other) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (b && a.sent === b.sent && other.has(a.key + b.key) && !(other.has(a.key) && other.has(b.key))) {
      out.push({ ...a, raw: a.raw + ' ' + b.raw, key: a.key + b.key, ...(a.w != null ? { w: a.w + b.w } : {}) });
      i++;
    } else out.push(a);
  }
  return out;
}

/**
 * 문자 단위 편집 거리(Levenshtein).
 * @param {string} a
 * @param {string} b
 */
export function charDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * 철자 오류 판정(SRS-WRT-004): 문자 편집 거리 ≤ max(1, ⌊원문 단어 길이/3⌋).
 * @param {string} ref
 * @param {string} hyp
 */
export function isSpellingError(ref, hyp) {
  return charDistance(ref, hyp) <= Math.max(1, Math.floor(ref.length / 3));
}

/**
 * 단어 정렬(최소 편집 거리 DP + 우선순위 되짚기).
 * @param {string[]} a 원문 키
 * @param {string[]} b 입력 키
 * @param {(x: string, y: string) => boolean} [eq] 키 동치(기본: ===)
 * @returns {{ type: 'eq'|'sub'|'del'|'ins', r?: number, h?: number, similar?: boolean }[]}
 */
export function align(a, b, eq = (x, y) => x === y) {
  const n = a.length;
  const m = b.length;
  const W = m + 1;
  const D = new Int32Array((n + 1) * W);
  for (let i = 0; i <= n; i++) D[i * W] = i;
  for (let j = 0; j <= m; j++) D[j] = j;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = D[(i - 1) * W + j - 1] + (eq(a[i - 1], b[j - 1]) ? 0 : 1);
      const up = D[(i - 1) * W + j] + 1;
      const left = D[i * W + j - 1] + 1;
      D[i * W + j] = diag < up ? (diag < left ? diag : left) : (up < left ? up : left);
    }
  }
  const simCache = new Map();
  const similar = (i, j) => {
    const k = i * W + j;
    if (!simCache.has(k)) simCache.set(k, isSpellingError(a[i], b[j]));
    return simCache.get(k);
  };
  const ops = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const cur = D[i * W + j];
    if (i > 0 && j > 0 && eq(a[i - 1], b[j - 1]) && D[(i - 1) * W + j - 1] === cur) {
      ops.push({ type: 'eq', r: i - 1, h: j - 1 }); i--; j--; continue;
    }
    const canSub = i > 0 && j > 0 && D[(i - 1) * W + j - 1] + 1 === cur;
    if (canSub && similar(i - 1, j - 1)) { ops.push({ type: 'sub', r: i - 1, h: j - 1, similar: true }); i--; j--; continue; }
    if (j > 0 && D[i * W + j - 1] + 1 === cur) { ops.push({ type: 'ins', h: j - 1 }); j--; continue; }
    if (i > 0 && D[(i - 1) * W + j] + 1 === cur) { ops.push({ type: 'del', r: i - 1 }); i--; continue; }
    ops.push({ type: 'sub', r: i - 1, h: j - 1, similar: false }); i--; j--;
  }
  return ops.reverse();
}

const round1 = (x) => Math.round(x * 10) / 10;

/**
 * 일치율(SRS-WRT-006).
 * @param {DiffCounts} c
 */
export function matchRate(c) {
  if (c.N <= 0) return c.A > 0 ? 0 : 100;
  return round1(Math.max(0, (c.N - (c.M + c.A + c.S + c.O)) / c.N) * 100);
}

/**
 * 원문과 입력(쓰기 입력 또는 STT 결과)을 비교한다.
 * @param {string | string[]} reference 원문(문장 배열이면 토큰에 문장 번호가 붙는다)
 * @param {string} input
 * @param {{ strict?: boolean, speech?: boolean, ignoreFillers?: boolean }} [opt]
 *   strict: 쓰기 엄격 모드, speech: 말하기 동치 적용, ignoreFillers: 간투어 무시(말하기 기본 켜짐)
 * @returns {CompareResult}
 */
export function compareTexts(reference, input, opt = {}) {
  const strict = !!opt.strict && !opt.speech;
  let ref = tokenize(reference, { strict, speech: !!opt.speech });
  let hyp = tokenize(input, { strict, speech: !!opt.speech, dropFillers: !!opt.speech && opt.ignoreFillers !== false })
    .map(({ raw, key }) => ({ raw, key }));
  hyp = joinCompounds(hyp, new Set(ref.map((x) => x.key)));
  ref = joinCompounds(ref, new Set(hyp.map((x) => x.key)));
  const same = opt.speech ? sameSpoken : sameKey;
  /** @type {DiffOp[]} */
  const ops = [];
  for (const o of align(ref.map((x) => x.key), hyp.map((x) => x.key), same)) {
    if (o.type === 'eq') ops.push({ type: 'eq', r: o.r, h: o.h });
    else if (o.type === 'del') ops.push({ type: 'miss', r: o.r });
    else if (o.type === 'ins') ops.push({ type: 'extra', h: o.h });
    else if (o.similar) ops.push({ type: 'spell', r: o.r, h: o.h });
    else ops.push({ type: 'miss', r: o.r }, { type: 'extra', h: o.h }); // 철자 기준을 넘는 대체
  }
  // 순서 오류: 같은 키의 누락·추가를 앞에서부터 짝짓는다.
  let pairNo = 0;
  const extras = ops.filter((o) => o.type === 'extra');
  for (const miss of ops.filter((o) => o.type === 'miss')) {
    const ex = extras.find((e) => e.type === 'extra' && same(hyp[e.h].key, ref[miss.r].key));
    if (ex) { miss.type = 'order'; ex.type = 'order'; miss.pair = ex.pair = pairNo++; }
  }
  const counts = { N: 0, M: 0, A: 0, S: 0, O: pairNo };
  for (const t of ref) counts.N += t.w;
  for (const o of ops) {
    if (o.type === 'miss') counts.M += ref[o.r].w;
    else if (o.type === 'extra') counts.A += 1;
    else if (o.type === 'spell') counts.S += 1;
  }
  return { ref, hyp, ops, counts, rate: matchRate(counts) };
}

/**
 * 오류가 있는 문장 번호(정렬 순서상 추가 단어는 바로 앞 원문 단어의 문장에 속한다).
 * @param {CompareResult} res
 * @returns {number[]}
 */
export function errorSentences(res) {
  const set = new Set();
  let last = res.ref[0]?.sent ?? 0;
  for (const o of res.ops) {
    if (o.r != null) last = res.ref[o.r].sent;
    if (o.type !== 'eq') set.add(last);
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * 오류가 있는 원문 토큰 번호(누락·철자·순서). 빈칸 변환·취약 단어 재학습에 쓴다(SRS-WRT-007, SRS-SPK-013).
 * @param {CompareResult} res
 * @returns {Set<number>}
 */
export function errorRefIndexes(res) {
  return new Set(res.ops.filter((o) => o.type !== 'eq' && o.type !== 'extra' && o.r != null).map((o) => o.r));
}

/**
 * 오류 단어를 빈칸으로 바꾼 문장(SRS-WRT-007 빈칸 변환). 문장부호는 남긴다.
 * @param {CompareResult} res
 * @param {number} sent 문장 번호
 */
export function blankedSentence(res, sent) {
  const errs = errorRefIndexes(res);
  return res.ref.map((t, i) => (t.sent !== sent ? null : errs.has(i) ? t.raw.replace(/[\p{L}\p{N}']/gu, '_') : t.raw))
    .filter((x) => x != null).join(' ');
}

/**
 * 저장용 요약(diff_json). 화면 다시 그리기에 필요한 최소 정보만 남긴다.
 * @param {CompareResult} res
 */
export function diffJson(res) {
  return {
    ref: res.ref.map((t) => [t.raw, t.sent]), hyp: res.hyp.map((t) => t.raw),
    ops: res.ops.map((o) => [o.type, o.r ?? -1, o.h ?? -1, o.pair ?? -1]), counts: res.counts,
  };
}
