/**
 * 문장 재학습 진행 화면(#/review/study): 취약 부분 재학습(SRS-SPK-013)에서 고른 문장을 평가형 부품(studyEval.js)으로
 * 쓰기·말하기·빈칸 중 하나로 진행하고, 완료 시 이력(content_id null, result_json.review)과 시도를 저장해 숙련도를 갱신한다.
 * (패키지 복습 일정·묶음 복습은 pkgEval.js 복습 탭, SRS-STA-006/011)
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate } from '../../core/router.js';
import { now, newId, getSetting, applyRecordingRetention } from '../../data/index.js';
import {
  getMastery, defaultSettings, ActivityClock, buildHistoryRecords, addHistory, stepBlanksFor,
} from '../../learning/index.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { mountEval } from './studyEval.js';

/** 한 번에 복습할 최대 문장 수. 남은 문장은 다음 복습에서 이어 한다. */
export const REVIEW_BATCH = 20;

/** 복습 방식 → 단계 유형(이력 method). */
const MODES = Object.freeze({ write: 'write_recite', speak: 'range_recite', blank: 'fill_blank' });

/** 화면 간 유지(메모리): 고른 방식과 복습할 문장. */
const state = {
  mode: /** @type {'write'|'speak'|'blank'} */ ('write'),
  /** @type {{ id: string, text: string }[]} */ queue: [],
  source: /** @type {'due'|'weak'} */ ('due'),
  /** 닫기·목록으로 돌아갈 주소 */ back: '#/',
};

/**
 * 문장 목록으로 복습 학습을 시작한다(취약 부분 재학습 SRS-SPK-013에서도 쓴다).
 * @param {{ id: string, text: string }[]} sentences
 * @param {'write'|'speak'|'blank'} mode
 * @param {'due'|'weak'} source
 * @param {string} [back] 닫기·목록으로 돌아갈 주소
 */
export function startSentenceStudy(sentences, mode, source, back = '#/') {
  state.queue = sentences.slice(0, REVIEW_BATCH);
  state.mode = mode;
  state.source = source;
  state.back = back;
  navigate('#/review/study');
}

/**
 * 문장 복습 진행 화면(#/review/study).
 * @param {HTMLElement} main
 * @returns {Promise<() => void>}
 */
export async function renderReviewStudy(main) {
  const sentences = state.queue;
  if (!sentences.length) { location.replace(state.back); return () => {}; }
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
        h('a', { class: 'btn primary', href: state.back, dataset: { back: '' } }, t('review.backToList')))));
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
        h('a', { class: 'icon-btn', href: state.back, dataset: { back: '' }, 'aria-label': t('study.close') }, icon('close')),
        titleEl),
      h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
    h('main', { class: 'study-main' }, evalHost, statusBox)));
  paint();
  return () => ctl?.dispose();
}
