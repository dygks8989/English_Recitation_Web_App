/**
 * 첫 실행 튜토리얼: 주요 기능을 차례로 소개하는 슬라이드(패키지 넣기, 단어 검색·번역, 단어장·내 사전, 재생·구간 반복,
 * MP3, 학습 콘텐츠, 평가·복습, 성장). 처음 홈을 열 때 한 번 보이고(설정 help.tutorialSeen), 건너뛸 수 있으며
 * 설정 › 도움말에서 다시 볼 수 있다. 화면 위에 여는 것이므로 trackOverlay로 기기 뒤로 가기가 닫게 한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { trackOverlay } from '../../core/router.js';
import { getSetting, setSetting } from '../../data/index.js';
import { icon } from './icons.js';

/** 슬라이드: 아이콘 + i18n 키(tut.<id>.title / tut.<id>.body는 줄마다 '|'로 나눈 항목). */
export const TUTORIAL_SLIDES = Object.freeze([
  { id: 'welcome', icon: 'book' },
  { id: 'import', icon: 'plus' },
  { id: 'lookup', icon: 'search' },
  { id: 'words', icon: 'words' },
  { id: 'play', icon: 'play' },
  { id: 'mp3', icon: 'download' },
  { id: 'learn', icon: 'learn' },
  { id: 'eval', icon: 'check' },
  { id: 'growth', icon: 'stats' },
]);

let openNow = false;

/**
 * 튜토리얼 열기.
 * @param {{ start?: number }} [opt]
 * @returns {Promise<void>} 닫히면 끝남
 */
export function openTutorial(opt = {}) {
  if (openNow) return Promise.resolve();
  openNow = true;
  return new Promise((resolve) => {
    let i = Math.max(0, Math.min(TUTORIAL_SLIDES.length - 1, opt.start || 0));
    const prevFocus = document.activeElement;
    const body = h('div', { class: 'tut-body', 'aria-live': 'polite' });
    const dots = h('div', { class: 'tut-dots', 'aria-hidden': 'true' });
    const prevBtn = h('button', { class: 'btn', onClick: () => go(i - 1) }, t('tut.prev'));
    const nextBtn = h('button', { class: 'btn primary', onClick: () => (i === TUTORIAL_SLIDES.length - 1 ? close() : go(i + 1)) });
    const skipBtn = h('button', { class: 'btn ghost', onClick: () => close() }, t('tut.skip'));
    const box = h('div', { class: 'dialog tut', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tut-t' },
      h('div', { class: 'row', style: 'align-items: center' }, h('span', { class: 'small muted', style: 'flex: 1' }, t('tut.head')), skipBtn),
      body, dots,
      h('div', { class: 'dialog-actions' }, prevBtn, nextBtn));
    const scrim = h('div', { class: 'sheet-scrim center tut-scrim' }, box);
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
    };
    // 옆으로 밀어 넘기기
    let x0 = null;
    box.addEventListener('pointerdown', (e) => { x0 = e.clientX; });
    box.addEventListener('pointerup', (e) => { if (x0 == null) return; const dx = e.clientX - x0; x0 = null; if (Math.abs(dx) > 60) go(i + (dx < 0 ? 1 : -1)); });

    function go(k) {
      if (k < 0 || k >= TUTORIAL_SLIDES.length) return;
      i = k;
      const s = TUTORIAL_SLIDES[i];
      replaceChildren(body,
        h('div', { class: 'tut-icon', 'aria-hidden': 'true' }, icon(s.icon, 36)),
        h('h2', { id: 'tut-t' }, t(`tut.${s.id}.title`)),
        h('ul', { class: 'tut-list' }, t(`tut.${s.id}.body`).split('|').map((line) => h('li', null, line))),
        h('p', { class: 'small muted', style: 'margin: 0' }, t('tut.pos', { n: i + 1, total: TUTORIAL_SLIDES.length })));
      replaceChildren(dots, TUTORIAL_SLIDES.map((_, k2) => h('span', { class: k2 === i ? 'on' : '' })));
      prevBtn.disabled = i === 0;
      nextBtn.textContent = i === TUTORIAL_SLIDES.length - 1 ? t('tut.done') : t('tut.next');
      nextBtn.focus();
    }
    let untrack = () => {};
    function close() {
      if (!scrim.isConnected) return;
      untrack();
      scrim.remove();
      document.removeEventListener('keydown', onKey);
      openNow = false;
      setSetting('help.tutorialSeen', true).catch(() => {});
      /** @type {any} */ (prevFocus)?.focus?.();
      resolve();
    }
    document.body.append(scrim);
    document.addEventListener('keydown', onKey);
    untrack = trackOverlay(close);
    go(i);
  });
}

/** 처음 실행이면 튜토리얼을 연다(한 번만). */
export function maybeShowTutorial() {
  if (getSetting('help.tutorialSeen')) return;
  openTutorial();
}
