/**
 * 파일 저장(SRS-DAT-009): OPFS 하위 디렉터리(audio/, recordings/, originals/, tmp/)에 UUID 파일명으로 저장하고
 * IndexedDB file_meta에 경로·크기·MIME·SHA-256·소유자를 기록한다.
 */
import { put, get, newId, now, STORES } from './repository.js';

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
