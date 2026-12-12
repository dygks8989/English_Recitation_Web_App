/**
 * 만든 파일의 저장 방법 대화상자(SRS-MP3-004, SRS-REL-004): 공유 시트(Web Share) / 다운로드(저장 폴더를 정했으면 그 폴더) / 저장 폴더 선택(File System Access).
 * 지원하지 않는 방법은 버튼을 보이지 않는다. 백업 파일·MP3가 함께 쓴다.
 */
import { h } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, log } from '../../data/index.js';
import { toast } from './feedback.js';

/** 브라우저가 내려받기로 저장한다(Android는 다운로드 폴더). */
export function download(file) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name, style: 'display: none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * 앱 파일(.rbak·.rpkg)을 고르는 파일 입력의 accept 값.
 * Android Chrome은 모르는 확장자(.rbak)만 적으면 파일을 흐리게 보여 고를 수 없으므로 거르지 않고, 고른 뒤 검증한다.
 * @param {string} ext 'rbak' | 'rpkg'
 */
export function appFileAccept(ext, ua = globalThis.navigator?.userAgent || '') {
  return /Android/i.test(ua) ? '' : `.${ext},.zip`;
}

/** 폴더에 쓸 때 한 번에 읽어 쓰는 크기. */
const WRITE_CHUNK = 4 * 1024 * 1024;

/** 저장 폴더 선택(File System Access)을 쓸 수 있는지. */
export const canPickFolder = () => typeof globalThis.showDirectoryPicker === 'function';

/** 설정에 남긴 저장 폴더 핸들(없거나 백업에서 복원된 빈 값이면 null). */
export function savedFolder() {
  const d = getSetting('backup.saveFolder');
  return d && typeof d.getFileHandle === 'function' ? d : null;
}

/** 폴더 쓰기 권한을 확인하고, 없으면 요청한다(버튼 누름 안에서 불러야 한다). */
async function ensureWritable(dir) {
  const mode = { mode: 'readwrite' };
  if (typeof dir.queryPermission !== 'function') return true; // 권한 API가 없는 브라우저는 써 보고 판단한다
  if ((await dir.queryPermission(mode)) === 'granted') return true;
  return (await dir.requestPermission?.(mode)) === 'granted';
}

/** 폴더 안에서 겹치지 않는 이름(같은 이름이 있으면 "이름 (n).확장자"). */
async function freeName(dir, name) {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 0; n < 1000; n++) {
    const cand = n ? `${base} (${n})${ext}` : name;
    try { await dir.getFileHandle(cand); } catch { return cand; }
  }
  return `${base}-${Date.now()}${ext}`;
}

/**
 * 파일을 폴더에 쓴다. 스트림 연결(pipeTo) 대신 조각을 읽어 직접 쓰고, 다 쓴 뒤 크기를 대조한다
 * (Android에서 pipeTo 저장이 0바이트 파일로 끝나던 문제). 크기가 다르면 지우고 오류.
 * @param {FileSystemDirectoryHandle} dir
 * @param {File} file
 * @returns {Promise<string>} 저장한 파일 이름
 */
export async function writeToFolder(dir, file) {
  const name = await freeName(dir, file.name);
  const fh = await dir.getFileHandle(name, { create: true });
  try { await writeHandle(fh, file); } catch (e) { await dir.removeEntry(name).catch(() => {}); throw e; }
  return name;
}

/**
 * 파일 핸들에 조각 단위로 쓰고 크기를 대조한다(크기가 다르면 'SizeMismatch' 오류).
 * @param {FileSystemFileHandle} fh
 * @param {File} file
 */
export async function writeHandle(fh, file) {
  const w = await fh.createWritable();
  try {
    for (let o = 0; o < file.size; o += WRITE_CHUNK) {
      await w.write(new Uint8Array(await file.slice(o, o + WRITE_CHUNK).arrayBuffer()));
    }
    await w.close();
  } catch (e) {
    await w.abort?.().catch(() => {});
    throw e;
  }
  const size = (await fh.getFile().catch(() => null))?.size;
  // 크기를 읽을 수 없는 저장소(일부 Android 위치)는 쓰기 성공으로 본다.
  if (size != null && size !== file.size) throw Object.assign(new Error(`size ${size}/${file.size}`), { name: 'SizeMismatch' });
}

/** 확장자 → 저장 위치 선택 대화상자의 형식 목록. */
const PICK_TYPES = {
  rbak: { 'application/octet-stream': ['.rbak'] },
  rpkg: { 'application/octet-stream': ['.rpkg'] },
  zip: { 'application/zip': ['.zip'] },
  mp3: { 'audio/mpeg': ['.mp3'] },
};

/** 폴더 선택은 없고 파일 저장 위치 선택만 있는 브라우저(Android Chrome 등). */
export const canPickFile = () => typeof globalThis.showSaveFilePicker === 'function';

/** 오류를 사용자 문구 꼬리로(원인 파악용 이름). */
const errTag = (e) => (e?.name && e.name !== 'Error' ? e.name : String(e?.message || 'error')).slice(0, 60);

