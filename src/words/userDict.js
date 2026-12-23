/**
 * 사용자 사전(SRS-DIC-009): 사용자가 정한 단어·구의 뜻. 항목마다 카테고리(복수)를 달고,
 * 패키지 카테고리와 하나라도 겹치는 항목(카테고리가 없는 항목은 모든 패키지)을 사전 검색·문장 번역에서 먼저 보인다.
 * 같은 표제어에 카테고리가 다른 항목을 여러 개 둘 수 있다(예: spirit — 기독교 "성령", 철학 "정신").
 *
 * 처리 로직:
 * - term_key = 소문자·곧은 따옴표·단어 사이 공백 하나(문장부호 제거). 단어 검색은 원형 후보·원문 형태의 키로,
 *   구 검색은 구 전체 키로 찾는다.
 * - 적용 범위(appliesTo): 맥락 카테고리가 없으면(undefined, 패키지 밖 화면) 모든 항목, 배열이면 공통 항목 + 겹치는 항목.
 * - 문장 안 용어(termsInText): 한 단어 항목은 문장 토큰의 원형 후보와, 여러 단어 항목은 정규화한 문장 안 단어 경계 일치로 찾는다.
 */
import { STORES, transaction, promisify, newId, now, KeyedError } from '../data/index.js';
import { POS_KEYS } from './provider.js';
import { wordTokens, lemmaCandidates } from './lemma.js';

/** 입력 한도. */
export const USER_DICT_LIMITS = Object.freeze({ term: 100, meaning: 500, note: 1000, categories: 20, entries: 20000, senses: 10, meanings: 20 });

/**
 * 뜻 목록 정리(SRS-DIC-009 ⑤): 줄별 뜻 [{ pos, meanings[] }]. 뜻 칸은 쉼표·세미콜론·줄바꿈으로 여러 뜻을 나눈다
 * (괄호 안 쉼표는 나누지 않음). 같은 품사라도 줄은 합치지 않고, 빈 뜻·줄 안의 중복 뜻·완전히 같은 줄은 뺀다.
 * 입력에 senses가 없으면 이전 형식(meaning + pos)을 뜻 하나로 본다.
 * @param {any} input
 * @returns {{ pos: string, meanings: string[] }[]}
 */
