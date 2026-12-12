/**
 * 만든 파일의 저장 방법 대화상자(SRS-MP3-004, SRS-REL-004): 공유 시트(Web Share) / 다운로드 / 저장 위치 선택(File System Access).
 * 지원하지 않는 방법은 버튼을 보이지 않는다. 백업 파일·MP3가 함께 쓴다.
 */
import { h } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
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

/** 확장자 → 저장 위치 선택 대화상자의 형식 목록. */
const PICK_TYPES = {
  rbak: { 'application/zip': ['.rbak'] },
  zip: { 'application/zip': ['.zip'] },
  mp3: { 'audio/mpeg': ['.mp3'] },
  rpkg: { 'application/zip': ['.rpkg'] },
};

/**
 * 저장 방법 대화상자. 하나라도 저장하면 true.
 * @param {File} file
 * @param {{ title: string, body: (Node | string | null)[], typeLabel: string, where?: string, onSaved?: () => Promise<void> | void }} opt
 * @returns {Promise<boolean>}
 */
export function saveFileDialog(file, opt) {
  return new Promise((resolve) => {
    let saved = false;
    const prevFocus = document.activeElement;
    const mark = async (key) => { saved = true; await opt.onSaved?.(); status.textContent = t(key); };
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.(); resolve(saved); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const canShare = !!navigator.canShare?.({ files: [file] });
    const canPick = typeof window.showSaveFilePicker === 'function';
    const ext = file.name.split('.').pop().toLowerCase();
    const status = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
    const actions = [
      canShare ? h('button', { class: 'btn primary', onClick: async () => {
        try { await navigator.share({ files: [file], title: file.name }); await mark('save.saved'); } catch (e) { if (e?.name !== 'AbortError') toast(t('save.fail')); }
      } }, t('save.share')) : null,
      h('button', { class: 'btn' + (canShare ? '' : ' primary'), onClick: async () => { download(file); await mark('save.downloaded'); } }, t('save.download')),
      canPick ? h('button', { class: 'btn', onClick: async () => {
        try {
          const handle = await window.showSaveFilePicker({ suggestedName: file.name, types: PICK_TYPES[ext] ? [{ description: opt.typeLabel, accept: PICK_TYPES[ext] }] : undefined });
          const w = await handle.createWritable();
          await file.stream().pipeTo(w);
          await mark('save.saved');
        } catch (e) { if (e?.name !== 'AbortError') toast(t('save.fail')); }
      } }, t('save.pick')) : null,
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
