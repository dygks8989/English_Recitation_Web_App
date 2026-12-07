/**
 * 라이브러리(홈): 학습 패키지 목록(SRS-PKG-005 기본 목록)과 문서 등록 진입.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { listPackages } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openRecitationEntry } from './recitationEntry.js';

const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

/** @param {HTMLElement} main */
export async function renderLibrary(main) {
  const items = await listPackages();
  const list = items.length
    ? h('section', { class: 'page', 'aria-labelledby': 'pk-h' },
      h('h2', { id: 'pk-h', class: 'section-title' }, t('library.packages'), ' ', h('span', { class: 'muted' }, items.length)),
      items.map(({ pkg, doc }) => h('article', { class: 'card pkg-card' },
        h('a', { class: 'card-link', href: `#/doc/${doc.id}` },
          h('span', { style: 'font-family: var(--font-read); font-size: 17px; font-weight: 600' }, pkg.name),
          h('span', { class: 'muted small' }, t('library.meta', { count: doc.sentence_count, date: fmtDate(pkg.last_studied_at || pkg.updated_at) }))),
        h('button', { class: 'btn small-btn', onClick: () => openRecitationEntry({ pkg, title: doc.title }) }, icon('recite', 18), t('viewer.recitation')),
      )))
    : h('div', { class: 'empty page' },
      h('h2', null, t('library.empty.title')),
      h('p', { class: 'muted', style: 'margin: 0' }, t('library.empty.body')),
      h('a', { class: 'btn primary', href: '#/register', style: 'margin-top: 12px' }, icon('plus', 20), t('library.add')));
  main.replaceChildren(
    appBar({ title: t('library.title'), root: true, actions: [h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': t('nav.settings') }, icon('settings'))] }),
    list,
    items.length ? h('a', { class: 'fab', href: '#/register' }, icon('plus', 20), t('library.add')) : null,
  );
}
