/**
 * 외부 API 월간 사용량(SRS-ITF-015, DEC-012, 데이터 사전 ApiUsage).
 * 레코드: { provider, kind, year_month('YYYY-MM', 기기 시간대), amount, unit } — [provider, kind, year_month] 복합키.
 * 발음 평가는 음성 초(unit 'sec'), 사전은 호출 수(unit 'call')를 센다.
 * 한도 판정(80% 경고·100% 차단, P-24)은 순수 함수 usageLevel/checkQuota로 한다.
 */
import { openDb, promisify, STORES } from './db.js';

/** 경고·차단 비율(P-24). */
export const USAGE_WARN = 0.8;
export const USAGE_BLOCK = 1;

/**
 * 기기 시간대 기준 연월 키.
 * @param {Date} [d]
 */
export const yearMonth = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/**
 * 다음 달 1일 0시(사용량이 다시 시작되는 시점, E-API-009 표시).
 * @param {Date} [d]
 */
export const nextMonthStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth() + 1, 1);

/**
 * 사용 수준(순수 함수).
 * @param {number} used
 * @param {number} limit
 * @returns {'ok'|'warn'|'blocked'}
 */
export function usageLevel(used, limit) {
  if (!(limit > 0)) return 'blocked';
  const r = used / limit;
  return r >= USAGE_BLOCK ? 'blocked' : r >= USAGE_WARN ? 'warn' : 'ok';
}

/**
 * 이번 요청을 보내도 되는지(순수 함수). 요청 후 사용량이 한도를 넘으면 막는다.
 * @param {number} used 이번 달 사용량
 * @param {number} add 이번 요청량
 * @param {number} limit 월 한도
 */
export const checkQuota = (used, add, limit) => used < limit && used + add <= limit;

/**
 * 사용량 더하기(읽고-쓰기를 한 트랜잭션으로).
 * @param {string} provider
 * @param {string} kind
 * @param {number} amount
 * @param {string} unit
 * @param {Date} [at]
 */
export async function addApiUsage(provider, kind, amount, unit, at = new Date()) {
  const db = await openDb();
  const tx = db.transaction([STORES.apiUsage], 'readwrite', { durability: 'strict' });
  const os = tx.objectStore(STORES.apiUsage);
  const ym = yearMonth(at);
  const cur = await promisify(os.get([provider, kind, ym]));
  const row = { provider, kind, year_month: ym, unit, amount: Math.round(((cur?.amount || 0) + amount) * 1000) / 1000 };
  os.put(row);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  return row.amount;
}

/**
 * 한 달 사용량(없으면 0).
 * @param {string} provider
 * @param {string} kind
 * @param {Date} [at]
 */
export async function getApiUsage(provider, kind, at = new Date()) {
  const db = await openDb();
  const row = await promisify(db.transaction([STORES.apiUsage], 'readonly').objectStore(STORES.apiUsage).get([provider, kind, yearMonth(at)]));
  return row?.amount || 0;
}

/**
 * 한 달의 모든 사용량 레코드.
 * @param {Date} [at]
 */
export async function listApiUsage(at = new Date()) {
  const db = await openDb();
  const rows = await promisify(db.transaction([STORES.apiUsage], 'readonly').objectStore(STORES.apiUsage).getAll());
  const ym = yearMonth(at);
  return rows.filter((r) => r.year_month === ym);
}
