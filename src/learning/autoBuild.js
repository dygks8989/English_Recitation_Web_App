/**
 * 암송 콘텐츠 자동 생성(SRS-CNT-020)의 순수 함수. 문서 구조(장·절·문단·문장)를 묶음으로 나누고 단계 구성을 만든다.
 *
 * 처리 로직:
 * 1. 큰 묶음 = 1단계 장·절(첫 1단계 장·절 앞 본문은 따로 하나, 장·절이 없으면 문서 전체).
 *    블록 = 문단. 2·3단계 장·절 경계와 문장 앞 간격(gap_before > 0)에서도 새 블록을 시작한다.
 * 2. 작은 묶음: 블록이 smallMax 단어를 넘으면 ⌈단어 수 ÷ smallMax⌉개로 문장 경계에서 고르게 나눈다(balancedCuts).
 *    shortMin 단어 미만인 묶음은 같은 장·절(sec) 안에서 smallMax를 넘지 않는 한 다음 묶음과, 안 되면 앞 묶음과 합친다.
 * 3. 큰 묶음 분할: k = max(⌈단어 수 ÷ bigMax⌉, ⌈작은 묶음 수 ÷ groupMax⌉). 목표 위치(단어 수 × j/k)마다 가장 가까운
 *    작은 묶음 경계를 고르고, 그 경계가 목표 크기의 25%를 넘게 벗어나면 가장 가까운 문장 경계에서 자른다(묶음이 둘로 나뉜다).
 *    나눈 뒤에도 작은 묶음이 groupMax를 넘는 부분이 있으면 k를 하나 늘려 다시 나눈다.
 * 4. 단계(큰 묶음마다, 단계 수 = 3 + 9 × 작은 묶음 수, 작은 묶음이 하나면 범위가 같은 "전체" 단계 3개를 빼 9):
 *    묶음마다 [문장 순환: 한 문장씩 보며 듣기(해석 보기) → 끊어 읽기 해석 → 듣고 따라 말하기 2회(두 번 다 원문 보며)
 *    → 해석 보고 쓰기 → 듣고 안 보고 쓰기(v0.48.0) → 듣고 말하기, 다음 문장 … → 묶음 보며 듣기 → 숨기고 듣기 → 묶음 쓰기 → 묶음 말하기]
 *    → 전체 보며 듣기 → 숨기고 듣기 → 전체 쓰기 → 전체 말하기.
 *    문장 순환은 같은 settings.cycle 이름을 가진 연속 단계 6개이고 학습 화면(study.js)이 문장마다 돌아가며 실행한다
 *    (v0.29.0 사용자 요구: 한 문장을 듣기부터 말하기까지 끝내고 다음 문장으로).
 */
import { newComposition, newStep, CONTENT_LIMITS } from './compose.js';
import { normalizeSettings } from './stepTypes.js';

/** 기본 한도와 조절 범위(파라미터 P-34). */
export const AUTO_LIMITS = Object.freeze({
  bigMax: 1000, bigMin: 500, bigTop: 1500,
  smallMax: 160, smallMin: 80, smallTop: 300,
  shortMin: 40,
  groupMax: 12, // 3 + 9 × 12 = 111단계(CONTENT_LIMITS.steps 200 이하)
  tolerance: 0.25,
  rate: 1.0,
});

