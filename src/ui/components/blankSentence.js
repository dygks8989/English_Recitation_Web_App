/**
 * 빈칸 문장(SRS-BLK-005~008): 문장 안에 빈칸마다 입력란을 두고, 다음 빈칸 이동(Enter·Tab·모바일 "다음"),
 * 힌트(1·2단계), 채점 후 빈칸별 정답/오답 색·아이콘을 보여 준다. ⑨ 단계와 퀴즈 빈칸 문항이 함께 쓴다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { blankHint } from '../../learning/index.js';

/**
 * @param {{ text: string, tokens: any[], blanks: { s: number, e: number }[], answers: string[], hideLength?: boolean,
 *           values?: string[], onInput?: () => void, onLast?: () => void, idPrefix?: string }} p
 *   onLast: 마지막 빈칸에서 Enter
 * @returns {{ el: HTMLElement, inputs: HTMLInputElement[], values: () => string[], focus: (i?: number) => void,
 *            hint: (i: number) => string | null, hints: number[], showResult: (ok: boolean[], reveal?: boolean) => void }}
 */
export function blankSentence(p) {
  const inputs = [];
  const hints = p.blanks.map(() => 0);
  const parts = [];
  let pos = 0;
  const text = p.text;
  p.blanks.forEach((b, i) => {
    const a = p.tokens[b.s].coreStart;
    const e = p.tokens[b.e].coreEnd;
    parts.push(text.slice(pos, a));
    const ch = Math.max(3, p.answers[i].length + 1);
    const input = /** @type {HTMLInputElement} */ (h('input', {
      class: 'blank-input', id: `${p.idPrefix || 'bl'}-${i}`, type: 'text', lang: 'en', value: p.values?.[i] || '',
      autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-gramm': 'false',
      enterkeyhint: i === p.blanks.length - 1 ? 'done' : 'next',
      style: p.hideLength ? 'width: 7.5em' : `width: ${Math.min(ch, 28) * 0.62 + 1}em`,
      'aria-label': t('blank.inputAria', { n: i + 1, total: p.blanks.length }),
      onInput: () => p.onInput?.(),
      onKeydown: (ev) => {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        if (i + 1 < inputs.length) inputs[i + 1].focus();
        else p.onLast?.();
      },
    }));
    inputs.push(input);
    parts.push(h('span', { class: 'blank-wrap' }, input, h('span', { class: 'blank-mark', 'aria-hidden': 'true' })));
    pos = e;
  });
  parts.push(text.slice(pos));
  const el = h('p', { class: 'study-sentences blank-sentence', lang: 'en' }, parts);
  return {
    el, inputs, hints,
    values: () => inputs.map((x) => x.value),
    focus: (i = 0) => inputs[Math.min(i, inputs.length - 1)]?.focus(),
    /** 힌트 요청: 1단계 첫 글자, 2단계 글자 수·첫·끝 글자. 3단계는 화면이 문장 음성을 재생한다. */
    hint: (i) => {
      if (i < 0 || i >= hints.length || hints[i] >= 2) return null;
      hints[i]++;
      const x = blankHint(p.answers[i], /** @type {1|2} */ (hints[i]));
      return hints[i] === 1 ? t('blank.hint1', { n: i + 1, first: x.first }) : t('blank.hint2', { n: i + 1, first: x.first, last: x.last, len: x.length });
    },
    showResult: (ok, reveal = true) => {
      inputs.forEach((x, i) => {
        x.readOnly = true;
        const wrap = /** @type {HTMLElement} */ (x.parentElement);
        wrap.classList.add(ok[i] ? 'ok' : 'bad');
        const mark = /** @type {HTMLElement} */ (wrap.querySelector('.blank-mark'));
        mark.textContent = ok[i] ? '✓' : '✕';
        x.setAttribute('aria-label', t(ok[i] ? 'blank.okAria' : 'blank.badAria', { n: i + 1, answer: p.answers[i] }));
        if (reveal && !ok[i]) wrap.append(h('span', { class: 'blank-answer' }, p.answers[i]));
      });
    },
  };
}
