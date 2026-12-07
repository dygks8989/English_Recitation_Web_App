/**
 * IndexedDB 연결과 스키마(SRS-DAT-001, SRS-REL-001).
 * 스키마를 바꿀 때는 DB_VERSION을 올리고 upgrade()에 해당 버전 분기를 추가한다(기존 분기 수정 금지).
 */

export const DB_NAME = 'recitation';
export const DB_VERSION = 1;

/** 저장소 이름 상수. 데이터 사전(SRS 5장) 엔터티와 1:1. */
export const STORES = Object.freeze({
  documents: 'documents',
  paragraphs: 'paragraphs',
  sentences: 'sentences',
  packages: 'packages',
  settings: 'settings',
});

/**
 * 버전별 스키마 마이그레이션.
 * @param {IDBDatabase} db
 * @param {number} oldVersion
 */
function upgrade(db, oldVersion) {
  if (oldVersion < 1) {
    db.createObjectStore(STORES.documents, { keyPath: 'id' }).createIndex('created_at', 'created_at');
    const p = db.createObjectStore(STORES.paragraphs, { keyPath: 'id' });
    p.createIndex('document_id', 'document_id');
    const s = db.createObjectStore(STORES.sentences, { keyPath: 'id' });
    s.createIndex('document_id', 'document_id');
    s.createIndex('paragraph_id', 'paragraph_id');
    const k = db.createObjectStore(STORES.packages, { keyPath: 'id' });
    k.createIndex('document_id', 'document_id', { unique: true });
    k.createIndex('updated_at', 'updated_at');
    db.createObjectStore(STORES.settings, { keyPath: 'key' });
  }
}

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/**
 * DB 연결을 연다(앱 수명 동안 1회).
 * @param {IDBFactory} [factory] 시험용 주입(기본: 전역 indexedDB)
 * @returns {Promise<IDBDatabase>}
 */
export function openDb(factory = globalThis.indexedDB) {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Object.assign(new Error('IndexedDB blocked'), { key: 'error.db' }));
  });
  return dbPromise;
}

/** IDBRequest를 Promise로 감싼다. */
export const promisify = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