/**
 * 저장 방법 대화상자. 하나라도 저장하면 true.
 * 다운로드는 저장 폴더를 정해 두었으면 그 폴더에, 아니면 브라우저 다운로드 폴더에 저장한다.
 * "저장 폴더 선택"은 폴더만 정한다(기기별 설정 backup.saveFolder, 백업에 넣지 않음).
 * @param {File} file
 * @param {{ title: string, body: (Node | string | null)[], typeLabel?: string, where?: string, onSaved?: () => Promise<void> | void }} opt
 * @returns {Promise<boolean>}
 */
export function saveFileDialog(file, opt) {
  return new Promise((resolve) => {
    let saved = false;
    let busy = false;
    const prevFocus = document.activeElement;
    const mark = async (text) => { saved = true; await opt.onSaved?.(); status.textContent = text; };
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); resolve(saved); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const canShare = !!navigator.canShare?.({ files: [file] });
    const canPick = canPickFolder();
    const canFile = !canPick && canPickFile();
    const ext = file.name.split('.').pop().toLowerCase();
    const status = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
    const folderLine = h('span', { class: 'small muted' });
    const clearBtn = h('button', { class: 'btn ghost', onClick: async () => { await setSetting('backup.saveFolder', null); showFolder(); } }, t('save.folderClear'));
    const showFolder = () => {
      const d = savedFolder();
      folderLine.textContent = d ? t('save.folder', { name: d.name }) : t('save.folderNone');
      clearBtn.hidden = !d;
    };
    if (canPick) showFolder();

    const onDownload = async () => {
      if (busy) return;
      const dir = canPick ? savedFolder() : null;
      if (!dir) { download(file); await mark(t('save.downloaded')); return; }
      busy = true;
      status.textContent = t('save.writing');
      try {
        if (!(await ensureWritable(dir))) throw new Error('permission');
        const name = await writeToFolder(dir, file);
        await mark(t('save.savedFolder', { folder: dir.name, name }));
      } catch (e) {
        console.error(e);
        log('WARN', 'op', 'save to folder failed', { error: errTag(e) });
        download(file);
        await mark(t('save.folderFail', { err: errTag(e) }));
      } finally { busy = false; }
    };
    /** 폴더 선택이 없는 브라우저: 저장 위치를 골라 바로 저장한다(id로 지난 위치에서 열린다). */
    const onPickFile = async () => {
      if (busy) return;
      let fh;
      try {
        fh = await globalThis.showSaveFilePicker({ id: 'recitation-save', suggestedName: file.name,
          ...(PICK_TYPES[ext] ? { types: [{ description: opt.typeLabel || file.name, accept: PICK_TYPES[ext] }] } : {}) });
      } catch (e) { if (e?.name !== 'AbortError') { console.error(e); status.textContent = t('save.pickFail', { err: errTag(e) }); } return; }
      busy = true;
      status.textContent = t('save.writing');
      try {
        await writeHandle(fh, file);
        await mark(t('save.savedAs', { name: fh.name }));
      } catch (e) {
        console.error(e);
        log('WARN', 'op', 'save picker write failed', { error: errTag(e) });
        status.textContent = t('save.pickFail', { err: errTag(e) });
      } finally { busy = false; }
    };
    const onPick = async () => {
      try {
        const cur = savedFolder();
        const dir = await globalThis.showDirectoryPicker({ id: 'recitation-save', mode: 'readwrite', ...(cur ? { startIn: cur } : {}) });
        await setSetting('backup.saveFolder', dir);
        showFolder();
        status.textContent = t('save.folderSet', { name: dir.name });
      } catch (e) { if (e?.name !== 'AbortError') { console.error(e); toast(t('save.folderPickFail')); } }
    };
    const actions = [
      canShare ? h('button', { class: 'btn primary', onClick: async () => {
        try { await navigator.share({ files: [file], title: file.name }); await mark(t('save.saved')); } catch (e) { if (e?.name !== 'AbortError') toast(t('save.fail')); }
      } }, t('save.share')) : null,
      h('button', { class: 'btn' + (canShare ? '' : ' primary'), onClick: onDownload }, t('save.download')),
      canPick ? h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' }, h('button', { class: 'btn', onClick: onPick }, t('save.pick')), clearBtn) : null,
      canPick ? folderLine : null,
      canFile ? h('button', { class: 'btn', onClick: onPickFile }, t('save.pickFile')) : null,
      canFile ? h('span', { class: 'small muted' }, t('save.pickFileHint')) : null,
    ];
    const scrim = h('div', { class: 'sheet-scrim center' },
      h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sv-t' },
        h('h2', { id: 'sv-t' }, opt.title),
        h('div', { class: 'dialog-body stack', style: 'gap: 6px' }, opt.body, h('span', { class: 'small muted' }, opt.where || t('save.where'))),
        h('div', { class: 'stack', style: 'gap: 8px' }, actions, status),
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: close }, t('common.close')))));
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onKey);
    scrim.querySelector('.btn.primary')?.focus();
  });
}
