/**
 * 뜻 목록 편집(즐겨찾기 단어 상세·직접 등록·내 사전 공용): 한 줄 = [품사][뜻][지우기], "뜻 추가"로 줄을 늘린다.
 * 줄 모델 { pos, ko, ...나머지 }는 그대로 두고 pos·ko만 고친다(영어 풀이·예문 등은 유지).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { POS_KEYS } from '../../words/index.js';
import { icon } from './icons.js';

/**
 * @param {{ rows: { pos: string, ko: string, en?: string, examples?: string[] }[], allowNoPos?: boolean, max?: number,
 *           maxLength?: number, placeholder?: string, idPrefix?: string, onChange?: () => void,
 *           rowExtra?: (row: any, i: number) => Node | null, newRow?: (last: any) => object }} opt
 *   rows: 고칠 배열(직접 바꾼다). allowNoPos: 품사 "지정 안 함" 허용(내 사전).
 *   rowExtra: 줄 아래에 붙일 요소(내 사전의 뜻별 카테고리). newRow: "뜻 추가"로 만드는 줄의 추가 값(바로 앞 줄을 받는다).
 * @returns {{ el: HTMLElement, focusFirstEmpty: () => void, firstInput: () => HTMLInputElement | null }}
 */
export function senseEditor(opt) {
  const { rows, allowNoPos = false, max = 30, maxLength = 200, placeholder = t('wbk.meaningPh'), idPrefix = 'se', onChange = () => {}, rowExtra = null, newRow = () => ({}) } = opt;
  const list = h('ol', { class: 'sense-edit' });
  const wrap = h('div', { class: 'sense-editor' }, list);
  const defaultPos = () => rows[rows.length - 1]?.pos || (allowNoPos ? '' : 'noun');
  function paint() {
    replaceChildren(list, ...rows.map((s, i) => {
      const pos = h('select', { class: 'select', id: `${idPrefix}-pos-${i}`, 'aria-label': t('wbk.posN', { n: i + 1 }),
        onChange: (e) => { s.pos = e.currentTarget.value; onChange(); } },
        allowNoPos ? h('option', { value: '' }, t('udict.posNone')) : null,
        POS_KEYS.map((p) => h('option', { value: p, selected: p === s.pos }, t(`dict.pos.${p}`))));
      const ko = h('input', { class: 'input', id: `${idPrefix}-ko-${i}`, value: s.ko, maxlength: maxLength, placeholder, 'aria-label': t('wbk.meaningN', { n: i + 1 }),
        onInput: (e) => { s.ko = e.currentTarget.value; onChange(); } });
      return h('li', null,
        h('div', { class: 'row', style: 'gap: 6px' }, pos, ko,
          h('button', { type: 'button', class: 'icon-btn sm', 'aria-label': t('wbk.removeSense', { n: i + 1 }),
            onClick: () => { rows.splice(i, 1); if (!rows.length) rows.push({ ...newRow(undefined), pos: defaultPos(), ko: '' }); paint(); onChange(); } }, icon('close', 18))),
        rowExtra ? rowExtra(s, i) : null,
        s.en ? h('span', { class: 'small muted', lang: 'en' }, s.en) : null,
        s.examples?.length ? h('ul', { class: 'examples' }, s.examples.map((x) => h('li', { lang: 'en' }, x))) : null);
    }),
    );
    addBtn.hidden = rows.length >= max;
  }
  const addBtn = h('button', { type: 'button', class: 'btn ghost', style: 'align-self: flex-start', onClick: () => {
    rows.push({ ...newRow(rows[rows.length - 1]), pos: defaultPos(), ko: '', en: '', examples: [] });
    paint();
    /** @type {HTMLElement | null} */ (list.lastElementChild?.querySelector('input'))?.focus();
  } }, icon('plus', 18), t('wbk.addSense'));
  wrap.append(addBtn);
  paint();
  return {
    el: wrap,
    firstInput: () => list.querySelector('input'),
    focusFirstEmpty: () => {
      const inputs = [...list.querySelectorAll('input')];
      /** @type {HTMLInputElement | undefined} */ (inputs.find((x) => !x.value.trim()) || inputs[0])?.focus();
    },
  };
}
