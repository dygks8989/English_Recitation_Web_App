/**
 * 복습 탭(SRS-STA-003/005/006): 오늘의 복습(기한 경과 포함) 문장·단어, 취약 문장 목록과 바로 학습.
 * 문장 복습은 평가형 부품(studyEval.js)을 콘텐츠 없이 붙여 쓰기·말하기·빈칸 중 하나로 진행하고,
 * 완료 시 이력(content_id null, result_json.review)과 시도를 저장해 숙련도·복습일을 갱신한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate } from '../../core/router.js';
import { now, newId, getSetting, applyRecordingRetention } from '../../data/index.js';
import {
  loadReview, loadWrongByPackage, getMastery, defaultSettings, ActivityClock, buildHistoryRecords, addHistory, stepBlanksFor, MASTERY_MAX, MASTERY_DONE, startOfDay,
} from '../../learning/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { mountEval } from './studyEval.js';
import { presetDueWordStudy } from './wordStudy.js';

/** 한 번에 복습할 최대 문장 수. 남은 문장은 다음 복습에서 이어 한다. */
export const REVIEW_BATCH = 20;
/** 목록에 바로 보이는 최대 항목 수(나머지는 "외 n개"). */
const LIST_MAX = 50;

/** 복습 방식 → 단계 유형(이력 method). */
const MODES = Object.freeze({ write: 'write_recite', speak: 'range_recite', blank: 'fill_blank' });

/** 화면 간 유지(메모리): 고른 방식과 복습할 문장. */
const state = {
  mode: /** @type {'write'|'speak'|'blank'} */ ('write'),
  /** @type {{ id: string, text: string }[]} */ queue: [],
  source: /** @type {'due'|'weak'} */ ('due'),
};

/** 숙련도 표시(학습 완료 = 3 이상, STA-003). */
export function masteryBadge(m) {
  const v = m ?? 0;
  return h('span', { class: 'chip' + (v >= MASTERY_DONE ? '' : ' plain'), title: t('review.masteryTip') },
    v >= MASTERY_DONE ? '✓ ' : '', t('review.mastery', { m: v, max: MASTERY_MAX }));
}

/** 기한 경과 일수(오늘 0). */
const overdueDays = (iso, at = new Date()) => Math.max(0, Math.round((startOfDay(at).getTime() - startOfDay(iso).getTime()) / 86400000));

function segmented(label, options, current, onPick) {
  const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (v) => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === v)));
  box.append(...options.map((o) => h('button', { type: 'button', role: 'radio', dataset: { v: o.value }, 'aria-checked': String(o.value === current), onClick: () => { paint(o.value); onPick(o.value); } }, o.label)));
  return box;
}

/**
 * 문장 목록으로 복습 학습을 시작한다(취약 부분 재학습 SRS-SPK-013에서도 쓴다).
 * @param {{ id: string, text: string }[]} sentences
 * @param {'write'|'speak'|'blank'} mode
 * @param {'due'|'weak'} source
 */
export function startSentenceStudy(sentences, mode, source) {
  state.queue = sentences.slice(0, REVIEW_BATCH);
  state.mode = mode;
  state.source = source;
  navigate('#/review/study');
}

/** 복습 시작. */
function start(list, source) {
  state.queue = list.slice(0, REVIEW_BATCH).map((x) => ({ id: x.sentence.id, text: x.sentence.text }));
  state.source = source;
  navigate('#/review/study');
}

/**
 * 복습 탭.
 * @param {HTMLElement} main
 */
