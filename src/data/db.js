/**
 * IndexedDB 연결과 스키마(SRS-DAT-001, SRS-REL-001).
 * 스키마를 바꿀 때는 DB_VERSION을 올리고 upgrade()에 해당 버전 분기를 추가한다(기존 분기 수정 금지).
 */

export const DB_NAME = 'recitation';
export const DB_VERSION = 4;

/** 저장소 이름 상수. 데이터 사전(SRS 5장) 엔터티와 1:1. */
export const STORES = Object.freeze({
  documents: 'documents',
  paragraphs: 'paragraphs',
  sentences: 'sentences',
  packages: 'packages',
  settings: 'settings',
  contents: 'contents',
  contentSentences: 'content_sentences',
  contentSteps: 'content_steps',
  stepSentences: 'step_sentences',
  learningHistory: 'learning_history',
  fileMeta: 'file_meta',
  writingAttempts: 'writing_attempts',
  speechAttempts: 'speech_attempts',
  quizzes: 'quizzes',
  quizResults: 'quiz_results',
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
  if (oldVersion < 2) {
    // 학습 콘텐츠(SRS-CNT). 연결 테이블은 [부모 ID, 순번] 복합키라 부모 단위 범위 삭제가 쉽다.
    const c = db.createObjectStore(STORES.contents, { keyPath: 'id' });
    c.createIndex('package_id', 'package_id');
    c.createIndex('draft_of', 'draft_of');
    const cs = db.createObjectStore(STORES.contentSentences, { keyPath: ['content_id', 'order_no'] });
    cs.createIndex('content_id', 'content_id');
    cs.createIndex('sentence_id', 'sentence_id');
    db.createObjectStore(STORES.contentSteps, { keyPath: 'id' }).createIndex('content_id', 'content_id');
    const ss = db.createObjectStore(STORES.stepSentences, { keyPath: ['step_id', 'order_no'] });
    ss.createIndex('step_id', 'step_id');
    ss.createIndex('sentence_id', 'sentence_id');
    const lh = db.createObjectStore(STORES.learningHistory, { keyPath: 'id' });
    lh.createIndex('content_id', 'content_id');
    lh.createIndex('target_id', 'target_id');
    lh.createIndex('started_at', 'started_at');
    db.createObjectStore(STORES.fileMeta, { keyPath: 'id' }).createIndex('owner_id', 'owner_id');
  }
  if (oldVersion < 3) {
    // 쓰기·말하기 시도(SRS-WRT, SRS-SPK). sentence_ids는 묶음 시도를 문장별로 찾도록 multiEntry 인덱스.
    for (const name of [STORES.writingAttempts, STORES.speechAttempts]) {
      const a = db.createObjectStore(name, { keyPath: 'id' });
      a.createIndex('history_id', 'history_id');
      a.createIndex('sentence_ids', 'sentence_ids', { multiEntry: true });
      a.createIndex('created_at', 'created_at');
    }
  }
  if (oldVersion < 4) {
    // 퀴즈 문항(SRS-CNT-016~018)과 ⑨ 단계의 빈칸 문제(SRS-BLK-009), 문항 결과(SRS-CNT-019).
    const q = db.createObjectStore(STORES.quizzes, { keyPath: 'id' });
    q.createIndex('content_id', 'content_id');
    q.createIndex('step_id', 'step_id');
    const r = db.createObjectStore(STORES.quizResults, { keyPath: 'id' });
    r.createIndex('quiz_id', 'quiz_id');
    r.createIndex('history_id', 'history_id');
    r.createIndex('created_at', 'created_at');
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
