/**
 * IndexedDB 연결과 스키마(SRS-DAT-001, SRS-REL-001).
 * 스키마를 바꿀 때는 DB_VERSION을 올리고 upgrade()에 `if (to(N))` 분기를 추가한다(기존 분기 수정 금지).
 */

import { PRESET_CATEGORIES, categoryNameKey } from './categoryPresets.js';

export const DB_NAME = 'recitation';
export const DB_VERSION = 14;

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
  chapters: 'chapters',
  sentenceRevisions: 'sentence_revisions',
  vocabulary: 'vocabulary',
  vocabularyContexts: 'vocabulary_contexts',
  vocabularyLabels: 'vocabulary_labels',
  vocabularyLabelMap: 'vocabulary_label_map',
  wordQuizResults: 'word_quiz_results',
  dictCache: 'dict_cache',
  voiceModels: 'voice_models',
  audio: 'audio',
  sentenceMastery: 'sentence_mastery',
  statDaily: 'stat_daily',
  apiUsage: 'api_usage',
  logs: 'logs',
  categories: 'categories',
  userDict: 'user_dict',
  sentenceNotes: 'sentence_notes',
  translations: 'translations',
  reading: 'reading',
  summaries: 'summaries',
});

/**
 * 버전별 스키마 마이그레이션.
 * @param {IDBDatabase} db
 * @param {number} oldVersion
 * @param {IDBTransaction} [tx] 버전 변경 트랜잭션(데이터 이전용)
 */
