/**
 * 학습 모드 콘텐츠 선택(SRS-CNT-015): 완료 콘텐츠만 암송/퀴즈 탭으로 보여 준다.
 * 콘텐츠를 고르면 단계(또는 문항 구성) 목록과 "이어하기"(진행 기록이 있을 때)·"처음부터"를 표시한다(SRS-LRN-010).
 * 평가 탭(패키지 전체 쓰기·말하기 암송, 암송률·학습 시간·지난 평가)과 복습 탭(복습 일정·복습할 묶음·자주 틀리는 문장)은 pkgEval.js.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { loadPackageText } from '../../document/index.js';
import { listContents, loadComposition, loadWeakSpots, contentProgress } from '../../learning/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { stepName, targetLabel } from '../components/steps.js';
import { fmtDate } from './contentList.js';
import { evalTab, reviewTab, loadPackageTabs, packageStatsCard } from './pkgEval.js';
import { packageSummaryStats } from '../../learning/index.js';
import { maybeStartTour } from '../components/tutorial.js';

const TABS = ['recitation', 'quiz', 'eval', 'review'];

/** 문항 구성 요약. 예: "빈칸 채우기 4 · 받아쓰기 3" */
const quizMix = (qs) => {
  const m = new Map();
  for (const q of qs) m.set(q.quiz_type, (m.get(q.quiz_type) || 0) + 1);
  return [...m].map(([k, n]) => `${t(`quiz.type.${k}`)} ${n}`).join(' · ');
};

/** 마지막 탭 기억(화면 간). */
let lastTab = 'recitation';

/**
 * @param {HTMLElement} main
 * @param {string} packageId
 * @param {string} [initialTab] 주소로 연 탭(#/pkg/:id/learn/:tab)
 */
