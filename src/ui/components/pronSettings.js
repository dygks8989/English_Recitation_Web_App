/**
 * 설정 > 발음 평가(SRS-SEC-001, ITF-009/015)와 로그(SRS-MNT-004) 영역.
 * - 키: 지역 + 본인 무료(F0) 키 입력 → 암호화 저장(data/secrets.js). 화면에는 마지막 4자만. 교체·삭제.
 * - 월 한도: 30분 단위, 무료 한도(5시간) 이하만 선택 가능. 이번 달 사용량·80% 경고·100% 차단 안내.
 * - 로그: 건수, JSON Lines 내보내기.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import {
  getSetting, setSetting, saveSecret, deleteSecret, listApiUsage, usageLevel, nextMonthStart, logCount, exportLogs, log,
} from '../../data/index.js';
import { pronProvider, AZURE_SECRET, AZURE_ID, isValidRegion, PRON_MONTHLY_MINUTES, monthlyLimitSec } from '../../audio/index.js';
import { toast, confirmDialog } from './feedback.js';
import { download } from './saveFile.js';

const REGIONS = ['koreacentral', 'japaneast', 'japanwest', 'southeastasia', 'eastasia', 'eastus', 'eastus2', 'westus', 'westus2', 'westeurope', 'northeurope', 'uksouth', 'australiaeast', 'centralindia'];

/** 키 형식 확인: Azure 키는 영숫자 32자 또는 84자 내외. */
export const isPlausibleKey = (k) => /^[A-Za-z0-9]{20,120}$/.test(String(k).trim());

const mins = (sec) => Math.round((sec / 60) * 10) / 10;

/**
 * 발음 평가 설정 본문.
 * @param {() => void} rerender
 */