/** 단어 수(영문·숫자 토큰, 축약형·하이픈 단어는 하나). */
export function countWords(text) {
  return (String(text || '').match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length;
}

/**
 * 고르게 나누는 자르기 위치. 값 배열을 k개로, 누적 합이 목표(전체 × j/k)에 가장 가까운 경계에서 자른다.
 * @param {number[]} sizes 항목별 크기
 * @param {number} k 나눌 개수
 * @param {Set<number>} [allowed] 자를 수 있는 경계(항목 i 앞 = i). 없으면 1..n-1 전부
 * @returns {number[]} 오름차순 경계(각 부분은 비지 않는다)
 */
export function balancedCuts(sizes, k, allowed) {
  const n = sizes.length;
  k = Math.max(1, Math.min(k, n));
  const cum = [0];
  for (const x of sizes) cum.push(cum.at(-1) + x);
  const total = cum[n];
  const cuts = [];
  for (let j = 1; j < k; j++) {
    const target = (total * j) / k;
    const lo = (cuts.at(-1) ?? 0) + 1;
    const hi = n - (k - j); // 남은 부분마다 최소 1항목
    let best = -1;
    for (let b = lo; b <= hi; b++) {
      if (allowed && !allowed.has(b)) continue;
      if (best < 0 || Math.abs(cum[b] - target) < Math.abs(cum[best] - target)) best = b;
    }
    if (best < 0) continue;
    cuts.push(best);
  }
  return cuts;
}

/**
 * 문서 항목을 큰 묶음·블록으로 나눈다.
 * @param {any[]} items loadDocument().items(장·절·문단 평면 목록, 문단의 sentences는 문장 레코드)
 * @returns {{ chapter: any | null, blocks: { sec: string, sents: { id: string, words: number }[] }[] }[]}
 */
function sections(items) {
  const bigs = [];
  let cur = { chapter: null, blocks: [] };
  let sec = 'root';
  for (const it of items) {
    if (it.kind === 'chapter') {
      if (it.level === 1) {
        if (cur.blocks.length) bigs.push(cur);
        cur = { chapter: it, blocks: [] };
      }
      sec = it.id;
      continue;
    }
    let block = null;
    for (const s of it.sentences || []) {
      if (!s?.id) continue;
      if (!block || (s.gap_before ?? s.gap ?? 0) > 0) { block = { sec, sents: [] }; cur.blocks.push(block); }
      block.sents.push({ id: s.id, words: countWords(s.text) });
    }
  }
  if (cur.blocks.length) bigs.push(cur);
  return bigs;
}

const sum = (sents) => sents.reduce((n, s) => n + s.words, 0);
const group = (sec, sents) => ({ sec, sents, words: sum(sents) });

/**
 * 블록 → 작은 묶음(긴 블록 나누기, 짧은 묶음 합치기).
 * @param {{ sec: string, sents: any[] }[]} blocks
 * @param {{ smallMax: number, shortMin: number }} o
 */
function smallGroups(blocks, o) {
  const parts = [];
  for (const b of blocks) {
    const g = group(b.sec, b.sents);
    if (g.words <= o.smallMax || g.sents.length < 2) { parts.push(g); continue; }
    const cuts = balancedCuts(g.sents.map((s) => s.words), Math.ceil(g.words / o.smallMax));
    [0, ...cuts].forEach((a, i) => parts.push(group(b.sec, g.sents.slice(a, cuts[i] ?? g.sents.length))));
  }
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    let g = parts[i];
    while (g.words < o.shortMin && i + 1 < parts.length && parts[i + 1].sec === g.sec && g.words + parts[i + 1].words <= o.smallMax) {
      g = group(g.sec, [...g.sents, ...parts[++i].sents]);
    }
    const last = out.at(-1);
    if (g.words < o.shortMin && last && last.sec === g.sec && last.words + g.words <= o.smallMax) out[out.length - 1] = group(g.sec, [...last.sents, ...g.sents]);
    else out.push(g);
  }
  return out;
}

/**
 * 큰 묶음을 k개로 나눈다(작은 묶음 경계 우선, 목표에서 25% 넘게 벗어나면 문장 경계).
 * @param {{ sec: string, sents: any[], words: number }[]} groups
 * @param {number} k
 * @param {number} tolerance
 */
function splitBig(groups, k, tolerance) {
  const flat = groups.flatMap((g, gi) => g.sents.map((s) => ({ ...s, gi })));
  const sizes = flat.map((s) => s.words);
  const total = sum(flat);
  const groupEdges = new Set();
  flat.forEach((s, i) => { if (i > 0 && s.gi !== flat[i - 1].gi) groupEdges.add(i); });
  const cumAt = (b) => sum(flat.slice(0, b));
  const cuts = [];
  for (let j = 1; j < k; j++) {
    const target = (total * j) / k;
    const prev = cuts.at(-1) ?? 0;
    const remain = k - j;
    const pick = (allowed) => {
      let best = -1;
      for (let b = prev + 1; b <= flat.length - remain; b++) {
        if (allowed && !allowed.has(b)) continue;
        if (best < 0 || Math.abs(cumAt(b) - target) < Math.abs(cumAt(best) - target)) best = b;
      }
      return best;
    };
    let b = pick(groupEdges);
    if (b < 0 || Math.abs(cumAt(b) - target) > tolerance * (total / k)) b = pick(null);
    if (b > 0) cuts.push(b);
  }
  return [0, ...cuts].map((a, i) => {
    const part = flat.slice(a, cuts[i] ?? flat.length);
    const out = [];
    for (const s of part) {
      const last = out.at(-1);
      if (last && last.gi === s.gi) last.sents.push({ id: s.id, words: s.words });
      else out.push({ gi: s.gi, sec: groups[s.gi].sec, sents: [{ id: s.id, words: s.words }] });
    }
    return out.map((g) => group(g.sec, g.sents));
  });
}

