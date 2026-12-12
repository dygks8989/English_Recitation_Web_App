/**
 * 데이터 삭제(SRS-SEC-009): 설정 > 저장 · 백업 > 데이터 삭제.
 * ① 녹음 파일 개별·기간·전체 ② 학습 이력 콘텐츠별·기간·전체(숙련도·통계는 남은 기록으로 다시 계산)
 * ③ 음성 캐시(음성 파일 관리로 이동) ④ 전체 데이터 초기화(2단계 확인 → 다시 불러오기).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { renderTicket } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { log, resetAllData } from '../../data/index.js';
import { listRecordings, deleteRecordings, inPeriod, historyOverview, deleteHistory, REVIEW_KEY } from '../../learning/index.js';
import { audioUsage } from '../../audio/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog } from '../components/feedback.js';
import { sizeText } from './audioManager.js';

/** 전체 초기화 2단계 확인에서 입력할 문구. */
export const RESET_WORD = '초기화';

const fmtDay = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const sum = (list) => list.reduce((s, x) => s + x.size, 0);

/** 기간 입력 2개(시작~끝 날짜). */
function periodInputs(prefix) {
  const from = h('input', { id: `${prefix}-from`, class: 'input', type: 'date' });
  const to = h('input', { id: `${prefix}-to`, class: 'input', type: 'date' });
  const row = h('div', { class: 'erase-period' },
    h('div', { class: 'field' }, h('label', { for: `${prefix}-from` }, t('erase.from')), from),
    h('div', { class: 'field' }, h('label', { for: `${prefix}-to` }, t('erase.to')), to));
  return { row, from, to };
}