export async function renderLearnList(main, packageId, initialTab) {
  if (TABS.includes(initialTab)) lastTab = initialTab;
  // 여러 번 읽은 뒤 그리므로, 그 사이 다른 화면으로 갔으면 그리지 않는다(늦게 끝난 목록이 학습 화면을 덮지 않게).
  const alive = renderTicket();
  const ctx = await loadPackageText(packageId);
  if (!ctx) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back: '#/' })); return; }
  const done = (await listContents(packageId)).filter((x) => x.content.status === 'done');
  const comps = new Map();
  for (const x of done) comps.set(x.content.id, await loadComposition(x.content.id));
  // 취약 부분 재학습(SRS-SPK-013): 말하기 결과에 재학습할 문장이 있는 콘텐츠
  const weak = new Map();
  for (const x of done) if (x.content.content_type === 'recitation') weak.set(x.content.id, (await loadWeakSpots(x.content.id).catch(() => [])).length);
  const extra = await loadPackageTabs(packageId, ctx);
  if (!alive()) return;
  const byType = (type) => done.filter((x) => x.content.content_type === type)
    .sort((a, b) => (b.content.progress?.updated_at || '').localeCompare(a.content.progress?.updated_at || '') || b.content.updated_at.localeCompare(a.content.updated_at));

  let tab = lastTab;
  /** @type {string | null} 펼친 콘텐츠 */
  let open = byType(tab)[0]?.content.id ?? null;
  const body = h('div', { class: 'page', role: 'tabpanel', id: 'll-panel' });
  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': t('mode.learn') });

  function card(x) {
    const c = x.content;
    const comp = comps.get(c.id);
    const steps = comp?.steps || [];
    const p = c.progress;
    const doneIds = new Set(p?.done_step_ids || []);
    const doneCount = steps.filter((s) => doneIds.has(s.id)).length;
    const pr = contentProgress(steps, p); // 문장 순환 중인 칸까지 비율로 반영
    const isOpen = open === c.id;
    const quizzes = comp?.quizzes || [];
    const meta = c.content_type === 'quiz'
      ? t('learn.metaQuiz', { count: quizzes.length, date: p ? fmtDate(p.updated_at) : t('learn.never') })
      : t('learn.meta', { steps: steps.length, sentences: x.sentenceCount, date: p ? fmtDate(p.updated_at) : t('learn.never') });
    const resumeAt = p ? Math.min(p.step_index, steps.length - 1) + 1 : 0;
    return h('article', { class: 'card learn-card' + (isOpen ? ' open' : '') },
      h('button', { class: 'learn-head', 'aria-expanded': String(isOpen), onClick: () => { open = isOpen ? null : c.id; paint(); } },
        h('span', { class: 'learn-title' }, h('span', { class: 'content-name' }, c.name), h('span', { class: 'muted small' }, meta)),
        c.content_type === 'recitation' ? h('span', { class: 'chip' + (pr.done ? '' : ' plain') }, t('learn.progress', { done: doneCount, total: steps.length, pct: pr.pct }))
          : p?.last_score != null ? h('span', { class: 'chip' }, t('learn.lastScore', { rate: p.last_score })) : null),
      isOpen && c.content_type === 'recitation' ? [
        h('ol', { class: 'learn-steps' }, steps.map((s, i) => h('li', { class: doneIds.has(s.id) ? 'done' : '' },
          h('a', { href: `#/study/${c.id}/${i + 1}` },
            h('span', { class: 'dot', 'aria-hidden': 'true' }, doneIds.has(s.id) ? icon('check', 14) : i + 1),
            h('span', null, stepName(s), ' · ', h('span', { class: 'muted nowrap' }, targetLabel(s.sentence_ids, ctx.order))),
            doneIds.has(s.id) ? h('span', { class: 'visually-hidden' }, t('learn.stepDone')) : null)))),
        h('div', { class: 'row', style: 'gap: 8px' },
          p ? h('a', { class: 'btn primary', style: 'flex: 1', href: `#/study/${c.id}/resume` }, t('learn.resume', { n: resumeAt })) : null,
          h('a', { class: 'btn' + (p ? '' : ' primary'), style: 'flex: 1', href: `#/study/${c.id}/restart` }, t('learn.restart'))),
        weak.get(c.id) ? h('a', { class: 'btn', href: `#/weak/${c.id}` }, t('learn.weak', { n: weak.get(c.id) })) : null,
      ] : null,
      isOpen && c.content_type === 'quiz' ? [
        h('p', { class: 'small muted', style: 'margin: 0' }, quizMix(quizzes)),
        h('div', { class: 'row', style: 'gap: 8px' },
          p && !p.done && p.quiz_index > 0 ? h('a', { class: 'btn primary', style: 'flex: 1', href: `#/quiz/${c.id}/resume` }, t('learn.resumeQuiz', { n: p.quiz_index + 1 })) : null,
          h('a', { class: 'btn' + (p && !p.done && p.quiz_index > 0 ? '' : ' primary'), style: 'flex: 1', href: `#/quiz/${c.id}/restart` }, t('learn.restart'))),
      ] : null);
  }

  function paint() {
    lastTab = tab;
    replaceChildren(tabs, ...TABS.map((type) => h('button', {
      role: 'tab', 'aria-selected': String(tab === type), 'aria-controls': 'll-panel',
      onClick: () => { tab = type; open = byType(type)[0]?.content.id ?? null; paint(); },
    }, type === 'eval' || type === 'review' ? t(`learn.tab.${type}`) : [t(`content.type.${type}`), ' ', byType(type).length])));
    if (tab === 'eval') { replaceChildren(body, evalTab({ packageId, ...extra })); return; }
    if (tab === 'review') { replaceChildren(body, reviewTab({ packageId, data: extra.data, sentences: ctx.sentences, groups: extra.groups, mastery: extra.mastery })); return; }
    const list = byType(tab);
    replaceChildren(body, tab === 'recitation' ? packageStatsCard(packageSummaryStats(extra.data, packageId, extra.sentenceIds)) : null,
      ...(list.length ? list.map(card) : [h('div', { class: 'empty' },
        h('h2', null, t('learn.empty')),
        h('a', { class: 'btn', href: `#/pkg/${packageId}/edit` }, t('learn.goEdit')))]));
  }

  replaceChildren(main, appBar({ title: t('mode.learn'), sub: ctx.doc.title, back: `#/doc/${ctx.doc.id}`,
      actions: [h('a', { class: 'btn ghost small-btn', href: `#/pkg/${packageId}/edit` }, t('mode.edit'))] }),
    tabs, body);
  paint();
  maybeStartTour('learn', alive);
}
