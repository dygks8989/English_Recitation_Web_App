/**
 * API 키 보호(SRS-SEC-001). 키는 Web Crypto의 추출 불가(non-extractable) AES-GCM 256 키로 암호화해
 * settings 저장소의 'api.<이름>'에 { iv, ct, last4, ...meta }로 둔다. 암호화 키(CryptoKey)는 'secret.masterKey'에 둔다
 * (CryptoKey는 IndexedDB에 구조화 복제로 저장되며 내보낼 수 없다). 두 이름 모두 isSecretSetting에 걸려 백업에서 빠진다.
 * 평문은 요청 직전에만 복호화하고, 로그 가림 목록(registerRedaction)에 올린다.
 */
import { openDb, promisify, STORES } from './db.js';
import { registerRedaction } from './log.js';

const MASTER = 'secret.masterKey';
const enc = new TextEncoder();
const dec = new TextDecoder();

/** 마지막 4자(UI 마스킹용). */
export const last4 = (s) => String(s).slice(-4);

/**
 * 추출 불가 AES-GCM 키 생성.
 * @param {SubtleCrypto} [subtle]
 */
export const generateMasterKey = (subtle = crypto.subtle) => subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/**
 * 평문 암호화(순수 함수에 가깝게: 키 주입).
 * @param {CryptoKey} key
 * @param {string} plaintext
 * @returns {Promise<{ iv: Uint8Array, ct: ArrayBuffer, last4: string }>}
 */
export async function encryptWith(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));
  return { iv, ct, last4: last4(plaintext) };
}

/**
 * 복호화.
 * @param {CryptoKey} key
 * @param {{ iv: Uint8Array, ct: ArrayBuffer }} rec
 */
export async function decryptWith(key, rec) {
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct));
}

async function store(mode) {
  const db = await openDb();
  return db.transaction([STORES.settings], mode, { durability: 'strict' }).objectStore(STORES.settings);
}

async function masterKey() {
  const row = await promisify((await store('readonly')).get(MASTER));
  if (row?.value) return /** @type {CryptoKey} */ (row.value);
  const key = await generateMasterKey();
  await promisify((await store('readwrite')).put({ key: MASTER, value: key, updated_at: new Date().toISOString() }));
  return key;
}

/**
 * 비밀 값을 암호화해 저장한다.
 * @param {string} name 예: 'azureSpeech'
 * @param {string} plaintext
 * @param {Record<string, any>} [meta] 비밀 아닌 부가 정보(지역 등)
 */
export async function saveSecret(name, plaintext, meta = {}) {
  const key = await masterKey();
  const { iv, ct, last4: l4 } = await encryptWith(key, plaintext);
  await promisify((await store('readwrite')).put({ key: `api.${name}`, value: { iv, ct, last4: l4, ...meta }, updated_at: new Date().toISOString() }));
}

/**
 * 저장된 비밀의 공개 정보(마지막 4자·메타). 없으면 null.
 * @param {string} name
 * @returns {Promise<Record<string, any> | null>}
 */
export async function secretInfo(name) {
  const row = await promisify((await store('readonly')).get(`api.${name}`));
  if (!row?.value) return null;
  const { iv, ct, ...rest } = row.value;
  return rest;
}

/**
 * 비밀 값 복호화(요청 직전에만). 없으면 null.
 * @param {string} name
 */
export async function readSecret(name) {
  const row = await promisify((await store('readonly')).get(`api.${name}`));
  if (!row?.value) return null;
  const mk = await promisify((await store('readonly')).get(MASTER));
  if (!mk?.value) return null;
  const plain = await decryptWith(mk.value, row.value);
  registerRedaction(plain);
  return plain;
}

/**
 * 비밀 삭제(SEC-001 ⑤).
 * @param {string} name
 */
export async function deleteSecret(name) {
  await promisify((await store('readwrite')).delete(`api.${name}`));
}