export function normalizeSenses(input) {
  const split = (v) => {
    if (Array.isArray(v)) return v.flatMap(split);
    const out = [];
    let depth = 0, cur = '';
    for (const ch of String(v ?? '')) {
      if ('(（['.includes(ch)) depth++;
      else if (')）]'.includes(ch)) depth = Math.max(0, depth - 1);
      if (!depth && /[,;\n，；]/.test(ch)) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map((x) => x.trim()).filter(Boolean);
  };
  const raw = Array.isArray(input.senses) && input.senses.length ? input.senses
    : [{ pos: input.pos, meanings: input.meaning == null ? [] : [String(input.meaning).trim()] }];
  // 줄(뜻 묶음)마다 따로 둔다: 같은 품사라도 사용자가 다른 줄에 적은 뜻은 다른 뜻이므로 합치지 않는다(v0.48.0 사용자 요구).
  // 한 줄 안의 같은 뜻과, 품사·뜻이 완전히 같은 줄만 하나로 줄인다.
  const out = [];
  const seen = new Set();
  for (const sn of raw) {
    const pos = POS_KEYS.includes(sn?.pos) ? sn.pos : '';
    const meanings = [];
    for (const m of (Array.isArray(input.senses) && input.senses.length ? split(sn?.meanings) : (sn?.meanings || []).filter(Boolean))) if (!meanings.includes(m)) meanings.push(m);
    const key = `${pos}\u0001${meanings.join('\u0001')}`;
    if (!meanings.length || seen.has(key)) continue;
    seen.add(key);
    out.push({ pos, meanings });
  }
  return out;
}

/** 뜻 목록을 한 줄 글로(검색·이전 형식 meaning 필드). 첫 뜻이 대표 뜻이다(glossMeaning). */
export const sensesText = (senses) => senses.flatMap((x) => x.meanings).join(', ');

/**
 * 표제어 키(대소문자·따옴표·문장부호·공백 무시).
 * @param {string} text
 */
export function termKey(text) {
  return String(text || '').normalize('NFC').replace(/[’‘`]/g, "'").toLowerCase()
    .replace(/[^\p{L}\p{N}'\- ]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * 맥락 카테고리에 이 항목이 적용되는지.
 * @param {{ categories?: string[] }} entry
 * @param {string[] | undefined | null} cats 패키지 카테고리(undefined·null = 패키지 밖: 모두 적용)
 */
export function appliesTo(entry, cats) {
  if (!Array.isArray(cats)) return true;
  const ec = entry.categories || [];
  return !ec.length || ec.some((c) => cats.includes(c));
}

/**
 * 적용 순서: 맥락 카테고리와 겹치는 항목 → 공통 항목 → 나머지, 같은 순위는 최근 수정 순.
 * @param {any[]} list @param {string[] | undefined | null} cats
 */
export function rankEntries(list, cats) {
  const score = (e) => (Array.isArray(cats) && (e.categories || []).some((c) => cats.includes(c)) ? 0 : (e.categories || []).length ? 2 : 1);
  return [...list].sort((a, b) => score(a) - score(b) || String(b.updated_at).localeCompare(String(a.updated_at)));
}

/**
 * 입력 검증·정리.
 * @param {any} input
 * @param {Set<string>} [validCats] 있는 카테고리 ID(없으면 검사 생략)
 */
export function cleanEntry(input, validCats) {
  const term = String(input.term || '').trim().replace(/\s+/g, ' ');
  const senses = normalizeSenses(input);
  const meaning = sensesText(senses);
  const note = String(input.note || '').trim();
  if (!termKey(term)) throw new KeyedError('udict.err.term');
  if (term.length > USER_DICT_LIMITS.term) throw new KeyedError('udict.err.long', { field: 'term', max: USER_DICT_LIMITS.term });
  if (!meaning) throw new KeyedError('udict.err.meaning');
  if (senses.length > USER_DICT_LIMITS.senses || senses.some((x) => x.meanings.length > USER_DICT_LIMITS.meanings)) throw new KeyedError('udict.err.senses', { max: USER_DICT_LIMITS.meanings });
  if (meaning.length > USER_DICT_LIMITS.meaning) throw new KeyedError('udict.err.long', { field: 'meaning', max: USER_DICT_LIMITS.meaning });
  if (note.length > USER_DICT_LIMITS.note) throw new KeyedError('udict.err.long', { field: 'note', max: USER_DICT_LIMITS.note });
  const categories = [...new Set((input.categories || []).filter((c) => typeof c === 'string' && (!validCats || validCats.has(c))))];
  if (categories.length > USER_DICT_LIMITS.categories) throw new KeyedError('udict.err.cats', { max: USER_DICT_LIMITS.categories });
  // pos·meaning은 대표(첫 품사·모든 뜻 한 줄)로 함께 둔다(이전 형식 읽기·검색·기계 번역 대표 뜻).
  // translate: 문장 번역 때 원문 속 이 용어를 뜻으로 바꿔 보낸다(기본 켬, 사용자가 항목마다 끌 수 있음).
  return { term, term_key: termKey(term), meaning, note, pos: senses[0]?.pos || '', senses, categories, translate: input.translate !== false };
}

/** @type {any[] | null} 메모리 사본(검색마다 저장소를 읽지 않게). 쓰기 때 비운다. */
let memo = null;

/** 모든 사용자 사전 항목. */
export async function listUserDict() {
  if (!memo) memo = await transaction([STORES.userDict], 'readonly', (tx) => promisify(tx.objectStore(STORES.userDict).getAll()));
  return memo;
}

/**
 * 항목 저장(새로 만들기·고치기).
 * @param {{ id?: string, term: string, meaning?: string, pos?: string, senses?: { pos: string, meanings: string[] | string }[], note?: string, categories?: string[], translate?: boolean }} input
 * @param {Set<string>} [validCats]
 */
export async function saveUserEntry(input, validCats) {
  const clean = cleanEntry(input, validCats);
  const rec = await transaction([STORES.userDict], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.userDict);
    const cur = input.id ? await promisify(os.get(input.id)) : null;
    if (!cur && (await promisify(os.count())) >= USER_DICT_LIMITS.entries) throw new KeyedError('udict.err.max', { max: USER_DICT_LIMITS.entries });
    const t = now();
    const r = { ...(cur || { id: input.id || newId(), created_at: t }), ...clean, updated_at: t };
    os.put(r);
    return r;
  });
  memo = null;
  return rec;
}

/**
 * 한 표제어의 항목 전체(편집기가 한 단어의 뜻을 카테고리별로 모아 보인다). 저장 순서(order) → 만든 순.
 * @param {string} term
 * @param {any[]} [list] 시험용 목록
 */
export async function termEntries(term, list) {
  const key = termKey(term);
  if (!key) return [];
  return (list || await listUserDict()).filter((e) => e.term_key === key)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.created_at).localeCompare(String(b.created_at)));
}

/**
 * 같은 카테고리 묶음끼리 모은다(뜻별 카테고리 → 항목). 카테고리 순서와 관계없이 같은 집합이면 한 묶음, 묶음 순서 = 처음 나온 순.
 * @param {{ pos: string, ko: string, cats?: string[] }[]} rows 편집기 줄
 * @returns {{ categories: string[], senses: { pos: string, meanings: string }[] }[]}
 */
export function groupRowsByCategories(rows) {
  const groups = new Map();
  for (const r of rows) {
    if (!String(r.ko || '').trim()) continue;
    const categories = [...new Set(r.cats || [])].sort();
    const k = categories.join('\u0001');
    if (!groups.has(k)) groups.set(k, { categories, senses: [] });
    groups.get(k).senses.push({ pos: r.pos, meanings: r.ko });
  }
  return [...groups.values()];
}

/**
 * 한 표제어의 뜻을 뜻별 카테고리로 저장한다(SRS-DIC-009). 카테고리가 같은 뜻끼리 항목 하나가 되고(저장 구조는 항목 = 카테고리 묶음 그대로),
 * 이전 항목 중 카테고리가 같은 것은 ID를 이어 쓰며, 남은 이전 항목은 지운다. 메모·문장 번역 적용은 표제어 단위로 모든 항목에 같게 둔다.
 * 한 트랜잭션이라 중간에 실패하면 아무것도 바뀌지 않는다.
 * @param {{ ids: string[], term: string, rows: { pos: string, ko: string, cats?: string[] }[], note?: string, translate?: boolean }} input
 *   ids: 이 편집기가 연 이전 항목들
 * @param {Set<string>} [validCats]
 * @returns {Promise<any[]>} 저장한 항목(묶음 순)
 */
export async function saveUserTerm(input, validCats) {
  const groups = groupRowsByCategories(input.rows);
  if (!groups.length) throw new KeyedError('udict.err.meaning');
  const cleans = groups.map((g) => cleanEntry({ term: input.term, senses: g.senses, note: input.note, categories: g.categories, translate: input.translate }, validCats));
  const recs = await transaction([STORES.userDict], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.userDict);
    const old = (await Promise.all((input.ids || []).map((id) => promisify(os.get(id))))).filter(Boolean);
    const count = await promisify(os.count());
    if (count - old.length + cleans.length > USER_DICT_LIMITS.entries && cleans.length > old.length) throw new KeyedError('udict.err.max', { max: USER_DICT_LIMITS.entries });
    const t = now();
    const free = [...old];
    const out = cleans.map((c, i) => {
      // 카테고리가 같은 이전 항목의 ID·만든 시각을 이어 쓴다(카테고리 ID는 cleanEntry가 거른 값으로 비교).
      const at = free.findIndex((o) => [...(o.categories || [])].sort().join() === [...c.categories].sort().join());
      const prev = at >= 0 ? free.splice(at, 1)[0] : null;
      const r = { ...(prev || { id: newId(), created_at: t }), ...c, order: i, updated_at: t };
      os.put(r);
      return r;
    });
    for (const o of free) os.delete(o.id);
    return out;
  });
  memo = null;
  return recs;
}

/** 항목 삭제. @param {string[]} ids */
export async function deleteUserEntries(ids) {
  await transaction([STORES.userDict], 'readwrite', (tx) => { for (const id of ids) tx.objectStore(STORES.userDict).delete(id); });
  memo = null;
}

/** 외부(복원·초기화·카테고리 삭제) 변경 뒤 메모리 사본을 버린다. */
export function invalidateUserDict() { memo = null; }

/**
 * 키 목록 중 하나와 맞고 맥락에 적용되는 항목(적용 순서대로).
 * @param {string[]} keys termKey 값들
 * @param {string[] | undefined | null} cats
 * @param {any[]} [list] 시험용 목록
 */
export async function findUserEntries(keys, cats, list) {
  const all = list || await listUserDict();
  const ks = new Set(keys.map(termKey).filter(Boolean));
  return rankEntries(all.filter((e) => ks.has(e.term_key) && appliesTo(e, cats)), cats);
}

/**
 * 문장 안에 나오는 사용자 사전 용어(맥락에 적용되는 것만, 표제어당 하나, 문장 등장 순).
 * @param {string} text
 * @param {string[] | undefined | null} cats
 * @param {{ lemmaDict?: Map<string, any> | Record<string, any> | null, list?: any[] }} [opt]
 * @returns {Promise<{ entry: any, at: number }[]>}
 */
export async function termsInText(text, cats, opt = {}) {
  const all = (opt.list || await listUserDict()).filter((e) => appliesTo(e, cats));
  if (!all.length) return [];
  const norm = ` ${termKey(text)} `;
  const tokens = wordTokens(text);
  const tokenKeys = tokens.map((tk) => new Set([termKey(tk.text), ...(opt.lemmaDict ? lemmaCandidates(tk.text, opt.lemmaDict) : [])]));
  const best = new Map();
  for (const e of rankEntries(all, cats)) {
    if (best.has(e.term_key)) continue;
    let at = -1;
    if (e.term_key.includes(' ')) at = norm.indexOf(` ${e.term_key} `);
    else { const i = tokenKeys.findIndex((s) => s.has(e.term_key)); at = i < 0 ? -1 : tokens[i].start; }
    if (at >= 0) best.set(e.term_key, { entry: e, at });
  }
  return [...best.values()].sort((a, b) => a.at - b.at);
}

/**
 * 항목의 품사별 뜻(이전 형식 항목은 meaning·pos로 만든다).
 * @param {any} e
 * @returns {{ pos: string, meanings: string[] }[]}
 */
export const entrySenses = (e) => (Array.isArray(e?.senses) && e.senses.length ? e.senses : normalizeSenses({ meaning: e?.meaning, pos: e?.pos }));

/**
 * 기계 번역용 대표 뜻: 첫 뜻 하나(쉼표·세미콜론·빗금·가운뎃점 앞), 괄호 보충은 뺀다.
 * @param {string} meaning
 */
export function glossMeaning(meaning) {
  // 괄호 보충을 먼저 빼야 괄호 안 쉼표에서 잘리지 않는다("보혜사(성령, 위로자), 변호자" → "보혜사").
  const plain = String(meaning || '').replace(/\s*[(（][^)）]*[)）]/g, '');
  return (plain.split(/[;,/·\n]/)[0] || '').trim();
}

/** 항목의 기계 번역 대표 뜻 = 첫 품사의 첫 뜻. */
export const entryGloss = (e) => glossMeaning(entrySenses(e)[0]?.meanings[0] || e?.meaning || '');

/**
 * 내 사전을 기계 번역에 우선 적용하기 위한 원문 치환(SRS-DIC-009).
 * 번역기에는 사용자 용어 지정 기능이 없으므로(브라우저 번역기·MyMemory), 번역 전에 원문 속 내 사전 용어를 그 대표 뜻(한국어)으로 바꿔 보낸다.
 * 번역기는 이미 한국어인 부분을 그대로 두므로 번역문에 내 뜻이 들어간다.
 * - 여러 단어 항목을 먼저(긴 것 우선) 찾고, 한 단어 항목은 토큰의 원문 형태·원형 후보로 찾는다. 겹치는 자리는 먼저 잡은 것이 이긴다.
 * - 같은 표제어가 여러 번 나오면 모두 바꾼다. 항목 우선순위는 rankEntries(카테고리가 겹치는 뜻 → 공통 뜻), 패키지 카테고리와 겹치지 않는 항목은 쓰지 않는다(기본 뜻 = 번역기에 맡김).
 * @param {string} text
 * @param {string[] | undefined | null} cats
 * @param {{ lemmaDict?: Map<string, any> | Record<string, any> | null, list?: any[] }} [opt]
 * @returns {Promise<{ text: string, applied: { term: string, meaning: string }[] }>}
 */
export async function glossaryText(text, cats, opt = {}) {
  // "문장 번역에 적용"을 끈 항목(translate === false)은 바꾸지 않는다(이전 항목은 값이 없어 켠 것으로 본다).
  const all = rankEntries((opt.list || await listUserDict()).filter((e) => e.translate !== false && appliesTo(e, cats) && entryGloss(e)), cats);
  if (!all.length || !text) return { text, applied: [] };
  const byKey = new Map();
  for (const e of all) if (!byKey.has(e.term_key)) byKey.set(e.term_key, e);
  /** @type {{ s: number, e: number, mean: string, term: string }[]} */
  const spans = [];
  const free = (s, e) => spans.every((x) => e <= x.s || s >= x.e);
  // 여러 단어 항목: 원문에서 단어 경계 일치(대소문자 무시, 단어 사이 공백·하이픈 차이 무시)
  const multi = [...byKey.values()].filter((e) => e.term_key.includes(' ')).sort((a, b) => b.term_key.length - a.term_key.length);
  for (const e of multi) {
    const pat = e.term_key.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]")).join('[\\s-]+');
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${pat}(?![\\p{L}\\p{N}])`, 'giu');
    for (const m of text.matchAll(re)) if (free(m.index, m.index + m[0].length)) spans.push({ s: m.index, e: m.index + m[0].length, mean: entryGloss(e), term: e.term });
  }
  // 한 단어 항목: 토큰마다 원문 형태 → 원형 후보 순으로 찾는다
  for (const tk of wordTokens(text)) {
    if (!free(tk.start, tk.end)) continue;
    const keys = [termKey(tk.text), ...(opt.lemmaDict ? lemmaCandidates(tk.text, opt.lemmaDict) : [])];
    const e = keys.map((k) => byKey.get(k)).find((x) => x && !x.term_key.includes(' '));
    if (e) spans.push({ s: tk.start, e: tk.end, mean: entryGloss(e), term: e.term });
  }
  if (!spans.length) return { text, applied: [] };
  spans.sort((a, b) => a.s - b.s);
  let out = '', at = 0;
  for (const x of spans) { out += text.slice(at, x.s) + x.mean; at = x.e; }
  out += text.slice(at);
  const applied = [...new Map(spans.map((x) => [x.term, { term: x.term, meaning: x.mean }])).values()];
  return { text: out, applied };
}

/**
 * 단어 학습용: 즐겨찾기 단어의 뜻 앞에 내 사전 뜻을 붙인다(내 뜻 우선, 같은 품사·뜻은 한 번만).
 * 패키지 밖이므로 카테고리와 관계없이 표제어가 같은 항목을 모두 쓰되, 공통 항목을 먼저 둔다(rankEntries).
 * @param {{ lemma: string, senses?: any[] }} vocab
 * @param {any[]} list 내 사전 전체
 * @returns {any} 뜻을 합친 사본(내 사전 뜻이 없으면 원본)
 */
export function withUserSenses(vocab, list) {
  const key = termKey(vocab.lemma);
  const mine = rankEntries(list.filter((e) => e.term_key === key), undefined)
    .flatMap((e) => entrySenses(e).flatMap((x) => x.meanings.map((m) => ({ pos: x.pos || 'other', ko: m, en: '', examples: [] }))));
  if (!mine.length) return vocab;
  const seen = new Set();
  const senses = [...mine, ...(vocab.senses || [])].filter((s) => { const k = `${s.pos}|${s.ko}`; if (s.ko && seen.has(k)) return false; seen.add(k); return true; });
  return { ...vocab, senses };
}

/**
 * 0.37.0에서 사전 창 "뜻 추가"로 단어장에 넣은 뜻(mine 표시)을 내 사전으로 옮긴다(0.39.0, 한 번만 일어나는 정리).
 * 단어마다 카테고리 없는 항목 하나로 모으고(같은 표제어의 공통 항목이 있으면 거기에 더함), 단어장 뜻은 남기고 mine 표시만 지운다.
 * 한 트랜잭션이라 중간에 멈춰도 반쯤 옮겨진 상태가 남지 않고, 표시를 지우므로 다시 불러도 아무 일도 없다.
 * @returns {Promise<number>} 옮긴 단어 수
 */
export async function migrateVocabMeanings() {
  const V = STORES.vocabulary, U = STORES.userDict;
  const moved = await transaction([V, U], 'readwrite', async (tx) => {
    const vs = tx.objectStore(V), us = tx.objectStore(U);
    const vocab = (await promisify(vs.getAll())).filter((v) => (v.senses || []).some((x) => x.mine));
    if (!vocab.length) return 0;
    const entries = await promisify(us.getAll());
    for (const v of vocab) {
      const mineSenses = v.senses.filter((x) => x.mine && String(x.ko || '').trim()).map((x) => ({ pos: x.pos === 'other' ? '' : x.pos, meanings: [x.ko] }));
      if (mineSenses.length) {
        const key = termKey(v.display || v.lemma);
        const cur = entries.find((e) => e.term_key === key && !(e.categories || []).length);
        try {
          const clean = cleanEntry({ term: cur ? cur.term : (v.display || v.lemma), senses: [...(cur ? entrySenses(cur) : []), ...mineSenses], note: cur?.note || '', categories: [], translate: cur ? cur.translate !== false : true });
          const at = now();
          const rec = { ...(cur || { id: newId(), created_at: at }), ...clean, updated_at: at };
          await promisify(us.put(rec));
          if (!cur) entries.push(rec);
        } catch { /* 한도를 넘는 뜻은 옮기지 않고 단어장에 남긴다 */ }
      }
      await promisify(vs.put({ ...v, senses: v.senses.map(({ mine, ...x }) => x) }));
    }
    return vocab.length;
  });
  if (moved) memo = null;
  return moved;
}