/**
 * 자동 생성 계획(SRS-CNT-020).
 * @param {any[]} items loadDocument().items
 * @param {{ bigMax?: number, smallMax?: number, shortMin?: number, groupMax?: number }} [opt]
 * @returns {{ chapter: any | null, part: number, parts: number, words: number, groups: { sentenceIds: string[], words: number }[] }[]}
 */
export function planAuto(items, opt = {}) {
  const o = {
    bigMax: clampInt(opt.bigMax, AUTO_LIMITS.bigMin, AUTO_LIMITS.bigTop, AUTO_LIMITS.bigMax),
    smallMax: clampInt(opt.smallMax, AUTO_LIMITS.smallMin, AUTO_LIMITS.smallTop, AUTO_LIMITS.smallMax),
    shortMin: opt.shortMin ?? AUTO_LIMITS.shortMin,
    groupMax: opt.groupMax ?? AUTO_LIMITS.groupMax,
  };
  const plan = [];
  for (const big of sections(items)) {
    const groups = smallGroups(big.blocks, o);
    const words = sum(groups.flatMap((g) => g.sents));
    const sentences = groups.reduce((n, g) => n + g.sents.length, 0);
    let k = Math.min(sentences, Math.max(Math.ceil(words / o.bigMax), Math.ceil(groups.length / o.groupMax), 1));
    let parts = k > 1 ? splitBig(groups, k, AUTO_LIMITS.tolerance) : [groups];
    while (parts.some((p) => p.length > o.groupMax) && k < sentences) parts = splitBig(groups, ++k, AUTO_LIMITS.tolerance);
    parts.forEach((p, i) => plan.push({
      chapter: big.chapter, part: i + 1, parts: parts.length, words: sum(p.flatMap((g) => g.sents)),
      groups: p.map((g) => ({ sentenceIds: g.sents.map((s) => s.id), words: g.words })),
    }));
  }
  return plan;
}

function clampInt(v, lo, hi, d) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
}

/** 작은 묶음마다 단계 수: 문장 순환 6(듣기·끊어 읽기 해석·따라 말하기·해석 보고 쓰기·듣고 쓰기·말하기) + 묶음 3(듣기·쓰기·말하기). */
export const AUTO_CYCLE_STEPS = 6;
/** 큰 묶음 하나의 단계 수(작은 묶음이 하나면 같은 범위의 큰 묶음 단계 3개를 뺀다). */
export const autoStepCount = (groupCount) => (groupCount > 1 ? 3 + 9 * groupCount : 9);

/**
 * 큰 묶음 하나의 단계 목록(v0.29.0 사용자 요구: 한 문장씩 끝까지 → 작은 묶음 → 다음 작은 묶음 → 큰 묶음).
 * 작은 묶음마다:
 *   [문장 순환] 문장 하나를 보며 듣기 → 끊어 읽기 해석 → 듣고 따라 말하기 → 해석 보고 쓰기 → 듣고 안 보고 쓰기 → 듣고 말하기,
 *               그다음 문장으로(같은 cycle 이름의 연속 단계 6개를 학습 화면이 문장마다 돌아가며 실행)
 *   [작은 묶음] 보며 듣기 → 숨기고 듣기, 묶음 쓰기, 묶음 말하기
 * 끝으로 큰 묶음 듣기(보며 → 숨기고) → 쓰기 → 말하기(작은 묶음이 하나면 범위가 같으므로 뺀다).
 * @param {{ groups: { sentenceIds: string[] }[] }} big
 * @param {{ rate?: number, label: (key: string, params?: Record<string, any>) => string }} opt label: 단계 이름(화면이 번역)
 */
