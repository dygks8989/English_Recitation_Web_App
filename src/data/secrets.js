/**
 * 지원을 끝낸 API 키 정리(DEC-002 v1.32: 사용자 키가 필요한 Azure 발음 평가·번역 제거).
 * 예전 버전이 settings 저장소에 둔 암호화 키('api.<이름>')와 암호화용 CryptoKey('secret.masterKey'),
 * 발음 평가 설정('pron.*', 'notice.pronConsent')을 앱 시작 때 지운다. 지울 것이 없으면 아무것도 쓰지 않는다.
 */
import { openDb, promisify, STORES } from './db.js';

/** 지울 설정 이름인지. */
export const isRetiredSecret = (key) => /^(api|secret|pron)\./.test(key) || key === 'notice.pronConsent';

/**
 * 남아 있는 옛 키·발음 평가 설정을 지운다.
 * @returns {Promise<number>} 지운 건수
 */
export async function purgeRetiredSecrets() {
  const db = await openDb();
  const keys = await promisify(db.transaction(STORES.settings, 'readonly').objectStore(STORES.settings).getAllKeys());
  const gone = keys.map(String).filter(isRetiredSecret);
  if (!gone.length) return 0;
  const tx = db.transaction(STORES.settings, 'readwrite');
  for (const k of gone) tx.objectStore(STORES.settings).delete(k);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  return gone.length;
}