/** @param {HTMLElement} main */
export async function renderDataErase(main) {
  const current = renderTicket();
  const rerender = () => renderDataErase(main);
  const [recs, hist, au] = await Promise.all([listRecordings(), historyOverview(), audioUsage().catch(() => ({ count: 0, size: 0 }))]);

  /** 확인 후 실행하고 다시 그린다. */
  async function confirmRun(title, body, run) {
    if (!(await confirmDialog({ title, body, confirmLabel: t('erase.delete'), danger: true }))) return;
    await run();
    rerender();
  }

  // ---------- ① 녹음 파일 ----------
  const pickedRec = new Set();
  const recSel = h('span', { class: 'small', role: 'status', style: 'flex: 1' });
  const recSelBtn = h('button', { class: 'btn danger', style: 'min-height: 40px', disabled: true, onClick: () => {
    const ids = [...pickedRec];
    confirmRun(t('erase.recSelTitle', { n: ids.length }), t('erase.recBody', { n: ids.length, size: sizeText(sum(recs.filter((r) => pickedRec.has(r.id)))) }), async () => {
      await deleteRecordings(ids);
      log('INFO', 'op', 'recordings deleted', { count: ids.length, scope: 'select' });
      toast(t('erase.recDeleted', { n: ids.length }));
    });
  } }, t('erase.deleteSel'));
  const paintRecSel = () => {
    recSel.textContent = pickedRec.size ? t('erase.selected', { n: pickedRec.size, size: sizeText(sum(recs.filter((r) => pickedRec.has(r.id)))) }) : '';
    recSelBtn.disabled = !pickedRec.size;
  };
  const recPeriod = periodInputs('rec');
  const recSection = h('section', { class: 'card stack erase-card', 'aria-labelledby': 'er-rec' },
    h('h2', { id: 'er-rec' }, t('erase.recordings')),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { style: 'flex: 1', id: 'rec-total' }, t('erase.recTotal', { n: recs.length, size: sizeText(sum(recs)) })),
      h('button', { class: 'btn danger', style: 'min-height: 40px', disabled: !recs.length, onClick: () => confirmRun(t('erase.recAllTitle'), t('erase.recBody', { n: recs.length, size: sizeText(sum(recs)) }), async () => {
        await deleteRecordings(recs.map((r) => r.id));
        log('INFO', 'op', 'recordings deleted', { count: recs.length, scope: 'all' });
        toast(t('erase.recDeleted', { n: recs.length }));
      }) }, t('erase.deleteAll'))),
    recs.length ? h('details', null, h('summary', { class: 'small' }, t('erase.recShow', { n: recs.length })),
      h('ul', { class: 'audio-items' }, recs.map((r) => h('li', null, h('label', { class: 'audio-item' },
        h('input', { type: 'checkbox', value: r.id, onChange: (e) => { if (e.currentTarget.checked) pickedRec.add(r.id); else pickedRec.delete(r.id); paintRecSel(); } }),
        h('span', { style: 'flex: 1; min-width: 0' },
          h('span', { class: 'small', style: 'display: block' }, fmtDay(r.created_at)),
          h('span', { class: 'small muted audio-text' }, r.review ? t('erase.fromReview') : r.content ?? t('erase.noContent'))),
        h('span', { class: 'small muted' }, sizeText(r.size)))))),
      h('div', { class: 'row', style: 'gap: 8px; padding-top: 8px' }, recSel, recSelBtn)) : null,
    h('p', { class: 'small muted', style: 'margin: 0' }, t('erase.periodRec')),
    recPeriod.row,
    h('button', { class: 'btn', style: 'align-self: flex-start', onClick: () => {
      if (!recPeriod.from.value && !recPeriod.to.value) { toast(t('erase.needPeriod')); return; }
      const list = inPeriod(recs, recPeriod.from.value, recPeriod.to.value);
      if (!list.length) { toast(t('erase.nothing')); return; }
      confirmRun(t('erase.recPeriodTitle', { n: list.length }), t('erase.recBody', { n: list.length, size: sizeText(sum(list)) }), async () => {
        await deleteRecordings(list.map((r) => r.id));
        log('INFO', 'op', 'recordings deleted', { count: list.length, scope: 'period' });
        toast(t('erase.recDeleted', { n: list.length }));
      });
    } }, t('erase.deletePeriod')));

  // ---------- ② 학습 이력 ----------
  const pickedC = new Set();
  const runHistory = (f, title, body) => confirmRun(title, body, async () => {
    const r = await deleteHistory(f);
    log('INFO', 'op', 'history deleted', { history: r.history, attempts: r.attempts, words: r.wordResults, files: r.files, scope: f.all ? 'all' : f.contentIds ? 'content' : 'period' });
    toast(t('erase.histDeleted', { n: r.history + r.wordResults }));
  });
  const histSelBtn = h('button', { class: 'btn danger', style: 'min-height: 40px; align-self: flex-start', disabled: true, onClick: () => {
    const ids = [...pickedC];
    const n = hist.contents.filter((c) => pickedC.has(c.id)).reduce((s, c) => s + c.count, 0);
    runHistory({ contentIds: ids }, t('erase.histContentTitle', { n: ids.length }), t('erase.histBody', { n }));
  } }, t('erase.deleteSelContent'));
  const histPeriod = periodInputs('hist');
  const totalHist = hist.history + hist.wordResults;
  const histSection = h('section', { class: 'card stack erase-card', 'aria-labelledby': 'er-hist' },
    h('h2', { id: 'er-hist' }, t('erase.history')),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { style: 'flex: 1', id: 'hist-total' }, t('erase.histTotal', { n: hist.history, w: hist.wordResults })),
      h('button', { class: 'btn danger', style: 'min-height: 40px', disabled: !totalHist, onClick: () => runHistory({ all: true }, t('erase.histAllTitle'), t('erase.histBody', { n: totalHist })) }, t('erase.deleteAll'))),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('erase.histHint')),
    hist.contents.length ? h('fieldset', { class: 'erase-contents' }, h('legend', { class: 'small' }, t('erase.byContent')),
      hist.contents.map((c) => h('label', { class: 'audio-item' },
        h('input', { type: 'checkbox', value: c.id, onChange: (e) => { if (e.currentTarget.checked) pickedC.add(c.id); else pickedC.delete(c.id); histSelBtn.disabled = !pickedC.size; } }),
        h('span', { style: 'flex: 1; min-width: 0' }, c.id === REVIEW_KEY ? t('erase.reviewHistory') : c.name || t('erase.noContent')),
        h('span', { class: 'small muted' }, t('erase.count', { n: c.count })))),
      histSelBtn) : null,
    h('p', { class: 'small muted', style: 'margin: 0' }, t('erase.periodHist')),
    histPeriod.row,
    h('button', { class: 'btn', style: 'align-self: flex-start', onClick: () => {
      if (!histPeriod.from.value && !histPeriod.to.value) { toast(t('erase.needPeriod')); return; }
      runHistory({ from: histPeriod.from.value, to: histPeriod.to.value }, t('erase.histPeriodTitle'), t('erase.histPeriodBody'));
    } }, t('erase.deletePeriod')));

  // ---------- ③ 음성 캐시 ----------
  const audioSection = h('section', { class: 'card stack erase-card' },
    h('a', { class: 'row', href: '#/settings/audio', style: 'gap: 8px; min-height: 44px; color: inherit; text-decoration: none' },
      h('span', { style: 'flex: 1' }, h('span', { style: 'display: block; font-weight: 700' }, t('settings.audioManage')),
        h('span', { class: 'small muted' }, t('settings.audioManageMeta', { n: au.count, size: sizeText(au.size) }))),
      icon('chevron', 20)));

  // ---------- ④ 전체 초기화 ----------
  async function reset() {
    if (!(await confirmDialog({ title: t('erase.resetTitle'), body: t('erase.resetBody'), confirmLabel: t('erase.resetNext'), danger: true }))) return;
    const input = h('input', { id: 'reset-word', class: 'input', autocomplete: 'off' });
    const err = h('span', { class: 'small', role: 'alert', style: 'color: var(--err-ink)' });
    const ok = await confirmDialog({
      title: t('erase.resetConfirmTitle'), danger: true, confirmLabel: t('erase.resetDo'),
      content: h('div', { class: 'field' }, h('label', { for: 'reset-word' }, t('erase.resetType', { word: RESET_WORD })), input, err),
      onConfirm: () => { if (input.value.trim() === RESET_WORD) return true; err.textContent = t('erase.resetMismatch', { word: RESET_WORD }); input.focus(); return false; },
    });
    if (!ok) return;
    try {
      await resetAllData();
    } catch (e) {
      toast(e.key ? t(e.key) : t('erase.resetFailed'));
      return;
    }
    location.replace(location.pathname + '#/');
    location.reload();
  }
  const resetSection = h('section', { class: 'card stack erase-card', 'aria-labelledby': 'er-reset' },
    h('h2', { id: 'er-reset' }, t('erase.reset')),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('erase.resetHint')),
    h('button', { class: 'btn danger', style: 'align-self: flex-start', onClick: reset }, t('erase.resetBtn')));

  if (!current()) return; // 그리는 동안 다른 화면으로 이동함
  replaceChildren(main, appBar({ title: t('erase.title'), back: '#/settings' }),
    h('div', { class: 'page' }, h('p', { class: 'small muted', style: 'margin: 0' }, t('erase.intro')), recSection, histSection, audioSection, resetSection),
  );
}