export async function pronSettingsBody(rerender) {
  const prov = pronProvider();
  await prov?.refresh();
  const st = prov?.state || { configured: false, region: '', last4: '', used: 0 };
  const limit = monthlyLimitSec(getSetting('pron.monthlyMinutes'));
  const usage = await listApiUsage().catch(() => []);
  const used = usage.find((r) => r.provider === AZURE_ID && r.kind === 'pron')?.amount || 0;
  const dictCalls = usage.filter((r) => r.kind === 'dict').reduce((n, r) => n + r.amount, 0);
  const trChars = usage.filter((r) => r.kind === 'translate' && r.provider === 'mymemory').reduce((n, r) => n + r.amount, 0);
  const level = usageLevel(used, limit);
  const reason = prov?.unavailableReason();

  const regionIn = h('input', { id: 'pron-region', class: 'input', list: 'pron-regions', value: st.region || 'koreacentral', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
  const keyIn = h('input', { id: 'pron-key', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('pron.keyPlaceholder') });
  let editing = !st.configured;

  async function save() {
    const region = regionIn.value.trim().toLowerCase();
    const key = keyIn.value.trim();
    if (!isValidRegion(region)) { toast(t('error.pron.region')); regionIn.focus(); return; }
    if (!isPlausibleKey(key)) { toast(t('pron.keyInvalid')); keyIn.focus(); return; }
    await saveSecret(AZURE_SECRET, key, { region });
    keyIn.value = '';
    log('INFO', 'op', 'api key saved', { provider: AZURE_ID, region });
    await prov?.refresh();
    toast(t('pron.keySaved'));
    rerender();
  }
  async function remove() {
    const ok = await confirmDialog({ title: t('pron.keyDeleteTitle'), body: t('pron.keyDeleteBody'), confirmLabel: t('pron.keyDelete'), danger: true });
    if (!ok) return;
    await deleteSecret(AZURE_SECRET);
    log('INFO', 'op', 'api key deleted', { provider: AZURE_ID });
    await prov?.refresh();
    toast(t('pron.keyDeleted'));
    rerender();
  }

  const keyForm = () => h('div', { class: 'stack', style: 'gap: 10px' },
    h('div', { class: 'field' }, h('label', { for: 'pron-region' }, t('pron.region')), regionIn,
      h('datalist', { id: 'pron-regions' }, REGIONS.map((r) => h('option', { value: r }))),
      h('span', { class: 'small muted' }, t('pron.regionHint'))),
    h('div', { class: 'field' }, h('label', { for: 'pron-key' }, t('pron.key')), keyIn,
      h('span', { class: 'small muted' }, t('pron.keyHint'))),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('button', { class: 'btn primary', onClick: save }, t('pron.keySave')),
      st.configured ? h('button', { class: 'btn', onClick: () => { editing = false; paintKey(); } }, t('common.cancel')) : null));
  const keyView = () => h('div', { class: 'stack', style: 'gap: 8px' },
    h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
      h('span', { class: 'small', style: 'flex: 1', id: 'pron-key-masked' }, t('pron.keyMasked', { last4: st.last4, region: st.region })),
      h('button', { class: 'btn', style: 'min-height: 36px', onClick: () => { editing = true; paintKey(); keyIn.focus(); } }, t('pron.keyReplace')),
      h('button', { class: 'btn danger', style: 'min-height: 36px', onClick: remove }, t('pron.keyDelete'))));
  const keyBox = h('div');
  const paintKey = () => keyBox.replaceChildren(editing ? keyForm() : keyView());
  paintKey();

  const minutes = [];
  for (let m = PRON_MONTHLY_MINUTES.min; m <= PRON_MONTHLY_MINUTES.max; m += PRON_MONTHLY_MINUTES.step) minutes.push(m);
  const ratio = Math.min(1, used / limit);
  return [
    h('p', { class: 'small', style: 'margin: 0', role: 'status', id: 'pron-status' },
      reason ? [h('strong', null, t('pron.off')), ' · ', t(`pron.reason.${reason}`)] : [h('strong', { class: 'ok-ink' }, t('pron.on')), ' · ', t('pron.onDetail')]),
    keyBox,
    h('div', { class: 'field' }, h('label', { for: 'pron-limit' }, t('pron.limit')),
      h('select', { id: 'pron-limit', class: 'select', onChange: async (e) => { await setSetting('pron.monthlyMinutes', Number(e.target.value)); rerender(); } },
        minutes.map((m) => h('option', { value: m, selected: m === Math.round(limit / 60) }, t('pron.minutes', { n: m })))),
      h('span', { class: 'small muted' }, t('pron.limitHint'))),
    h('div', { class: 'stack', style: 'gap: 6px' },
      h('div', { class: 'row' }, h('span', { class: 'small', style: 'flex: 1' }, t('pron.usage')),
        h('span', { class: 'small', id: 'pron-usage' }, t('pron.usageValue', { used: mins(used), limit: mins(limit), pct: Math.round(ratio * 100) }))),
      h('div', { class: `usage-bar ${level}`, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100), 'aria-label': t('pron.usage') },
        h('span', { style: `width: ${ratio * 100}%` })),
      level === 'warn' ? h('p', { class: 'small hint-box', style: 'margin: 0' }, t('pron.usageWarn')) : null,
      level === 'blocked' ? h('p', { class: 'small hint-box', style: 'margin: 0' }, t('error.api.quota', { provider: 'Microsoft Azure', date: nextMonthStart().toLocaleDateString('ko-KR') })) : null,
      h('span', { class: 'small muted' }, t('pron.dictCalls', { n: dictCalls })),
      h('span', { class: 'small muted' }, t('pron.translateChars', { n: trChars.toLocaleString('ko-KR') }))),
    h('details', { class: 'small' },
      h('summary', null, t('pron.guideTitle')),
      h('ol', { style: 'margin: 8px 0; padding-left: 18px' }, [1, 2, 3, 4, 5].map((n) => h('li', null, t(`pron.guide${n}`)))),
      h('p', { class: 'hint-box', style: 'margin: 0' }, t('pron.paidWarn'))),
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
