/**
 * 이용약관·개인정보처리방침 화면(설정 › 정보). 본문은 ko.json `legal.<종류>.<번호>.h/b`에 두고,
 * 본문의 줄은 문단, "- "로 시작하는 줄은 목록 항목으로 그린다. 조항을 늘리면 SECTIONS 수를 함께 고친다.
 * 내용을 바꾸면 EFFECTIVE(시행일)를 올리고 CHANGELOG에 적는다(이용자 고지).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { appBar } from '../components/shell.js';

/** 시행일. */
export const EFFECTIVE = '2026-12-18';
/** 문의처(운영자 개인 연락처 대신 공개 이슈 게시판). */
export const CONTACT_URL = 'https://github.com/dygks8989/English_Recitation_Web_App/issues';

const SECTIONS = { terms: 10, privacy: 9 };

/** 본문 문자열을 문단·목록 요소로 바꾼다. */
function body(text) {
  const out = [];
  let list = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('- ')) {
      if (!list) out.push(list = h('ul', { class: 'legal-list' }));
      list.append(h('li', null, line.slice(2)));
    } else {
      list = null;
      out.push(h('p', null, line));
    }
  }
  return out;
}

/**
 * @param {HTMLElement} main
 * @param {'terms'|'privacy'} kind
 */
export function renderLegal(main, kind) {
  const n = SECTIONS[kind];
  const sections = Array.from({ length: n }, (_, i) => h('section', { class: 'legal-sec' },
    h('h2', null, t(`legal.${kind}.${i + 1}.h`)), ...body(t(`legal.${kind}.${i + 1}.b`))));
  replaceChildren(main, appBar({ title: t(`legal.${kind}.title`), back: '#/settings' }),
    h('article', { class: 'page legal' },
      h('p', null, t(`legal.${kind}.intro`)),
      ...sections,
      h('p', { class: 'small muted' }, t('legal.effective', { date: EFFECTIVE })),
      h('p', { class: 'small' }, h('a', { href: CONTACT_URL, target: '_blank', rel: 'noopener noreferrer' }, t('legal.contact')))));
}