export function autoSteps(big, opt) {
  const rate = Math.min(2, Math.max(0.5, Number(opt.rate) || AUTO_LIMITS.rate));
  const all = big.groups.flatMap((g) => g.sentenceIds);
  const multi = big.groups.length > 1;
  const mk = (type, ids, name, s) => {
    const st = newStep(type, ids, 'range');
    st.settings = normalizeSettings(type, { ...st.settings, rate, ...s });
    st.name = name;
    return st;
  };
  const listenTwice = { unit: 'bundle', unitRepeat: 2, hideLast: true };
  const evalBase = { showText: false, passRate: 80, allowSkip: true, hints: { firstWord: false, listenOnce: false, autoPlay: true } };
  const L = (key, n) => opt.label(n ? `auto.step.${key}` : `auto.step.${key}One`, { n });
  return [
    ...big.groups.flatMap((g, i) => {
      const ids = g.sentenceIds;
      const n = multi ? i + 1 : 0;
      const cycle = `g${i + 1}`;
      return [
        mk('see_listen', ids, L('listenSent', n), { unit: 'sentence', translate: true, cycle }),
        mk('see_listen', ids, L('chunks', n), { unit: 'sentence', chunks: true, cycle }),
        mk('see_repeat', ids, L('follow', n), { unit: 'sentence', unitRepeat: 2, hideLast: false, translate: true, cycle }),
        // 듣고 쓰기 2단계(v0.48.0 사용자 요구): 해석(우리말 뜻)만 보고 쓰기 → 아무것도 안 보고 들은 뒤 쓰기
        mk('write_recite', ids, L('writeTr', n), { ...evalBase, unit: 'sentence', translate: true, hints: { ...evalBase.hints, autoPlay: false }, cycle }),
        mk('write_recite', ids, L('writeSent', n), { ...evalBase, unit: 'sentence', cycle }),
        mk('range_recite', ids, L('speakSent', n), { ...evalBase, unit: 'sentence', record: true, cycle }),
        mk('see_listen', ids, L('listen', n), listenTwice),
        mk('write_recite', ids, L('writeGroup', n), { ...evalBase, unit: 'bundle' }),
        mk('range_recite', ids, L('speakGroup', n), { ...evalBase, unit: 'bundle', record: true }),
      ];
    }),
    ...(multi ? [
      mk('see_listen', all, opt.label('auto.step.listenAllTwice'), listenTwice),
      mk('write_recite', all, opt.label('auto.step.writeAll'), { ...evalBase, unit: 'bundle' }),
      mk('range_recite', all, opt.label('auto.step.speakAll'), { ...evalBase, unit: 'bundle', record: true }),
    ] : []),
  ];
}

/**
 * 계획 → 완료 상태의 암송 콘텐츠 구성들.
 * @param {ReturnType<typeof planAuto>} plan
 * @param {{ packageId: string, fallbackName: string, rate?: number, batch: string,
 *           label: (key: string, params?: Record<string, any>) => string }} opt
 *   batch: 한 번에 만든 콘텐츠 묶음 ID(마지막 콘텐츠 완료 시 평가 안내에 쓴다)
 */
export function autoCompositions(plan, opt) {
  let base0 = NaN;
  return plan.map((big, i) => {
    const ch = big.chapter;
    const base = (ch ? [ch.number, ch.title].filter(Boolean).join(' ').trim() : '') || opt.fallbackName;
    const name = big.parts > 1 ? `${base} (${big.part}/${big.parts})` : base;
    const comp = newComposition({ packageId: opt.packageId, type: 'recitation', name: name.slice(0, CONTENT_LIMITS.name) });
    comp.content.status = 'done';
    comp.content.auto = { batch: opt.batch, index: i, total: plan.length };
    // 목록은 최근 수정 순이므로 앞 묶음일수록 1ms씩 늦은 시각을 줘 문서 순서대로 보이게 한다.
    // 기준 시각은 첫 콘텐츠 것 하나로 고정한다(만드는 사이 시계가 넘어가도 순서 유지).
    if (Number.isNaN(base0)) base0 = Date.parse(comp.content.created_at);
    const at = new Date(base0 + (plan.length - i)).toISOString();
    comp.content.created_at = at;
    comp.content.updated_at = at;
    comp.steps = autoSteps(big, opt);
    return comp;
  });
}
