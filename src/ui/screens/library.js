/**
 * 라이브러리(홈): 학습 패키지 목록(SRS-PKG-005 기본 목록)과 문서 등록 진입.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting } from '../../data/index.js';
import { listPackages } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { reviewCounts } from '../../learning/index.js';
import { openRecitationEntry } from './recitationEntry.js';
import { runBackup, backupReminderDays } from '../components/backupUi.js';

const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

/** @param {HTMLElement} main */
export async function renderLibrary(main) {
  const hash = location.hash;
  const [items, due] = await Promise.all([listPackages(), reviewCounts().catch(() => null)]);
  // 읽는 동안 다른 화면으로 옮겼으면 그 화면을 덮어쓰지 않는다.
  if (location.hash !== hash) return;
  // 오늘의 복습(SRS-STA-006): 복습할 문장·단어가 있으면 홈 맨 위에 보인다.
  const reviewCard = due && (due.sentences || due.words || due.weak)
    ? h('section', { class: 'page', 'aria-labelledby': 'rv-h', style: 'padding-bottom: 0' },
      h('a', { class: 'card review-card', href: '#/review' },
        h('div', { class: 'stack', style: 'gap: 4px' },
          h('h2', { id: 'rv-h', class: 'section-title', style: 'margin: 0' }, t('home.reviewTitle')),
          h('span', { class: 'nums' }, h('strong', null, t('home.reviewNums', { s: due.sentences, w: due.words })),
            due.weak ? h('span', { class: 'chip weak' }, t('home.reviewWeak', { n: due.weak })) : null)),
        h('span', { class: 'btn primary small-btn' }, t('home.reviewGo'))))
    : null;
  // 백업 알림(SRS-REL-004 ③): 마지막 백업 후 설정한 주기가 지났으면 1탭 백업을 보인다(데이터가 있을 때만).
  const overdue = items.length ? backupReminderDays() : 0;
  const backupCard = overdue
    ? h('section', { class: 'page', 'aria-labelledby': 'bk-h', style: 'padding-bottom: 0' },
      h('div', { class: 'card review-card backup-card' },
        h('div', { class: 'stack', style: 'gap: 4px' },
          h('h2', { id: 'bk-h', class: 'section-title', style: 'margin: 0' }, t('home.backupTitle')),
          h('span', { class: 'small muted' }, getSetting('notice.lastBackupAt') ? t('home.backupBody', { n: overdue }) : t('home.backupNever'))),
        h('button', { class: 'btn primary small-btn', onClick: async () => { if (await runBackup()) renderLibrary(main); } }, t('home.backupGo'))))
    : null;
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
  main.replaceChildren(...[
    appBar({ title: t('library.title'), root: true, actions: [h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': t('nav.settings') }, icon('settings'))] }),
    backupCard,
    reviewCard,
    list,
    items.length ? h('a', { class: 'fab', href: '#/register' }, icon('plus', 20), t('library.add')) : null,
  ].filter(Boolean));
}
