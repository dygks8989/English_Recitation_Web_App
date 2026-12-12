/**
 * 빈칸 직접 지정(SRS-BLK-002): 문장의 단어를 탭하면 한 단어 빈칸을 지정·해제하고,
 * "구간" 방식에서는 시작 단어 → 끝 단어를 차례로 탭해 2~5단어 연속 구간을 지정한다(모바일·PC 같은 동작).
 * 한 문장에 떨어진 여러 단어·구간을 함께 지정할 수 있다(문장당 최대 10개).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { blankTokens, toggleBlank, addSpan } from '../../learning/index.js';
import { toast } from './feedback.js';

/**
 * @param {{ text: string, blanks: { s: number, e: number }[], onChange: (blanks: { s: number, e: number }[]) => void, label?: string }} p
 * @returns {HTMLElement}
 */
export function blankPicker(p) {
  const toks = blankTokens(p.text);
  let blanks = p.blanks;
  let spanMode = false;
  /** @type {number | null} 구간 시작 토큰 */
  let start = null;
  const box = h('div', { class: 'blank-picker' });

  function tap(i) {
    if (!toks[i].word) return;
    let r;
    if (spanMode) {
      if (start === null) { start = i; paint(); return; }
      r = start === i ? toggleBlank(blanks, i) : addSpan(blanks, toks, start, i);
      start = null;
    } else r = toggleBlank(blanks, i);
    if (r.error) toast(t(r.error));
    else { blanks = r.blanks; p.onChange(blanks); }
    paint();
  }

  function paint() {
    const inBlank = (i) => blanks.findIndex((b) => i >= b.s && i <= b.e);
    replaceChildren(box, h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('blank.pickMode') },
          [false, true].map((v) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(spanMode === v), onClick: () => { spanMode = v; start = null; paint(); } },
            t(v ? 'blank.pickSpan' : 'blank.pickWord')))),
        h('span', { class: 'small muted' }, start !== null ? t('blank.pickEnd') : t(spanMode ? 'blank.pickSpanHint' : 'blank.pickWordHint'), ' · ', t('blank.count', { n: blanks.length }))),
      h('p', { class: 'pick-words', lang: 'en', 'aria-label': p.label || t('blank.pickAria') }, toks.map((tk, i) => {
        const k = inBlank(i);
        return [h('button', {
          type: 'button', class: 'pw' + (k >= 0 ? ' on' : '') + (start === i ? ' start' : ''), disabled: !tk.word,
          'aria-pressed': String(k >= 0), onClick: () => tap(i),
        }, tk.raw), ' '];
      })));
  }
  paint();
  return box;
}
