/**
 * 설정 > 사전 > Azure 번역 키(SRS-ITF-012/015, SEC-001). 본인 무료(F0) Translator 키를 등록하면 브라우저 내장 번역기 다음,
 * MyMemory 앞에서 번역한다. 키는 data/secrets.js로 이 기기에만 암호화해 두고 화면에는 마지막 4자만 보인다.
 * 이번 달 사용량(글자)과 앱 내부 월 한도(무료 등급 200만 자)를 막대로 보인다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { saveSecret, deleteSecret, getApiUsage, usageLevel, nextMonthStart, getSetting, log } from '../../data/index.js';
import { isValidRegion } from '../../audio/index.js';
import { AZURE_TRANSLATOR_SECRET, AZURE_TRANSLATOR_ID, AZURE_TRANSLATOR_MONTHLY_CHARS, azureTranslatorState } from '../../words/index.js';
import { isPlausibleKey } from './pronSettings.js';
import { toast, confirmDialog } from './feedback.js';

const REGIONS = ['global', 'koreacentral', 'japaneast', 'southeastasia', 'eastasia', 'eastus', 'westus2', 'westeurope', 'northeurope', 'australiaeast'];

/**
 * Azure 번역 키 영역.
 * @param {() => void} rerender
 */
export async function translatorKeyBlock(rerender) {
  const st = await azureTranslatorState().catch(() => ({ configured: false, region: '', last4: '', authError: false }));
  const used = await getApiUsage(AZURE_TRANSLATOR_ID, 'translate').catch(() => 0);
  const limit = AZURE_TRANSLATOR_MONTHLY_CHARS;
  const level = usageLevel(used, limit);
  const ratio = Math.min(1, used / limit);

  const regionIn = h('input', { id: 'tr-region', class: 'input', list: 'tr-regions', value: st.region || 'global', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
  const keyIn = h('input', { id: 'tr-key', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('pron.keyPlaceholder') });
  let editing = false;

  async function save() {
    const region = regionIn.value.trim().toLowerCase();
    const key = keyIn.value.trim();
    if (!isValidRegion(region)) { toast(t('error.pron.region')); regionIn.focus(); return; }
    if (!isPlausibleKey(key)) { toast(t('trKey.invalid')); keyIn.focus(); return; }
    await saveSecret(AZURE_TRANSLATOR_SECRET, key, { region });
    keyIn.value = '';
    log('INFO', 'op', 'api key saved', { provider: AZURE_TRANSLATOR_ID, region });
    await azureTranslatorState(true);
    toast(t('pron.keySaved'));
    rerender();
  }
  async function remove() {
    const ok = await confirmDialog({ title: t('pron.keyDeleteTitle'), body: t('trKey.deleteBody'), confirmLabel: t('pron.keyDelete'), danger: true });
    if (!ok) return;
    await deleteSecret(AZURE_TRANSLATOR_SECRET);
    log('INFO', 'op', 'api key deleted', { provider: AZURE_TRANSLATOR_ID });
    await azureTranslatorState(true);
    toast(t('pron.keyDeleted'));
    rerender();
  }

  const form = () => h('div', { class: 'stack', style: 'gap: 10px' },
    h('div', { class: 'field' }, h('label', { for: 'tr-region' }, t('pron.region')), regionIn,
      h('datalist', { id: 'tr-regions' }, REGIONS.map((r) => h('option', { value: r }))),
      h('span', { class: 'small muted' }, t('trKey.regionHint'))),
    h('div', { class: 'field' }, h('label', { for: 'tr-key' }, t('trKey.key')), keyIn,
      h('span', { class: 'small muted' }, t('trKey.keyHint'))),
    h('div', { class: 'row', style: 'gap: 8px' },
      h('button', { class: 'btn primary', onClick: save }, t('pron.keySave')),
      h('button', { class: 'btn', onClick: () => { editing = false; paint(); } }, t('common.cancel'))));
  const view = () => st.configured
    ? h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
      h('span', { class: 'small', style: 'flex: 1', id: 'tr-key-masked' }, t('pron.keyMasked', { last4: st.last4, region: st.region })),
      h('button', { class: 'btn', style: 'min-height: 36px', onClick: () => { editing = true; paint(); keyIn.focus(); } }, t('pron.keyReplace')),
      h('button', { class: 'btn danger', style: 'min-height: 36px', onClick: remove }, t('pron.keyDelete')))
    : h('button', { class: 'btn', style: 'align-self: flex-start; min-height: 36px', onClick: () => { editing = true; paint(); keyIn.focus(); } }, t('trKey.add'));
  const box = h('div', { class: 'stack', style: 'gap: 8px' });
  const paint = () => box.replaceChildren(editing ? form() : view());
  paint();

  const status = !st.configured ? t('trKey.none')
    : st.authError ? t('trKey.authError')
    : !getSetting('dictionary.translateOnline') ? t('trKey.offSetting')
    : t('trKey.on');
  return h('div', { class: 'stack', style: 'gap: 8px; padding-top: 4px' },
    h('div', null, h('span', { style: 'display: block', id: 'tr-key-title' }, t('trKey.title')),
      h('span', { class: 'small muted' }, t('trKey.hint'))),
    h('p', { class: `small${st.authError ? ' hint-box' : ''}`, style: 'margin: 0', role: 'status', id: 'tr-key-status' }, status),
    box,
    st.configured ? h('div', { class: 'stack', style: 'gap: 6px' },
      h('div', { class: 'row' }, h('span', { class: 'small', style: 'flex: 1' }, t('trKey.usage')),
        h('span', { class: 'small', id: 'tr-usage' }, t('trKey.usageValue', { used: used.toLocaleString('ko-KR'), limit: limit.toLocaleString('ko-KR'), pct: Math.round(ratio * 100) }))),
      h('div', { class: `usage-bar ${level}`, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(ratio * 100), 'aria-label': t('trKey.usage') },
        h('span', { style: `width: ${ratio * 100}%` })),
      level === 'blocked' ? h('p', { class: 'small hint-box', style: 'margin: 0' }, t('trKey.quota', { date: nextMonthStart().toLocaleDateString('ko-KR') })) : null) : null,
    h('details', { class: 'small' },
      h('summary', null, t('pron.guideTitle')),
      h('ol', { style: 'margin: 8px 0; padding-left: 18px' }, [1, 2, 3, 4].map((n) => h('li', null, t(`trKey.guide${n}`)))),
      h('p', { class: 'hint-box', style: 'margin: 0' }, t('trKey.paidWarn'))));
}
