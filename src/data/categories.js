/**
 * 카테고리 저장소(SRS-PKG-015, DIC-009): 기본 카테고리(categoryPresets.js) + 사용자 정의(categories 저장소).
 * 패키지(packages.categories)와 사용자 사전 항목(user_dict.categories)이 카테고리 ID 배열로 참조한다.
 * 사용자 정의 카테고리를 지우면 같은 트랜잭션에서 모든 참조를 뺀다(참조 무결성, SRS-DAT).
 */
import { STORES, promisify } from './db.js';
import { transaction, newId, now, KeyedError } from './repository.js';
import { PRESET_CATEGORIES, CATEGORY_GROUPS, categoryNameKey } from './categoryPresets.js';

export { PRESET_CATEGORIES, CATEGORY_GROUPS, categoryNameKey };

/** 카테고리 이름 최대 길이·사용자 정의 최대 개수. */
export const CATEGORY_LIMITS = Object.freeze({ name: 30, custom: 200 });

/**
 * 모든 카테고리(기본 → 사용자 정의 이름순).
 * @returns {Promise<{ id: string, name: string, group: string, preset?: boolean }[]>}
 */
export async function listAllCategories() {
  const custom = await transaction([STORES.categories], 'readonly', (tx) => promisify(tx.objectStore(STORES.categories).getAll()));
  custom.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return [...PRESET_CATEGORIES, ...custom];
}

/** ID → 카테고리 Map. @param {{ id: string }[]} list */
export const categoryMap = (list) => new Map(list.map((c) => [c.id, c]));

/** 이름 검증. 같은 이름(기본·사용자 정의 모두, 공백·대소문자 무시)이 있으면 오류. */
function checkName(name, all, selfId = null) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  if (!n) throw new KeyedError('category.err.empty');
  if (n.length > CATEGORY_LIMITS.name) throw new KeyedError('category.err.long', { max: CATEGORY_LIMITS.name });
  if (all.some((c) => c.id !== selfId && categoryNameKey(c.name) === categoryNameKey(n))) throw new KeyedError('category.err.dup', { name: n });
  return n;
}

/**
 * 사용자 정의 카테고리 추가.
 * @param {string} name
 */
export async function addCustomCategory(name) {
  return transaction([STORES.categories], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.categories);
    const custom = await promisify(os.getAll());
    if (custom.length >= CATEGORY_LIMITS.custom) throw new KeyedError('category.err.max', { max: CATEGORY_LIMITS.custom });
    const rec = { id: newId(), name: checkName(name, [...PRESET_CATEGORIES, ...custom]), group: 'custom', created_at: now() };
    os.put(rec);
    return rec;
  });
}

/**
 * 사용자 정의 카테고리 이름 바꾸기(기본 카테고리는 바꿀 수 없다).
 * @param {string} id @param {string} name
 */
export async function renameCategory(id, name) {
  return transaction([STORES.categories], 'readwrite', async (tx) => {
    const os = tx.objectStore(STORES.categories);
    const cur = await promisify(os.get(id));
    if (!cur) throw new KeyedError('category.err.notCustom');
    const rec = { ...cur, name: checkName(name, [...PRESET_CATEGORIES, ...await promisify(os.getAll())], id) };
    os.put(rec);
    return rec;
  });
}

/**
 * 사용자 정의 카테고리 삭제. 패키지·사용자 사전 항목의 참조를 같은 트랜잭션에서 뺀다.
 * @param {string} id
 * @returns {Promise<{ packages: number, entries: number }>} 참조를 뺀 개수
 */
export async function deleteCategory(id) {
  return transaction([STORES.categories, STORES.packages, STORES.userDict], 'readwrite', async (tx) => {
    if (!(await promisify(tx.objectStore(STORES.categories).get(id)))) throw new KeyedError('category.err.notCustom');
    tx.objectStore(STORES.categories).delete(id);
    const out = { packages: 0, entries: 0 };
    for (const [store, k] of [[STORES.packages, 'packages'], [STORES.userDict, 'entries']]) {
      const os = tx.objectStore(store);
      for (const r of await promisify(os.index('categories').getAll(id))) {
        os.put({ ...r, categories: r.categories.filter((c) => c !== id) });
        out[k]++;
      }
    }
    return out;
  });
}

/**
 * 카테고리 사용 수(패키지·사용자 사전 항목).
 * @returns {Promise<Map<string, { packages: number, entries: number }>>}
 */
export async function categoryUsage() {
  return transaction([STORES.packages, STORES.userDict], 'readonly', async (tx) => {
    const m = new Map();
    const bump = (id, k) => { if (!m.has(id)) m.set(id, { packages: 0, entries: 0 }); m.get(id)[k]++; };
    for (const p of await promisify(tx.objectStore(STORES.packages).getAll())) for (const c of p.categories || []) bump(c, 'packages');
    for (const e of await promisify(tx.objectStore(STORES.userDict).getAll())) for (const c of e.categories || []) bump(c, 'entries');
    return m;
  });
}

/**
 * 카테고리 정의(이름 포함) 목록을 이 기기 카테고리 ID로 맞춘다(패키지 가져오기). 트랜잭션 안에서 쓴다.
 * 기본 ID → 그대로, 같은 ID의 사용자 정의 → 그대로, 같은 이름 → 그 ID, 없으면 같은 ID로 새로 만든다.
 * @param {IDBTransaction} tx categories 저장소 쓰기 가능
 * @param {{ id: string, name: string }[]} defs
 * @returns {Promise<string[]>}
 */
export async function resolveCategoriesInTx(tx, defs) {
  const os = tx.objectStore(STORES.categories);
  const custom = await promisify(os.getAll());
  const out = [];
  for (const d of defs || []) {
    if (!d || typeof d.id !== 'string') continue;
    if (PRESET_CATEGORIES.some((p) => p.id === d.id)) { out.push(d.id); continue; }
    if (custom.some((c) => c.id === d.id)) { out.push(d.id); continue; }
    const key = categoryNameKey(d.name);
    const same = [...PRESET_CATEGORIES, ...custom].find((c) => categoryNameKey(c.name) === key);
    if (same) { out.push(same.id); continue; }
    const name = String(d.name || '').trim().slice(0, CATEGORY_LIMITS.name);
    if (!name) continue;
    const rec = { id: d.id, name, group: 'custom', created_at: now() };
    os.put(rec);
    custom.push(rec);
    out.push(rec.id);
  }
  return [...new Set(out)];
}
