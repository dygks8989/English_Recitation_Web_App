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
import { saveFileDialog, appFileAccept } from './saveFile.js';

/** 바이트 → MB 문자열. */
const mb = (n) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0);
const fmtTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * 진행 대화상자. onCancel을 주면 취소 버튼을 둔다(없으면 닫을 수 없다).
 * @param {string} title
 * @param {{ onCancel?: () => void, format?: (p: { done: number, total: number, pct: number }) => string }} [opt]
 */
export function progressDialog(title, opt = {}) {
  const bar = h('div', { style: 'width: 0%' });
  const track = h('div', { class: 'track', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0 }, bar);
  const txt = h('span', { class: 'small muted', role: 'status' }, '0%');
  const scrim = h('div', { class: 'sheet-scrim center' },
    h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bk-p', 'aria-busy': 'true' },
      h('h2', { id: 'bk-p' }, title),
      h('div', { class: 'stack', style: 'gap: 8px' }, h('div', { class: 'row' }, track), txt),
      opt.onCancel ? h('div', { class: 'dialog-actions' }, h('button', { class: 'btn', onClick: () => opt.onCancel() }, t('common.cancel'))) : null));
  document.body.append(scrim);
  return {
    /** @param {{ done: number, total: number, pct?: number }} p pct를 주면 그 값(여러 단계의 전체 진행률)을 쓴다 */
    update(p) {
      const pct = p.pct ?? Math.round((p.done / Math.max(1, p.total)) * 100);
      bar.style.width = `${pct}%`;
      track.setAttribute('aria-valuenow', String(pct));
      txt.textContent = opt.format ? opt.format({ ...p, pct }) : t('backup.progress', { pct, done: p.done, total: p.total });
    },
    close: () => scrim.remove(),
  };
}

/** 백업 후 저장 방법 대화상자. 하나라도 저장하면 true. 저장하면 마지막 백업 시각을 남긴다. */
function saveChoices(file, manifest) {
  const media = manifest.files.filter((f) => f.path.startsWith('files/')).length;
  return saveFileDialog(file, {
    title: t('backup.readyTitle'), typeLabel: t('backup.fileType'), where: t('backup.where'),
    body: [
      h('span', null, t('backup.readyBody', { name: file.name, mb: mb(file.size), files: media })),
      manifest.missing_files?.length ? h('span', { class: 'small', style: 'color: var(--danger, #b3261e)' }, t('backup.missing', { n: manifest.missing_files.length })) : null,
    ],
    onSaved: () => setSetting('notice.lastBackupAt', now()),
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
  const input = h('input', { type: 'file', accept: appFileAccept('rbak') || null, style: 'display: none', onChange: () => {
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
