/**
 * 전체 데이터 초기화(SRS-SEC-009 ②): IndexedDB(앱 DB·복원 임시 DB) 삭제 + OPFS 루트의 모든 항목 삭제 +
 * localStorage·sessionStorage의 앱 키 삭제. 서비스 워커 캐시(앱 파일)는 사용자 데이터가 아니라 그대로 둔다.
 * 끝나면 화면이 앱을 다시 불러와 첫 실행 상태가 된다.
 */
import { DB_NAME, closeDb } from './db.js';
import { KeyedError } from './repository.js';

/** 다른 탭이 연결을 닫지 않아 삭제가 막힐 때 기다리는 최대 시간(ms). */
export const RESET_BLOCK_MS = 5000;

/** 앱이 쓰는 웹 저장소 키 접두사. */
const STORAGE_PREFIX = 'recitation.';

function deleteDb(name) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    const timer = setTimeout(() => reject(new KeyedError('reset.err.blocked')), RESET_BLOCK_MS);
    req.onsuccess = () => { clearTimeout(timer); resolve(); };
    req.onerror = () => { clearTimeout(timer); reject(req.error); };
    req.onblocked = () => { /* 다른 탭이 onversionchange로 닫을 때까지 기다린다(시간 초과 시 거부) */ };
  });
}

/**
 * 모든 사용자 데이터를 지운다.
 * @returns {Promise<void>}
 */
export async function resetAllData() {
  await closeDb();
  await deleteDb(DB_NAME);
  await deleteDb('recitation-restore-tmp').catch(() => {});
  if (navigator.storage?.getDirectory) {
    const root = await navigator.storage.getDirectory();
    const names = [];
    for await (const name of root.keys()) names.push(name);
    for (const name of names) await root.removeEntry(name, { recursive: true });
  }
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    if (!store) continue;
    for (const k of Object.keys(store)) if (k.startsWith(STORAGE_PREFIX)) store.removeItem(k);
  }
}
