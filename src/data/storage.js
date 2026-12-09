/**
 * 브라우저 저장소 보호(SRS-REL-007): 영구 저장 요청·상태, 사용량·할당량, 80% 경고.
 * 영구 저장이 거부되면(일반) 브라우저가 공간이 부족할 때 사이트 데이터를 지울 수 있어 화면이 홈 화면 설치·정기 백업을 안내한다.
 */

/** 사용량 경고 비율(할당량의 80%). */
export const STORAGE_WARN = 0.8;

/**
 * 사용량 수준(순수 함수).
 * @param {number | undefined} usage
 * @param {number | undefined} quota
 * @returns {{ ratio: number | null, warn: boolean }}
 */
export function storageLevel(usage, quota) {
  if (!Number.isFinite(usage) || !Number.isFinite(quota) || !quota) return { ratio: null, warn: false };
  const ratio = usage / quota;
  return { ratio, warn: ratio >= STORAGE_WARN };
}

/**
 * 현재 상태. 지원하지 않는 브라우저면 persisted·usage·quota가 null.
 * @param {any} [nav] 시험용 주입
 * @returns {Promise<{ persisted: boolean | null, usage: number | null, quota: number | null, ratio: number | null, warn: boolean }>}
 */
export async function storageStatus(nav = globalThis.navigator) {
  const st = nav?.storage;
  let persisted = null, usage = null, quota = null;
  try { if (st?.persisted) persisted = await st.persisted(); } catch { persisted = null; }
  try {
    if (st?.estimate) {
      const e = await st.estimate();
      usage = Number.isFinite(e.usage) ? e.usage : null;
      quota = Number.isFinite(e.quota) ? e.quota : null;
    }
  } catch { /* 미지원 */ }
  return { persisted, usage, quota, ...storageLevel(usage ?? undefined, quota ?? undefined) };
}

/**
 * 영구 저장을 요청한다(최초 실행·설정의 다시 요청). 이미 영구면 다시 묻지 않는다.
 * @param {any} [nav]
 * @returns {Promise<boolean | null>} 결과(미지원이면 null)
 */
export async function requestPersist(nav = globalThis.navigator) {
  const st = nav?.storage;
  if (!st?.persist) return null;
  try {
    if (st.persisted && await st.persisted()) return true;
    return await st.persist();
  } catch { return false; }
}
