/**
 * 기기 내 음성 모델 내려받기·검증·삭제(SRS-ITF-016).
 *
 * 처리 순서: 파일마다 fetch 스트림을 OPFS models/<모델ID>/<파일명>에 그대로 쓰며 진행률을 알린다 →
 * 다 쓴 뒤 파일을 다시 읽어 SHA-256을 목록 값과 대조한다 → 하나라도 다르거나 취소·오류가 나면
 * 모델 디렉터리를 통째로 지운다(부분 파일을 남기지 않음). 모두 맞으면 voice_models 레코드를 저장한다.
 * 이후 합성은 OPFS 파일만 읽으므로 네트워크가 필요 없다.
 */
import { put, get, getAll, transaction, STORES, KeyedError, now } from '../../data/index.js';
import { findModel, modelSize } from './catalog.js';

const MODELS_DIR = 'models';

/** 파일명: URL 마지막 경로 조각. @param {string} url */
export const fileNameOf = (url) => decodeURIComponent(new URL(url).pathname.split('/').pop());

/** SHA-256 16진 문자열. @param {ArrayBuffer} buf */
async function sha256Hex(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const opfsRoot = () => navigator.storage.getDirectory();

/** 모델 디렉터리 삭제(없으면 무시). */
async function removeModelDir(root, id) {
  try {
    const models = await root.getDirectoryHandle(MODELS_DIR);
    await models.removeEntry(id, { recursive: true });
  } catch { /* 없음 */ }
}

/**
 * 모델 파일을 내려받아 OPFS에 저장하고 해시를 검증한다(DB 기록 없음).
 * @param {import('./catalog.js').ModelEntry} entry
 * @param {{ fetchFn?: typeof fetch, root?: FileSystemDirectoryHandle,
 *           onProgress?: (p: { loaded: number, total: number }) => void, signal?: AbortSignal }} [opt]
 * @returns {Promise<void>} 취소 시 KeyedError('voiceModel.err.canceled'), 해시 불일치 시 'voiceModel.err.hash', 네트워크 오류 시 'voiceModel.err.network'
 */
export async function downloadModelFiles(entry, opt = {}) {
  const fetchFn = opt.fetchFn || globalThis.fetch.bind(globalThis);
  const root = opt.root || (await opfsRoot());
  const total = modelSize(entry);
  let loaded = 0;
  await removeModelDir(root, entry.id);
  const dir = await (await root.getDirectoryHandle(MODELS_DIR, { create: true })).getDirectoryHandle(entry.id, { create: true });
  try {
    for (const f of entry.files) {
      let res;
      try {
        res = await fetchFn(f.url, { signal: opt.signal });
      } catch (err) {
        if (opt.signal?.aborted) throw new KeyedError('voiceModel.err.canceled');
        throw new KeyedError('voiceModel.err.network', { cause: String(err?.message || err) });
      }
      if (!res.ok || !res.body) throw new KeyedError('voiceModel.err.network', { cause: `HTTP ${res.status}` });
      const handle = await dir.getFileHandle(fileNameOf(f.url), { create: true });
      const w = await handle.createWritable();
      const reader = res.body.getReader();
      try {
        for (;;) {
          if (opt.signal?.aborted) throw new KeyedError('voiceModel.err.canceled');
          let chunk;
          try {
            chunk = await reader.read();
          } catch (err) {
            if (opt.signal?.aborted) throw new KeyedError('voiceModel.err.canceled');
            throw new KeyedError('voiceModel.err.network', { cause: String(err?.message || err) });
          }
          if (chunk.done) break;
          await w.write(chunk.value);
          loaded += chunk.value.byteLength;
          opt.onProgress?.({ loaded: Math.min(loaded, total), total });
        }
      } finally {
        await w.close();
      }
      const got = await sha256Hex(await (await handle.getFile()).arrayBuffer());
      if (got !== f.sha256) throw new KeyedError('voiceModel.err.hash', { file: fileNameOf(f.url) });
    }
  } catch (err) {
    await removeModelDir(root, entry.id);
    throw err;
  }
}

/**
 * 내려받기 + voice_models 레코드 저장(데이터 사전 VoiceModel).
 * @param {string} id 목록의 모델 ID
 * @param {Parameters<typeof downloadModelFiles>[1]} [opt]
 */
export async function installModel(id, opt) {
  const entry = findModel(id);
  if (!entry) throw new KeyedError('voiceModel.err.unknown');
  await downloadModelFiles(entry, opt);
  const rec = {
    id: entry.id, kind: entry.kind, name: entry.name, locale: entry.locale, version: entry.version,
    size: modelSize(entry), sha256: entry.files[0].sha256, license: entry.license, source_url: entry.sourceUrl,
    opfs_path: `${MODELS_DIR}/${entry.id}`, downloaded_at: now(),
  };
  await put(STORES.voiceModels, rec);
  return rec;
}

/**
 * 모델 삭제: OPFS 디렉터리와 레코드를 지운다.
 * @param {string} id
 * @param {{ root?: FileSystemDirectoryHandle }} [opt]
 */
export async function deleteModel(id, opt = {}) {
  await removeModelDir(opt.root || (await opfsRoot()), id);
  await transaction([STORES.voiceModels], 'readwrite', (tx) => { tx.objectStore(STORES.voiceModels).delete(id); });
}

/** 설치된 모델 레코드 목록. @param {'tts'|'stt'} [kind] */
export async function listInstalledModels(kind) {
  const all = await getAll(STORES.voiceModels);
  return kind ? all.filter((m) => m.kind === kind) : all;
}

/**
 * 목록에서 빠진(지원을 끝낸) 모델을 지운다: 레코드와 OPFS 파일. 앱 시작 때 부른다.
 * @param {{ root?: FileSystemDirectoryHandle }} [opt]
 * @returns {Promise<string[]>} 지운 모델 ID
 */
export async function pruneRetiredModels(opt = {}) {
  const gone = (await getAll(STORES.voiceModels)).filter((m) => !findModel(m.id)).map((m) => m.id);
  for (const id of gone) await deleteModel(id, opt).catch(() => {});
  return gone;
}

/** 설치된 모델 1건. @param {string} id */
export const getInstalledModel = (id) => get(STORES.voiceModels, id);

/**
 * 설치된 모델의 파일을 읽는다(합성 엔진 적재용). 없으면 null.
 * @param {string} id
 * @param {string} name 파일명
 * @param {{ root?: FileSystemDirectoryHandle }} [opt]
 * @returns {Promise<File | null>}
 */
export async function readModelFile(id, name, opt = {}) {
  try {
    const root = opt.root || (await opfsRoot());
    const dir = await (await root.getDirectoryHandle(MODELS_DIR)).getDirectoryHandle(id);
    return await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}