function upgrade(db, oldVersion, tx) {
  // 목표 버전까지만 올린다(복원 때 이전 버전 백업을 그 버전 임시 DB에 넣은 뒤 마이그레이션하기 위함, SRS-REL-005).
  const target = db.version;
  const to = (v) => oldVersion < v && v <= target;
  if (to(1)) {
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
  if (to(2)) {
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
  if (to(3)) {
    // 쓰기·말하기 시도(SRS-WRT, SRS-SPK). sentence_ids는 묶음 시도를 문장별로 찾도록 multiEntry 인덱스.
    for (const name of [STORES.writingAttempts, STORES.speechAttempts]) {
      const a = db.createObjectStore(name, { keyPath: 'id' });
      a.createIndex('history_id', 'history_id');
      a.createIndex('sentence_ids', 'sentence_ids', { multiEntry: true });
      a.createIndex('created_at', 'created_at');
    }
  }
  if (to(4)) {
    // 퀴즈 문항(SRS-CNT-016~018)과 ⑨ 단계의 빈칸 문제(SRS-BLK-009), 문항 결과(SRS-CNT-019).
    const q = db.createObjectStore(STORES.quizzes, { keyPath: 'id' });
    q.createIndex('content_id', 'content_id');
    q.createIndex('step_id', 'step_id');
    const r = db.createObjectStore(STORES.quizResults, { keyPath: 'id' });
    r.createIndex('quiz_id', 'quiz_id');
    r.createIndex('history_id', 'history_id');
    r.createIndex('created_at', 'created_at');
  }
  if (to(5)) {
    // 장·절(SRS-TXT-008/009)과 문장 개정 이력(SRS-TXT-011, SRS-DAT-007).
    db.createObjectStore(STORES.chapters, { keyPath: 'id' }).createIndex('document_id', 'document_id');
    db.createObjectStore(STORES.sentenceRevisions, { keyPath: 'id' }).createIndex('sentence_id', 'sentence_id');
    if (oldVersion >= 1 && tx) migrateHeadingParagraphs(tx);
  }
  if (to(6)) {
    // 단어장(SRS-WBK)·단어 문제 결과(SRS-WQZ-011)·사전 캐시(SRS-PRF-005).
    const v = db.createObjectStore(STORES.vocabulary, { keyPath: 'id' });
    v.createIndex('lemma', 'lemma', { unique: true });
    v.createIndex('created_at', 'created_at');
    const vc = db.createObjectStore(STORES.vocabularyContexts, { keyPath: 'id' });
    vc.createIndex('vocabulary_id', 'vocabulary_id');
    vc.createIndex('sentence_id', 'sentence_id');
    db.createObjectStore(STORES.vocabularyLabels, { keyPath: 'id' }).createIndex('name', 'name', { unique: true });
    const lm = db.createObjectStore(STORES.vocabularyLabelMap, { keyPath: ['vocabulary_id', 'label_id'] });
    lm.createIndex('vocabulary_id', 'vocabulary_id');
    lm.createIndex('label_id', 'label_id');
    const wr = db.createObjectStore(STORES.wordQuizResults, { keyPath: 'id' });
    wr.createIndex('vocabulary_id', 'vocabulary_id');
    wr.createIndex('created_at', 'created_at');
    db.createObjectStore(STORES.dictCache, { keyPath: 'key' });
  }
  if (to(7)) {
    // 기기 내 음성 모델(SRS-ITF-016, 데이터 사전 VoiceModel).
    db.createObjectStore(STORES.voiceModels, { keyPath: 'id' }).createIndex('kind', 'kind');
  }
  if (to(8)) {
    // 음성 캐시(SRS-MP3-005/006, 데이터 사전 Audio). cache_key 유일 → 같은 음성 중복 저장 방지(SRS-REL-006).
    const a = db.createObjectStore(STORES.audio, { keyPath: 'id' });
    a.createIndex('cache_key', 'cache_key', { unique: true });
    a.createIndex('sentence_id', 'sentence_id');
    a.createIndex('document_id', 'document_id');
  }
  if (to(9)) {
    // S7 통계·복습: 문장 숙련도·복습일·취약 여부(SRS-STA-003/005/006). is_weak는 0/1(색인 가능 값).
    const m = db.createObjectStore(STORES.sentenceMastery, { keyPath: 'sentence_id' });
    m.createIndex('next_review_at', 'next_review_at');
    m.createIndex('is_weak', 'is_weak');
    // 일별 학습 요약(SRS-STA-007 ②): 날짜·콘텐츠·학습 방식별 합계. '_built' 행이 없으면 첫 통계 조회 때 원자료로 다시 만든다.
    const sd = db.createObjectStore(STORES.statDaily, { keyPath: 'key' });
    sd.createIndex('day', 'day');
    if (oldVersion < 1) sd.put({ key: '_built', day: '', built_at: new Date().toISOString() });
    const v = tx.objectStore(STORES.vocabulary);
    v.createIndex('next_review_at', 'next_review_at');
    // 기존 단어(복습일 없음)는 등록일을 복습일로 둔다(숙련도 0 = 당일 복습).
    v.openCursor().onsuccess = (e) => {
      const cur = e.target.result;
      if (!cur) return;
      if (!cur.value.next_review_at) cur.update({ ...cur.value, mastery: cur.value.mastery ?? 0, next_review_at: cur.value.created_at });
      cur.continue();
    };
  }
  if (to(10)) {
    // 외부 API 월간 사용량(SRS-ITF-015): [공급자, 종류, 연월] 복합키.
    db.createObjectStore(STORES.apiUsage, { keyPath: ['provider', 'kind', 'year_month'] });
    // 로그(SRS-MNT-004): 자동 증가 seq로 순서를 두어 오래된 순 삭제(최대 10,000건)를 범위 삭제로 한다.
    db.createObjectStore(STORES.logs, { keyPath: 'seq', autoIncrement: true }).createIndex('created_at', 'created_at');
  }
  if (to(11)) {
    // 카테고리(SRS-PKG-015)와 사용자 사전(SRS-DIC-009). 기본 카테고리는 코드(categoryPresets.js), 저장소엔 사용자 정의만.
    db.createObjectStore(STORES.categories, { keyPath: 'id' }).createIndex('name', 'name');
    const u = db.createObjectStore(STORES.userDict, { keyPath: 'id' });
    u.createIndex('term_key', 'term_key');
    u.createIndex('categories', 'categories', { multiEntry: true });
    tx.objectStore(STORES.packages).createIndex('categories', 'categories', { multiEntry: true });
    if (oldVersion >= 1) migratePackageCategories(tx);
  }
  if (to(12)) {
    // 문장 하이라이트·메모(SRS-VWR-012): 문장당 1건(문장 ID 키), 문서 단위 조회·삭제용 색인.
    db.createObjectStore(STORES.sentenceNotes, { keyPath: 'sentence_id' }).createIndex('document_id', 'document_id');
  }
  if (to(13)) {
    // 패키지 평가·패키지 복습 이력(콘텐츠 없음, package_id): 패키지 삭제·내보내기·요약에서 찾는다.
    tx.objectStore(STORES.learningHistory).createIndex('package_id', 'package_id');
  }
  if (to(14)) {
    // 문장 번역(내 번역·저장한 기계 번역, SRS-VWR-011), 읽기 상태(책갈피·완독 횟수, SRS-VWR-013), 요약 정리(SRS-PKG-016).
    db.createObjectStore(STORES.translations, { keyPath: 'sentence_id' }).createIndex('document_id', 'document_id');
    db.createObjectStore(STORES.reading, { keyPath: 'document_id' });
    db.createObjectStore(STORES.summaries, { keyPath: 'package_id' });
  }
}

/**
 * v10 이하 패키지의 분류 문자열(패키지 → 문서 분류)을 카테고리 ID 배열로 옮긴다.
 * 기본 카테고리와 이름이 같으면 그 ID, 아니면 같은 이름의 사용자 정의 카테고리를 만든다.
 * @param {IDBTransaction} tx
 */
function migratePackageCategories(tx) {
  const cats = tx.objectStore(STORES.categories);
  const byName = new Map(PRESET_CATEGORIES.map((c) => [categoryNameKey(c.name), c.id]));
  tx.objectStore(STORES.documents).getAll().onsuccess = (e) => {
    const docCat = new Map(/** @type {any[]} */ (e.target.result).map((d) => [d.id, d.category || '']));
    tx.objectStore(STORES.packages).openCursor().onsuccess = (ev) => {
      const cur = ev.target.result;
      if (!cur) return;
      const p = cur.value;
      const name = String(p.category || docCat.get(p.document_id) || '').trim().slice(0, 30);
      let ids = [];
      if (name) {
        const key = categoryNameKey(name);
        if (!byName.has(key)) {
          const id = `c:${byName.size}:${Date.now().toString(36)}`;
          cats.put({ id, name, group: 'custom', created_at: new Date().toISOString() });
          byName.set(key, id);
        }
        ids = [byName.get(key)];
      }
      if (!Array.isArray(p.categories)) cur.update({ ...p, categories: ids });
      cur.continue();
    };
  };
}

/**
 * v4 이하에서 제목 문단(block_type 'heading')으로 저장한 제목을 장·절 레코드로 옮긴다.
 * 문단 순서를 따라가며 제목은 장·절(레벨 1~3, 앞 장·절 + 1 이하)로, 나머지 문단은 가장 가까운 장·절에 소속시킨다.
 * @param {IDBTransaction} tx
 */
function migrateHeadingParagraphs(tx) {
  const paras = tx.objectStore(STORES.paragraphs);
  const chapters = tx.objectStore(STORES.chapters);
  paras.getAll().onsuccess = (e) => {
    const byDoc = new Map();
    for (const p of /** @type {any[]} */ (e.target.result)) {
      if (!byDoc.has(p.document_id)) byDoc.set(p.document_id, []);
      byDoc.get(p.document_id).push(p);
    }
    for (const list of byDoc.values()) {
      if (!list.some((p) => p.block_type === 'heading')) continue;
      list.sort((a, b) => a.order_no - b.order_no);
      const stack = [];
      const sibling = new Map();
      let prev = 0;
      let order = 0;
      list.forEach((p, flow) => {
        if (p.block_type === 'heading') {
          const level = Math.min(Math.max(1, p.level || 1), prev + 1, 3);
          prev = level;
          while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
          const parent = stack[stack.length - 1]?.id ?? null;
          const no = sibling.get(parent) ?? 0;
          sibling.set(parent, no + 1);
          const c = { id: p.id, document_id: p.document_id, parent_chapter_id: parent, level, number: '', title: p.content, order_no: no, flow_no: flow };
          chapters.put(c);
          stack.push(c);
          paras.delete(p.id);
        } else {
          const parent = stack[stack.length - 1]?.id ?? null;
          paras.put({ ...p, parent_id: parent, parent_type: parent ? 'chapter' : null, order_no: order++, flow_no: flow });
        }
      });
    }
  };
}

/** @type {Promise<IDBDatabase> | null} */
let dbPromise = null;

/**
 * 이름·버전을 지정해 DB를 연다(캐시하지 않음). 복원 시 임시 DB 마이그레이션용.
 * @param {string} name
 * @param {number} version
 * @param {IDBFactory} [factory]
 * @returns {Promise<IDBDatabase>}
 */
export function openDbAt(name, version, factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, version);
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion, req.transaction);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Object.assign(new Error('IndexedDB blocked'), { key: 'error.db' }));
  });
}

/**
 * DB 연결을 연다(앱 수명 동안 1회).
 * @param {IDBFactory} [factory] 시험용 주입(기본: 전역 indexedDB)
 * @returns {Promise<IDBDatabase>}
 */
export function openDb(factory = globalThis.indexedDB) {
  if (dbPromise) return dbPromise;
  dbPromise = openDbAt(DB_NAME, DB_VERSION, factory).then((db) => {
    // 다른 탭의 초기화(삭제)·버전 변경을 막지 않도록 연결을 닫는다. 이후 요청은 새로 연다.
    db.onversionchange = () => { db.close(); dbPromise = null; };
    return db;
  });
  return dbPromise;
}

/** 앱의 DB 연결을 닫는다(전체 초기화 전). 다음 openDb()는 새로 연다. */
export async function closeDb() {
  if (!dbPromise) return;
  const p = dbPromise;
  dbPromise = null;
  (await p.catch(() => null))?.close();
}

/** IDBRequest를 Promise로 감싼다. */
export const promisify = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
