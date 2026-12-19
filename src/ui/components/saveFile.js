/**
 * 만든 파일의 저장 대화상자(SRS-MP3-004, SRS-REL-004): 브라우저 다운로드 한 가지로 저장한다(Android는 다운로드 폴더).
 * 공유 시트·저장 위치 선택은 쓰지 않는다(사용자 결정: Android Chrome 공유는 백업 형식을 받지 않고, 위치 선택은 0B 저장 등으로 불안정).
 * 백업 파일·패키지·MP3가 함께 쓴다.
 */
import { h } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';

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
 * - Android Chrome은 모르는 확장자(.rbak)만 적으면 파일을 흐리게 보여 고를 수 없고, accept를 비우면 사진·카메라 선택 창
 *   (사진 접근 권한 요청)이 먼저 뜬다. 그래서 앱이 내려받을 때 쓰는 형식(octet-stream, `APP_FILE_TYPE`)과 ZIP 형식을
 *   MIME으로 적어 문서 선택 창이 바로 열리게 한다. 고른 뒤 내용으로 검증한다.
 * @param {string | string[]} ext 'rbak' | 'rpkg' (여럿 가능)
 */
export function appFileAccept(ext, ua = globalThis.navigator?.userAgent || '') {
  const exts = [].concat(ext).map((e) => `.${e}`);
  if (/Android/i.test(ua)) return ['application/octet-stream', 'application/zip', 'application/x-zip-compressed', ...exts, '.zip'].join(',');
  return [...exts, '.zip'].join(',');
}

/**
 * 저장 대화상자(파일 정보 + 다운로드). 다운로드를 눌렀으면 true.
 * @param {File} file
 * @param {{ title: string, body: (Node | string | null)[], typeLabel?: string, where?: string, onSaved?: () => Promise<void> | void }} opt
 * @returns {Promise<boolean>}
 */
export function saveFileDialog(file, opt) {
  return new Promise((resolve) => {
    let saved = false;
    const prevFocus = document.activeElement;
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); prevFocus?.focus?.({ preventScroll: true }); resolve(saved); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const status = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
    const dl = h('button', { class: 'btn primary', onClick: async () => {
      download(file);
      saved = true;
      await opt.onSaved?.();
      status.textContent = t('save.downloaded');
    } }, t('save.download'));
    const scrim = h('div', { class: 'sheet-scrim center' },
      h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'sv-t' },
        h('h2', { id: 'sv-t' }, opt.title),
        h('div', { class: 'dialog-body stack', style: 'gap: 6px' }, opt.body, h('span', { class: 'small muted' }, opt.where || t('save.where'))),
        h('div', { class: 'stack', style: 'gap: 8px' }, dl, status),
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: close }, t('common.close')))));
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onKey);
    dl.focus();
  });
}
