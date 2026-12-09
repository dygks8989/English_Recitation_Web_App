/**
 * 발음 평가 결과 영역(SRS-SPK-010/011, SEC-003). 암송 일치율 카드와 분리된 별도 카드로 그린다.
 * - 비활성(키 없음·오프라인·한도 소진·동의 안 함·연습 시도)이면 "발음 평가 미사용"과 사유, 일치율만 제공.
 * - 처음 외부로 음성을 보내기 전 동의 대화상자(전송 데이터·공급자·목적)를 띄우고, 동의 전에는 보내지 않는다.
 * - 평가 중·결과에는 "외부 처리" 표시를 둔다. 단어 점수 60점 미만(P-25)과 오류 단어는 강조한다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting } from '../../data/index.js';
import { getPronunciationProvider, PRON_WEAK_WORD } from '../../audio/index.js';
import { confirmDialog } from './feedback.js';

/**
 * 외부 전송 동의(SRS-SEC-003). 동의하면 설정에 남겨 다시 묻지 않는다.
 * @returns {Promise<boolean>}
 */
export async function askPronConsent() {
  if (getSetting('notice.pronConsent')) return true;
  const ok = await confirmDialog({
    title: t('pron.consent.title'),
    body: h('div', { class: 'stack', style: 'gap: 8px' },
      h('p', { style: 'margin: 0' }, t('pron.consent.body')),
      h('ul', { class: 'small', style: 'margin: 0; padding-left: 18px' },
        h('li', null, t('pron.consent.data')), h('li', null, t('pron.consent.provider')), h('li', null, t('pron.consent.purpose')))),
    confirmLabel: t('pron.consent.ok'),
  });
  if (ok) await setSetting('notice.pronConsent', true);
  return ok;
}

/**
 * 발음 평가를 실행하며 상태를 알린다.
 * @param {{ blob: Blob, text: string, locale: string, onState: (st: any) => void }} p
 */
export async function runPron(p) {
  const prov = getPronunciationProvider();
  if (!prov) { p.onState({ status: 'off', reason: 'noKey' }); return; }
  const reason = prov.unavailableReason();
  if (reason) { p.onState({ status: 'off', reason }); return; }
  if (!getSetting('notice.pronConsent')) {
    p.onState({ status: 'consent' });
    if (!(await askPronConsent())) { p.onState({ status: 'off', reason: 'consent' }); return; }
  }
  p.onState({ status: 'loading' });
  try {
    const result = await prov.assess(p.blob, p.text, { locale: p.locale });
    p.onState({ status: 'done', result });
  } catch (err) {
    p.onState({ status: 'error', err: { key: err?.key || 'error.pron.failed', params: err?.params } });
  }
}

const external = () => h('span', { class: 'chip warn', title: t('pron.externalTitle') }, t('pron.external'));

/** 점수 칸 하나. */
const scoreItem = (labelKey, v) => h('li', null, h('span', { class: 'small muted' }, t(labelKey)), h('strong', null, v == null ? '—' : String(Math.round(v))));

/**
 * 결과 카드.
 * @param {{ status: string, reason?: string | null, result?: any, err?: { key: string, params?: any } }} view
 * @param {() => void} [retry]
 */
export function pronCard(view, retry) {
  const st = view.status;
  const head = h('div', { class: 'row', style: 'gap: 8px' },
    h('h2', { id: 'res-pron', class: 'result-label', style: 'flex: 1' }, t('eval.pron'),
      h('span', { class: 'help', tabindex: '0', role: 'note', title: t('eval.pronHelp'), 'aria-label': t('eval.pronHelp') }, '?')),
    st === 'loading' || st === 'done' ? external() : null);
  let body;
  if (st === 'loading') {
    body = h('div', { class: 'row', style: 'gap: 8px', 'aria-live': 'polite' }, h('div', { class: 'spinner small', 'aria-hidden': 'true' }), h('span', { class: 'small' }, t('pron.loading')));
  } else if (st === 'consent') {
    body = h('p', { class: 'small muted', style: 'margin: 0' }, t('pron.waitConsent'));
  } else if (st === 'error') {
    body = h('div', { class: 'stack', style: 'gap: 8px', role: 'alert' },
      h('p', { class: 'small', style: 'margin: 0' }, t(view.err.key, view.err.params)),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('pron.rateOnly')),
      retry && view.err.key !== 'error.api.quota' && view.err.key !== 'error.pron.tooLong'
        ? h('button', { class: 'btn', style: 'align-self: flex-start', onClick: retry }, t('pron.retry')) : null);
  } else if (st === 'done') {
    const r = view.result;
    const weak = r.words.filter((w) => w.error !== 'none' || (w.accuracy ?? 100) < PRON_WEAK_WORD).length;
    body = [
      h('div', { class: 'pron-total' }, h('span', { class: 'small muted' }, t('pron.overall')), h('strong', null, r.overall == null ? '—' : String(Math.round(r.overall)))),
      h('ul', { class: 'pron-scores' },
        scoreItem('pron.accuracy', r.accuracy), scoreItem('pron.fluency', r.fluency),
        scoreItem('pron.completeness', r.completeness), scoreItem('pron.prosody', r.prosody)),
      r.prosody == null ? h('p', { class: 'small muted', style: 'margin: 0' }, t('pron.prosodyNone')) : null,
      h('p', { class: 'pron-words', lang: 'en', 'aria-label': t('pron.words') }, r.words.map((w) => {
        const low = (w.accuracy ?? 100) < PRON_WEAK_WORD;
        const cls = 'pw' + (low ? ' low' : '') + (w.error !== 'none' ? ` e-${w.error}` : '');
        const tip = t('pron.wordTip', { score: w.accuracy == null ? '—' : Math.round(w.accuracy), type: t(`pron.err.${w.error}`) });
        return [h('span', { class: cls, title: tip, 'aria-label': `${w.word} ${tip}` }, w.word, h('sub', { 'aria-hidden': 'true' }, w.accuracy == null ? '' : String(Math.round(w.accuracy)))), ' '];
      })),
      h('p', { class: 'small muted', style: 'margin: 0' }, weak ? t('pron.weakCount', { n: weak, min: PRON_WEAK_WORD }) : t('pron.noWeak', { min: PRON_WEAK_WORD })),
    ];
  } else {
    const reason = view.reason || 'noKey';
    body = h('div', { class: 'stack', style: 'gap: 8px' },
      h('p', { class: 'small muted', style: 'margin: 0' }, h('strong', null, t('pron.off')), ' · ', t(`pron.reason.${reason}`), ' ', t('pron.rateOnly')),
      reason === 'consent' && retry ? h('button', { class: 'btn', style: 'align-self: flex-start', onClick: retry }, t('pron.useNow')) : null);
  }
  return h('section', { id: 'pron-card', class: 'card result-card pron-card', 'aria-labelledby': 'res-pron' }, head, body);
}
