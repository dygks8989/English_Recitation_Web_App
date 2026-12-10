/**
 * 온라인 번역 외부 전송 동의(SRS-SEC-003). 브라우저 내장 번역기를 쓸 수 없어 외부 공급자(Azure 번역 키·MyMemory)로 원문을 처음 보내기 직전에 묻는다.
 * 동의하면 설정에 남겨 다시 묻지 않고, 거절하면 온라인 번역을 끈다(설정에서 다시 켤 수 있음). 동의 전에는 보내지 않는다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting } from '../../data/index.js';
import { confirmDialog, toast } from './feedback.js';

/** 동시에 여러 번 불려도 대화상자는 하나만 띄운다. */
let pending = null;

/** @returns {Promise<boolean>} */
export function askTranslateConsent() {
  if (getSetting('notice.translateConsent')) return Promise.resolve(true);
  if (!getSetting('dictionary.translateOnline')) return Promise.resolve(false);
  pending ||= (async () => {
    const ok = await confirmDialog({
      title: t('translate.consent.title'),
      body: h('div', { class: 'stack', style: 'gap: 8px' },
        h('p', { style: 'margin: 0' }, t('translate.consent.body')),
        h('ul', { class: 'small', style: 'margin: 0; padding-left: 18px' },
          h('li', null, t('translate.consent.data')), h('li', null, t('translate.consent.provider')), h('li', null, t('translate.consent.purpose')))),
      confirmLabel: t('translate.consent.ok'),
    });
    if (ok) await setSetting('notice.translateConsent', true);
    else { await setSetting('dictionary.translateOnline', false); toast(t('translate.consent.declined'), 5000); }
    return ok;
  })().finally(() => { pending = null; });
  return pending;
}