export async function renderReview(main) {
  const hash = location.hash;
  const data = await loadReview();
  if (location.hash !== hash) return; // 읽는 동안 다른 화면으로 옮김
  const at = new Date();

  const sentenceItem = (x, action) => h('li', { class: 'review-item' },
    h('div', { class: 'review-text' },
      h('p', { lang: 'en', class: 'review-sentence' }, x.sentence.text),
      h('div', { class: 'row small muted', style: 'gap: 8px; flex-wrap: wrap' },
        masteryBadge(x.mastery.mastery),
        h('a', { href: `#/doc/${x.document.id}/s/${x.sentence.id}` }, x.document.title),
        x.mastery.is_weak ? h('span', { class: 'chip weak' }, t('review.weakMark')) : null,
        overdueDays(x.mastery.next_review_at, at) > 0 ? h('span', null, t('review.overdue', { n: overdueDays(x.mastery.next_review_at, at) })) : null)),
    action);
  const more = (n) => (n > LIST_MAX ? h('p', { class: 'small muted' }, t('review.more', { n: n - LIST_MAX })) : null);

  const modePick = segmented(t('review.mode'), [
    { value: 'write', label: t('review.mode.write') }, { value: 'speak', label: t('review.mode.speak') }, { value: 'blank', label: t('review.mode.blank') },
  ], state.mode, (v) => { state.mode = /** @type {any} */ (v); });

  const dueSec = h('section', { class: 'card stack', 'aria-labelledby': 'rv-due' },
    h('div', { class: 'row', style: 'justify-content: space-between; gap: 8px; flex-wrap: wrap' },
      h('h2', { id: 'rv-due', class: 'section-title', style: 'margin: 0' }, t('review.dueTitle'), ' ', h('span', { class: 'muted' }, data.due.length))),
    data.due.length
      ? [
        modePick,
        h('button', { class: 'btn primary', onClick: () => start(data.due, 'due') }, icon('recite', 18),
          t('review.start', { n: Math.min(REVIEW_BATCH, data.due.length) })),
        h('ul', { class: 'review-list' }, data.due.slice(0, LIST_MAX).map((x) => sentenceItem(x, null))),
        more(data.due.length),
      ]
      : h('p', { class: 'muted', style: 'margin: 0' }, t('review.dueEmpty')));

  const weakSec = h('section', { class: 'card stack', 'aria-labelledby': 'rv-weak' },
    h('h2', { id: 'rv-weak', class: 'section-title', style: 'margin: 0' }, t('review.weakTitle'), ' ', h('span', { class: 'muted' }, data.weak.length)),
    data.weak.length
      ? [
        h('button', { class: 'btn', onClick: () => start(data.weak, 'weak') }, t('review.weakAll', { n: Math.min(REVIEW_BATCH, data.weak.length) })),
        h('ul', { class: 'review-list' }, data.weak.slice(0, LIST_MAX).map((x) => sentenceItem(x,
          h('button', { class: 'btn small-btn', onClick: () => start([x], 'weak') }, t('review.studyNow'))))),
        more(data.weak.length),
      ]
      : h('p', { class: 'muted', style: 'margin: 0' }, t('review.weakEmpty')));

  const wordSec = h('section', { class: 'card stack', 'aria-labelledby': 'rv-words' },
    h('h2', { id: 'rv-words', class: 'section-title', style: 'margin: 0' }, t('review.wordsTitle'), ' ', h('span', { class: 'muted' }, data.words.length)),
    data.words.length
      ? [
        h('div', { class: 'chip-row' }, data.words.slice(0, LIST_MAX).map((v) => h('a', { class: 'chip plain', href: `#/word/${v.id}`, lang: 'en' }, v.lemma,
          h('span', { class: 'muted', style: 'margin-left: 6px' }, `${v.mastery ?? 0}/${MASTERY_MAX}`)))),
        more(data.words.length),
        h('button', { class: 'btn primary', onClick: () => { presetDueWordStudy(); navigate('#/words/study'); } }, t('review.wordsStart', { n: data.words.length })),
      ]
      : h('p', { class: 'muted', style: 'margin: 0' }, t('review.wordsEmpty')));

  // 패키지별 복습: 패키지마다 자주 틀리는 문장을 보고·듣고·말하고·쓰며 연습(패키지 학습 화면의 복습 탭)
  // 시도 전체를 읽으므로 화면을 그린 뒤 채운다.
  const pkgCount = h('span', { class: 'muted' });
  const pkgBody = h('div', { 'aria-live': 'polite' });
  const pkgSec = h('section', { class: 'card stack', 'aria-labelledby': 'rv-pkg' },
    h('h2', { id: 'rv-pkg', class: 'section-title', style: 'margin: 0' }, t('review.pkgTitle'), ' ', pkgCount),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('review.pkgBody')),
    pkgBody);
  loadWrongByPackage().catch(() => []).then((byPkg) => {
    pkgCount.textContent = String(byPkg.length);
    replaceChildren(pkgBody, byPkg.length
      ? h('ul', { class: 'eval-hist' }, byPkg.slice(0, LIST_MAX).map((x) => h('li', null,
        h('a', { href: `#/pkg/${x.pkg.id}/learn/review` }, h('span', { class: 'eval-hist-main' }, h('strong', null, x.pkg.name)),
          h('span', { class: 'chip weak' }, t('review.pkgCount', { n: x.count }))))))
      : h('p', { class: 'muted', style: 'margin: 0' }, t('review.pkgEmpty')));
  });

  replaceChildren(main, appBar({ title: t('nav.review'), root: true }),
    h('div', { class: 'page stack review-page' },
      // 맨 위에는 오늘 할 양과 걸릴 시간만. 숙련도·취약 판정 규칙은 맨 아래 접기 영역에 둔다.
      h('p', { class: 'review-today' }, data.due.length || data.words.length
        ? t('review.today', { s: data.due.length, w: data.words.length, min: Math.max(1, Math.round((Math.min(REVIEW_BATCH, data.due.length) * 30 + data.words.length * 8) / 60)) })
        : t('review.todayNone')),
      dueSec, weakSec, wordSec, pkgSec,
      h('details', { class: 'small muted review-rules' },
        h('summary', { class: 'more-summary' }, t('review.rulesTitle')),
        h('p', null, t('review.rule')), h('p', null, t('review.weakBody')))));
}

