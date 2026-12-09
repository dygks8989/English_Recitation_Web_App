/**
 * 파일 저장(SRS-DAT-009): OPFS 하위 디렉터리(audio/, recordings/, originals/, tmp/)에 UUID 파일명으로 저장하고
 * IndexedDB file_meta에 경로·크기·MIME·SHA-256·소유자를 기록한다.
 */
import { put, get, newId, now, transaction, STORES } from './repository.js';
import { promisify } from './db.js';

/** 허용 디렉터리. */
export const FILE_DIRS = Object.freeze(['audio', 'recordings', 'originals', 'tmp']);

const EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' };

/** OPFS 지원 여부. */
export const opfsAvailable = () => typeof navigator !== 'undefined' && !!navigator.storage?.getDirectory;

/** SHA-256 16진 문자열. */
async function sha256(blob) {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Blob을 OPFS에 저장하고 메타데이터를 남긴다.
 * @param {'audio'|'recordings'|'originals'|'tmp'} dir
 * @param {Blob} blob
 * @param {{ ownerType: string, ownerId: string }} owner
 * @returns {Promise<{ id: string, opfs_path: string, size: number, mime: string, sha256: string, owner_type: string, owner_id: string, created_at: string }>}
 */
export async function saveFile(dir, blob, owner) {
  if (!FILE_DIRS.includes(dir)) throw new Error('unknown dir ' + dir);
  const id = newId();
  const mime = (blob.type || 'application/octet-stream').split(';')[0];
  const name = `${id}.${EXT[mime] || 'bin'}`;
  const root = await navigator.storage.getDirectory();
  const handle = await (await root.getDirectoryHandle(dir, { create: true })).getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(blob);
  await w.close();
  const meta = { id, opfs_path: `${dir}/${name}`, size: blob.size, mime, sha256: await sha256(blob), owner_type: owner.ownerType, owner_id: owner.ownerId, created_at: now() };
  await put(STORES.fileMeta, meta);
  return meta;
}

/**
 * 저장된 파일을 읽는다. 파일이 없으면 null.
 * @param {string} fileId
 * @returns {Promise<File | null>}
 */
export async function readFile(fileId) {
  const meta = await get(STORES.fileMeta, fileId);
  if (!meta) return null;
  const [dir, name] = meta.opfs_path.split('/');
  try {
    const root = await navigator.storage.getDirectory();
    return await (await (await root.getDirectoryHandle(dir)).getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

/** 녹음 보존 정책(SRS-STA-004, DEC-009): keep 원본 보존(기본) | result 평가 결과만 보존 | days n일 후 삭제. */
export const RECORDING_RETENTION = Object.freeze(['keep', 'result', 'days']);
/** n일 후 삭제의 범위(일). */
export const RECORDING_DAYS = Object.freeze({ min: 7, max: 365 });

/**
 * 저장된 파일을 지운다(OPFS 파일 + file_meta). 파일이 이미 없어도 메타는 지운다.
 * @param {string} fileId
 */
export async function deleteFile(fileId) {
  const meta = await get(STORES.fileMeta, fileId);
  if (!meta) return;
  const [dir, name] = meta.opfs_path.split('/');
  try {
    const root = await navigator.storage.getDirectory();
    await (await root.getDirectoryHandle(dir)).removeEntry(name);
  } catch { /* 이미 없음 */ }
  await transaction([STORES.fileMeta], 'readwrite', (tx) => promisify(tx.objectStore(STORES.fileMeta).delete(fileId)));
}

/**
 * 녹음 보존 정책 적용 대상 고르기(순수 함수). 평가 결과(이력·시도)는 지우지 않고 녹음 파일만 지운다.
 * @param {{ id: string, opfs_path: string, created_at: string }[]} metas file_meta
 * @param {'keep'|'result'|'days'} policy
 * @param {number} days
 * @param {Date} [nowDate]
 * @returns {string[]} 지울 파일 ID
 */
export function recordingsToDelete(metas, policy, days, nowDate = new Date()) {
  const recs = metas.filter((m) => m.opfs_path.startsWith('recordings/'));
  if (policy === 'result') return recs.map((m) => m.id);
  if (policy === 'days') {
    const n = Math.max(RECORDING_DAYS.min, Math.min(RECORDING_DAYS.max, Math.round(Number(days)) || 30));
    const cut = new Date(nowDate.getTime() - n * 86400000).toISOString();
    return recs.filter((m) => m.created_at < cut).map((m) => m.id);
  }
  return [];
}

/**
 * 녹음 보존 정책 적용(앱 시작, 학습 완료 후, 정책 변경 시).
 * "평가 결과만 보존"은 학습 중인 녹음(A/B 재생)을 지우지 않도록 화면이 학습을 마친 뒤 부른다.
 * @param {'keep'|'result'|'days'} policy
 * @param {number} days
 * @returns {Promise<number>} 지운 파일 수
 */
export async function applyRecordingRetention(policy, days) {
  if (policy === 'keep' || !opfsAvailable()) return 0;
  const metas = await transaction([STORES.fileMeta], 'readonly', (tx) => promisify(tx.objectStore(STORES.fileMeta).getAll()));
  const ids = recordingsToDelete(metas, policy, days);
  for (const id of ids) await deleteFile(id);
  return ids.length;
}

// ---------------------------------------------------------------------------
// 경로 단위 OPFS 도우미(패키지 가져오기처럼 file_meta를 트랜잭션 안에서 따로 쓰는 경우용).

/** 경로의 디렉터리 핸들과 파일 이름(create면 중간 디렉터리를 만든다). */
async function dirOf(path, create) {
  const parts = path.split('/');
  let dir = await navigator.storage.getDirectory();
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create });
  return { dir, name: parts[parts.length - 1] };
}

/**
 * OPFS 경로의 파일을 읽는다(없으면 null).
 * @param {string} path 예: audio/<id>.wav
 * @returns {Promise<File | null>}
 */
export async function opfsRead(path) {
  try {
    const { dir, name } = await dirOf(path, false);
    return await (await dir.getFileHandle(name)).getFile();
  } catch { return null; }
}

/**
 * OPFS 경로에 쓴다(중간 디렉터리 생성, 기존 내용 교체).
 * @param {string} path
 * @param {Blob | BufferSource} data
 */
export async function opfsWrite(path, data) {
  const { dir, name } = await dirOf(path, true);
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    await w.abort?.().catch(() => {});
    throw e;
  }
}

/**
 * OPFS 경로의 파일(recursive면 디렉터리)을 지운다. 없으면 무시한다.
 * @param {string} path
 * @param {boolean} [recursive]
 */
export async function opfsRemove(path, recursive = false) {
  try {
    const { dir, name } = await dirOf(path, false);
    await dir.removeEntry(name, { recursive });
  } catch { /* 없음 */ }
}
