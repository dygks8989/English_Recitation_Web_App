/**
 * 아직 구현하지 않은 탭의 자리표시 화면(애자일 단계 진행 중).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { appBar } from '../components/shell.js';

/**
 * @param {HTMLElement} main
 * @param {string} titleKey
 * @param {string} bodyKey
 */
export function renderPlaceholder(main, titleKey, bodyKey) {
  main.replaceChildren(appBar({ title: t(titleKey), root: true }), h('div', { class: 'empty page' }, h('p', { class: 'muted' }, t(bodyKey))));
}