/**
 * 문장 복습 진행 화면(#/review/study).
 * @param {HTMLElement} main
 * @returns {Promise<() => void>}
 */
export async function renderReviewStudy(main) {
  const sentences = state.queue;
  if (!sentences.length) { location.replace('#/review'); return () => {}; }
  let kind = state.mode;
  const makeStep = () => {
    const settings = { ...defaultSettings(MODES[kind]), unit: 'sentence', repeat: 1, showText: false };
    if (kind === 'blank') settings.blanks = { ...settings.blanks, seed: newId() };
    return { id: null, content_id: null, step_type: MODES[kind], settings, sentence_ids: sentences.map((s) => s.id) };
  };
  let step = makeStep();
  const content = { id: null, name: t('review.historyName') };
  const before = new Map([...(await getMastery(sentences.map((s) => s.id)))].map(([id, m]) => [id, m.mastery]));

  const clock = new ActivityClock();
  const startedAt = now();
  let peekCount = 0;
  let finished = false;
  const progressFill = h('div');
  const progressText = h('span');
  const evalHost = h('div', { class: 'eval' });
  const statusBox = h('section', { class: 'study-status', 'aria-live': 'polite' });

  const titleEl = h('h1');
  const paint = () => {
    if (!ctl) return;
    replaceChildren(titleEl, t('review.studyTitle', { mode: t(`review.mode.${kind}`) }),
      h('span', { class: 'sub' }, t(state.source === 'weak' ? 'review.weakTitle' : 'review.dueTitle')));
    const pr = ctl.progress();
    progressFill.style.width = `${Math.round((pr.pos / pr.total) * 100)}%`;
    progressText.textContent = t('study.sentencePos', { m: pr.pos, total: pr.total });
    evalHost.hidden = finished;
  };

  async function complete(attempts, recordings) {
    finished = true;
    clock.mark();
    try {
      const records = buildHistoryRecords({
        content, step, sentences, startedAt, endedAt: now(), activeSeconds: clock.activeSeconds, round: 1, peekCount, recordings, attempts,
      });
      records.forEach((r) => { r.result_json.review = state.source; });
      await addHistory(records, attempts);
      if (getSetting('learning.recordingRetention') === 'result') await applyRecordingRetention('result', 0); // SRS-STA-004
    } catch { toast(t('error.save')); }
    const after = await getMastery(sentences.map((s) => s.id)).catch(() => new Map());
    paint();
    replaceChildren(statusBox, h('div', { class: 'done-box' },
      h('strong', null, t('review.doneTitle')),
      h('ul', { class: 'review-list', style: 'text-align: left; width: 100%' }, sentences.map((s) => {
        const b = before.get(s.id) ?? 0;
        const a = after.get(s.id);
        return h('li', { class: 'review-item' },
          h('div', { class: 'review-text' }, h('p', { lang: 'en', class: 'review-sentence' }, s.text),
            h('div', { class: 'row small muted', style: 'gap: 8px' }, a ? [t('review.change', { from: b, to: a.mastery, rate: a.last_rate }), a.is_weak ? h('span', { class: 'chip weak' }, t('review.weakMark')) : null] : null)));
      })),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap; justify-content: center' },
        h('a', { class: 'btn primary', href: '#/review', dataset: { back: '' } }, t('review.backToList')))));
  }

  /** @type {ReturnType<typeof mountEval> | null} */
  let ctl = null;
  const mount = () => {
    ctl = mountEval({
      host: evalHost, kind, step, sentences, unitIndex: 0,
      blanks: kind === 'blank' ? sentences.map((x) => ({ quizId: null, ...stepBlanksFor(step, x) })) : undefined,
      onActivity: () => clock.mark(),
      onPeek: () => ++peekCount,
      onUnit: () => {},
      onState: () => paint(),
      onComplete: (attempts, recs) => { complete(attempts, recs); },
      // 마이크를 쓸 수 없으면 쓰기 복습으로 바꾼다(SRS-ERR-007).
      onFallbackWrite: () => { ctl?.dispose(); kind = 'write'; step = makeStep(); mount(); paint(); },
    });
  };
  mount();

  replaceChildren(main, h('div', { class: 'study' },
    h('header', { class: 'study-head' },
      h('div', { class: 'appbar' },
        h('a', { class: 'icon-btn', href: '#/review', dataset: { back: '' }, 'aria-label': t('study.close') }, icon('close')),
        titleEl),
      h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
    h('main', { class: 'study-main' }, evalHost, statusBox)));
  paint();
  return () => ctl?.dispose();
}
