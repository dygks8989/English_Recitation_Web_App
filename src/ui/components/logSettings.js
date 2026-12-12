/**
 * 설정 > 로그(SRS-MNT-004)와 온라인 사용량 요약.
 * - 로그: 건수, JSON Lines 내보내기.
 * - 사용량: 이번 달 온라인 사전 호출 수·온라인 번역 글자 수(무료·키 없음 공급자, 기기별 기록).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { logCount, exportLogs, listApiUsage } from '../../data/index.js';
import { download } from './saveFile.js';

/** 이번 달 온라인 사전·번역 사용량 줄(설정 > 사전). */
export async function onlineUsageLines() {
  const usage = await listApiUsage().catch(() => []);
  const dictCalls = usage.filter((r) => r.kind === 'dict').reduce((n, r) => n + r.amount, 0);
  const trChars = usage.filter((r) => r.kind === 'translate' && r.provider === 'mymemory').reduce((n, r) => n + r.amount, 0);
  return [
    h('span', { class: 'small muted', id: 'usage-dict' }, t('usage.dictCalls', { n: dictCalls })),
    h('span', { class: 'small muted', id: 'usage-tr' }, t('usage.translateChars', { n: trChars.toLocaleString('ko-KR') })),
  ];
}

/** 로그 영역(MNT-004). */
export async function logSection() {
  const n = await logCount().catch(() => 0);
  return h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 12px', 'aria-labelledby': 'g-log' },
    h('h2', { id: 'g-log', style: 'margin: 0; font-size: 16px' }, t('settings.log')),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { class: 'small', style: 'flex: 1', id: 'log-count' }, t('settings.logCount', { n })),
      h('button', { class: 'btn', style: 'min-height: 36px', disabled: !n, onClick: async () => {
        const text = await exportLogs();
        const d = new Date();
        const name = `recitation-log-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.jsonl`;
        download(new File([text], name, { type: 'application/x-ndjson' }));
      } }, t('settings.logExport'))),
    h('span', { class: 'small muted' }, t('settings.logHint')));
}
