/**
 * 데이터 관리 계층(Repository). 모든 쓰기는 이 모듈을 거친다(SRS-REL-002).
 * 트랜잭션은 durability "strict"로 커밋한다(SRS-REL-001).
 */
import { openDb, promisify, STORES } from './db.js';

/** UUID v4 기본키(SRS-DAT-002). */
export const newId = () => crypto.randomUUID();

/**
 * 도메인 오류. 화면은 key·params로 ko.json 메시지를 찾는다(SRS-SYS-007).
 */
export class KeyedError extends Error {
  /** @param {string} key @param {Record<string, any>} [params] */
  constructor(key, params) { super(key); this.key = key; this.params = params; }
}

/** ISO 시각 문자열. */
export const now = () => new Date().toISOString();

/**
 * 여러 저장소에 걸친 트랜잭션을 실행한다. fn이 던지면 전체가 롤백된다(SRS-REL-003).
 * @template T
 * @param {string[]} stores 사용할 저장소
 * @param {'readonly'|'readwrite'} mode
 * @param {(tx: IDBTransaction) => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function transaction(stores, mode, fn) {
  const db = await openDb();
  const tx = db.transaction(stores, mode, { durability: 'strict' });
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 취소되었습니다.'));
  });
  let result;
  try {
    result = await fn(tx);
  } catch (err) {
    done.catch(() => {}); // 취소로 생기는 done 거부는 원래 오류(err)로 대신 알린다(처리되지 않은 거부 방지).
    try { tx.abort(); } catch { /* 이미 끝난 트랜잭션 */ }
    throw err;
  }
  await done;
  return result;
}

/**
 * 키로 1건 조회.
 * @param {string} store
 * @param {IDBValidKey} key
 */
export async function get(store, key) {
  return transaction([store], 'readonly', (tx) => promisify(tx.objectStore(store).get(key)));
}

/**
 * 전체 또는 인덱스 조건으로 조회.
 * @param {string} store
 * @param {{ index?: string, query?: IDBValidKey | IDBKeyRange }} [opt]
 * @returns {Promise<any[]>}
 */
export async function getAll(store, opt = {}) {
  return transaction([store], 'readonly', (tx) => {
    const os = tx.objectStore(store);
    const src = opt.index ? os.index(opt.index) : os;
    return promisify(src.getAll(opt.query));
  });
}

/**
 * 1건 저장(삽입 또는 갱신).
 * @param {string} store
 * @param {object} value
 */
export async function put(store, value) {
  return transaction([store], 'readwrite', (tx) => promisify(tx.objectStore(store).put(value)));
}

export { STORES };
