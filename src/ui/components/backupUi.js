/**
 * 백업·복원 화면 흐름(SRS-REL-004/005, SRS-SEC-002 ②).
 * 백업: 진행 대화상자 → 저장 방법 선택(공유 시트 / 다운로드 / 저장 위치 선택). 저장을 고르면 마지막 백업 시각을 남긴다.
 * 복원: 파일 선택 → 검증·요약 → 확인 → 진행 → 앱 다시 불러오기.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import {
  createBackup, inspectBackup, restoreBackup, getSetting, setSetting, now, backupOverdueDays,
} from '../../data/index.js';
import { confirmDialog, toast } from './feedback.js';

/** 바이트 → MB 문자열. */
const mb = (n) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0);
const fmtTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 닫을 수 없는 진행 대화상자. */
function progressDialog(title) {
  const bar = h('div', { style: 'width: 0%' });
  const track = h('div', { class: 'track', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 }, bar);
  const txt = h('span', { class: 'small muted', role: 'status' }, '0%');
  const scrim = h('div', { class: 'sheet-scrim center' },
    h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bk-p', 'aria-busy': 'true' },
      h('h2', { id: 'bk-p' }, title),
      h('div', { class: 'stack', style: 'gap: 8px' }, h('div', { class: 'row' }, track), txt)));
  document.body.append(scrim);
  return {
    /** @param {{ done: number, total: number }} p */
    update(p) {
      const pct = Math.round((p.done / Math.max(1, p.total)) * 100);
      bar.style.width = `${pct}%`;
      track.setAttribute('aria-valuenow', String(pct));
      txt.textContent = t('backup.progress', { pct, done: p.done, total: p.total });
    },
    close: () => scrim.remove(),
  };
}

/** 브라우저가 내려받기로 저장한다. */
export function download(file) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name, style: 'display: none' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** 백업 후 저장 방법 대화상자. 하나라도 저장하면 true. */
function saveChoices(file, manifest) {
  return new Promise((resolve) => {
    let saved = false;
    const mark = async () => { saved = true; await setSetting('notice.lastBackupAt', now()); };
    const close = () => { scrim.remove(); resolve(saved); };
    const canShare = !!navigator.canShare?.({ files: [file] });
    const canPick = typeof window.showSaveFilePicker === 'function';
    const status = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
    const done = (key) => { status.textContent = t(key); };
    const actions = [
      canShare ? h('button', { class: 'btn primary', onClick: async () => {
        try { await navigator.share({ files: [file], title: file.name }); await mark(); done('backup.saved'); } catch (e) { if (e?.name !== 'AbortError') toast(t('backup.shareFail')); }
      } }, t('backup.share')) : null,
      h('button', { class: 'btn' + (canShare ? '' : ' primary'), onClick: async () => { download(file); await mark(); done('backup.downloaded'); } }, t('backup.download')),
      canPick ? h('button', { class: 'btn', onClick: async () => {
        try {
          const handle = await window.showSaveFilePicker({ suggestedName: file.name, types: [{ description: t('backup.fileType'), accept: { 'application/zip': ['.rbak'] } }] });
          const w = await handle.createWritable();
          await file.stream().pipeTo(w);
          await mark();
          done('backup.saved');
        } catch (e) { if (e?.name !== 'AbortError') toast(t('backup.shareFail')); }
      } }, t('backup.pick')) : null,
    ];
    const media = manifest.files.filter((f) => f.path.startsWith('files/')).length;
    const scrim = h('div', { class: 'sheet-scrim center' },
      h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'bk-s' },
        h('h2', { id: 'bk-s' }, t('backup.readyTitle')),
        h('div', { class: 'dialog-body stack', style: 'gap: 6px' },
          h('span', null, t('backup.readyBody', { name: file.name, mb: mb(file.size), files: media })),
          manifest.missing_files?.length ? h('span', { class: 'small', style: 'color: var(--danger, #b3261e)' }, t('backup.missing', { n: manifest.missing_files.length })) : null,
          h('span', { class: 'small muted' }, t('backup.where'))),
        h('div', { class: 'stack', style: 'gap: 8px' }, actions, status),
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: close }, t('common.close')))));
    document.body.append(scrim);
    scrim.querySelector('.btn.primary')?.focus();
  });
}

/**
 * 백업 실행(1탭 백업). 설정의 음성 캐시 포함 여부를 따른다.
 * @returns {Promise<boolean>} 저장까지 했는지
 */
export async function runBackup() {
  const p = progressDialog(t('backup.running'));
  let result;
  try {
    result = await createBackup({ includeAudioCache: !!getSetting('backup.includeAudioCache'), onProgress: p.update });
  } catch (err) {
    console.error(err);
    toast(err?.name === 'QuotaExceededError' ? t('backup.err.quota') : t('backup.err.create'));
    return false;
  } finally {
    p.close();
  }
  return saveChoices(result.file, result.manifest);
}

/** 백업 파일을 골라 복원한다. 성공하면 앱을 다시 불러온다. */
export function pickAndRestore() {
  const input = h('input', { type: 'file', accept: '.rbak', style: 'display: none', onChange: () => {
    const f = input.files?.[0];
    input.remove();
    if (f) runRestore(f);
  } });
  document.body.append(input);
  input.click();
}

/**
 * 복원 실행: 검증 → 요약 확인 → 복원.
 * @param {File} file
 */
export async function runRestore(file) {
  let inspected;
  try {
    inspected = await inspectBackup(file);
  } catch (err) {
    await confirmDialog({ title: t('backup.restoreFail'), body: err.key ? t(err.key, err.params) : t('backup.err.corrupt'), confirmLabel: t('common.ok') });
    return;
  }
  const m = inspected.manifest;
  const s = m.stores;
  const ok = await confirmDialog({
    title: t('backup.restoreTitle'), danger: true, confirmLabel: t('backup.restoreGo'),
    content: h('div', { class: 'dialog-body stack', style: 'gap: 6px' },
      h('span', null, t('backup.restoreInfo', { date: fmtTime(m.created_at), version: m.app_version })),
      h('span', { class: 'small' }, t('backup.restoreCounts', { docs: s.documents || 0, sentences: s.sentences || 0, history: s.learning_history || 0, words: s.vocabulary || 0,
        files: m.files.filter((f) => f.path.startsWith('files/')).length })),
      h('strong', { class: 'small' }, t('backup.restoreWarn'))),
  });
  if (!ok) return;
  const p = progressDialog(t('backup.restoring'));
  try {
    await restoreBackup(file, { inspected, onProgress: p.update });
  } catch (err) {
    p.close();
    if (!err.key || err.key === 'backup.err.failed') console.error(err.cause || err); // 검증 거부(예상된 오류)는 기록하지 않는다.
    await confirmDialog({ title: t('backup.restoreFail'), body: (err.key ? t(err.key, err.params) : t('backup.err.failed')) + ' ' + t('backup.unchanged'), confirmLabel: t('common.ok') });
    return;
  }
  p.close();
  sessionStorage.setItem('recitation.restored', '1');
  location.hash = '#/';
  location.reload();
}

/** 백업 알림이 필요하면 경과 일수(REL-004 ③), 아니면 0. */
export const backupReminderDays = () => backupOverdueDays(getSetting('notice.lastBackupAt'), getSetting('notice.installedAt'), getSetting('backup.remindDays'));

/** 마지막 백업 시각 문구. */
export const lastBackupText = () => {
  const at = getSetting('notice.lastBackupAt');
  return at ? t('backup.last', { date: fmtTime(at) }) : t('backup.never');
};
