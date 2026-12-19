/**
 * 패키지 내보내기·삭제·가져오기 화면 흐름(SRS-PKG-010~014, SRS-ERR-011).
 * 내보내기: 포함 옵션(음성·이력) → 파일 생성 → 저장 방법(공유 시트/다운로드/저장 위치).
 * 삭제: 콘텐츠·이력 수 확인, 이력 보존(기본)/함께 삭제, 삭제 전 내보내기.
 * 가져오기: 파일 선택 → 무결성 검사 보고서 → (충돌 시) 새 패키지/덮어쓰기/취소 → 반영.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { packageSummary, deletePackage, exportPackage, inspectPackage, importPackage, discardImport, PKG_CHECKS } from '../../learning/index.js';
import { confirmDialog, openSheet, toast } from './feedback.js';
import { saveFileDialog, appFileAccept } from './saveFile.js';
import { progressDialog, runRestore } from './backupUi.js';
import { inspectBackup } from '../../data/index.js';

const mb = (n) => (n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0);
const toggle = (label, checked) => {
  const input = h('input', { type: 'checkbox', checked });
  return { el: h('label', { class: 'toggle' }, label, input), get: () => input.checked };
};

/**
 * 내보내기 옵션 → 파일 생성 → 저장. 저장까지 했으면 true.
 * @param {{ id: string, name: string }} pkg
 */
export async function exportPackageFlow(pkg) {
  const audio = toggle(t('pkg.exportAudio'), false);
  const history = toggle(t('pkg.exportHistory'), false);
  const ok = await confirmDialog({
    title: t('pkg.exportTitle'), confirmLabel: t('pkg.exportGo'),
    content: h('div', { class: 'dialog-body stack', style: 'gap: 4px' }, h('span', { class: 'small muted' }, t('pkg.exportBody', { name: pkg.name })), audio.el, history.el),
  });
  if (!ok) return false;
  const p = progressDialog(t('pkg.exporting'), { format: () => t('pkg.exporting') });
  let result;
  try {
    result = await exportPackage(pkg.id, { audio: audio.get(), history: history.get() });
  } catch (err) {
    console.error(err);
    toast(err?.key ? t(err.key) : t('pkg.err.export'));
    return false;
  } finally { p.close(); }
  const audioN = result.manifest.files.filter((f) => f.path.startsWith('audio/')).length;
  return saveFileDialog(result.file, {
    title: t('pkg.exportReady'), typeLabel: t('pkg.fileType'),
    body: [h('span', null, t('pkg.exportReadyBody', { name: result.file.name, mb: mb(result.file.size), audio: audioN }))],
  });
}

/**
 * 패키지 삭제 확인 → 삭제. 지웠으면 true.
 * @param {{ id: string, name: string }} pkg
 */
export async function deletePackageFlow(pkg) {
  const sum = await packageSummary(pkg.id);
  if (!sum) { toast(t('pkg.err.notFound')); return false; }
  let keep = true;
  const radio = (value, label) => h('label', { class: 'toggle' }, label,
    h('input', { type: 'radio', name: 'pkg-hist', value, checked: value === 'keep', onChange: () => { keep = value === 'keep'; } }));
  const backup = toggle(t('pkg.deleteBackup'), false);
  const ok = await confirmDialog({
    title: t('pkg.deleteTitle', { name: pkg.name }), danger: true, confirmLabel: t('pkg.deleteGo'),
    content: h('div', { class: 'dialog-body stack', style: 'gap: 4px' },
      h('span', null, t('pkg.deleteCounts', { contents: sum.contents, history: sum.history, audio: sum.audio })),
      h('span', { class: 'small muted' }, t('pkg.deleteScope')),
      sum.history ? h('fieldset', { class: 'plain-fieldset' }, h('legend', { class: 'small' }, t('pkg.deleteHistoryQ')),
        radio('keep', t('pkg.deleteKeep')), radio('drop', t('pkg.deleteDrop'))) : null,
      backup.el),
  });
  if (!ok) return false;
  if (backup.get() && !(await exportPackageFlow(pkg))) {
    toast(t('pkg.deleteNoBackup'));
    return false;
  }
  try {
    const r = await deletePackage(pkg.id, { keepHistory: keep });
    toast(t(keep ? 'pkg.deleted' : 'pkg.deletedWithHistory', { history: r.history }));
    return true;
  } catch (err) {
    console.error(err);
    toast(err?.key ? t(err.key) : t('pkg.err.delete'));
    return false;
  }
}

/** 무결성 검사 보고서(PKG-013 ②). */
function reportView(report) {
  return h('ul', { class: 'pkg-report' }, PKG_CHECKS.map((id) => {
    const c = report.checks.find((x) => x.id === id);
    const status = c?.status || 'skip';
    return h('li', { class: `pkg-check ${status}` },
      h('span', { class: 'chip ' + (status === 'pass' ? 'ok' : status === 'fail' ? 'warn' : 'plain') }, t(`pkg.status.${status}`)),
      h('span', null, t(`pkg.check.${id}`)),
      c?.errors.length ? h('ul', { class: 'small pkg-errors' }, c.errors.map((e) => h('li', null, t(e.key, e.params)))) : null);
  }));
}

/**
 * 파일을 골라 가져온다. 가져왔으면 onDone(결과)을 부른다.
 * 홈의 "가져오기"는 패키지와 백업 파일을 함께 받는다: 백업 파일(.rbak, 매니페스트가 백업 형식)이면 복원으로 넘긴다.
 * @param {(r: { packageId: string, documentId: string }) => void} onDone
 */
export function pickAndImport(onDone) {
  const input = h('input', { type: 'file', accept: appFileAccept(['rpkg', 'rbak']), style: 'display: none', onChange: async () => {
    const f = input.files?.[0];
    input.remove();
    if (!f) return;
    if (await isBackupFile(f)) { runRestore(f); return; }
    const r = await runImport(f);
    if (r) onDone(r);
  } });
  document.body.append(input);
  input.click();
}

/** 백업 파일인지(매니페스트만 읽어 본다). @param {File} f */
async function isBackupFile(f) {
  if (/\.rbak$/i.test(f.name)) return true;
  try { await inspectBackup(f); return true; } catch { return false; }
}

/**
 * 가져오기 실행: 검사 → 보고서·확인 → (충돌 시 선택) → 반영.
 * @param {File} file
 */
export async function runImport(file) {
  const p = progressDialog(t('pkg.inspecting'), { format: () => t('pkg.inspecting') });
  let x;
  try {
    x = await inspectPackage(file);
  } catch (err) {
    p.close();
    await confirmDialog({ title: t('pkg.importFail'), body: (err?.key ? t(err.key, err.params) : t('pkg.err.zip')) + ' ' + t('pkg.unchanged'), confirmLabel: t('common.ok') });
    return null;
  }
  p.close();
  if (!x.report.ok) {
    await confirmDialog({
      title: t('pkg.importFail'), confirmLabel: t('common.ok'),
      content: h('div', { class: 'dialog-body stack', style: 'gap: 6px' }, h('span', null, t('pkg.corrupt')), reportView(x.report), h('span', { class: 'small muted' }, t('pkg.unchanged'))),
    });
    return null;
  }
  const s = x.summary;
  const info = h('div', { class: 'dialog-body stack', style: 'gap: 6px' },
    h('span', null, t('pkg.importInfo', { name: s.name, sentences: s.sentences, contents: s.contents, audio: s.audio, history: s.history })),
    h('details', null, h('summary', { class: 'small' }, t('pkg.reportPass')), reportView(x.report)));
  /** @type {'new'|'overwrite'|null} */
  let mode = null;
  if (x.conflict) {
    mode = await new Promise((resolve) => openSheet({
      title: t('pkg.conflictTitle'), sub: t('pkg.conflictBody', { name: x.conflict.pkg?.name || s.name }), content: info,
      items: [
        { label: t('pkg.asNew'), desc: t('pkg.asNewDesc'), primary: true, onSelect: () => resolve('new') },
        { label: t('pkg.overwrite'), desc: t('pkg.overwriteDesc'), onSelect: () => resolve('overwrite') },
      ],
      onDismiss: () => resolve(null),
    }));
    if (mode === 'overwrite' && !(await confirmDialog({ title: t('pkg.overwrite'), body: t('pkg.overwriteWarn'), danger: true, confirmLabel: t('pkg.overwrite') }))) mode = null;
    if (!mode) { await discardImport(); return null; }
  } else if (!(await confirmDialog({ title: t('pkg.importTitle'), content: info, confirmLabel: t('pkg.importGo') }))) {
    await discardImport();
    return null;
  }
  const q = progressDialog(t('pkg.importing'), { format: () => t('pkg.importing') });
  try {
    const r = await importPackage(x, { mode: mode || undefined });
    toast(t('pkg.imported', { name: s.name }));
    return r;
  } catch (err) {
    console.error(err.cause || err);
    await confirmDialog({ title: t('pkg.importFail'), body: t(err?.key || 'pkg.err.importFailed') + ' ' + t('pkg.unchanged'), confirmLabel: t('common.ok') });
    return null;
  } finally { q.close(); }
}
