/**
 * 패키지 평가·복습(학습 모드의 "평가"·"복습" 탭).
 * - 평가 탭: 패키지 학습 시간, 쓰기·말하기 암송률(패키지 암송률), 범위(문서 전체·장·절)와 단위(한 문장씩·작은 묶음씩·큰 묶음씩)를 골라
 *   전체 쓰기 암송·전체 말하기 암송 평가, 지난 평가 기록(평가마다 문장별 결과 보기).
 * - 복습 탭(SRS-STA-006/011): 복습 일정(암송 완료 패키지의 마지막 학습일·다음 복습일, packageReview.js),
 *   암송률이 기준보다 낮은 작은 묶음(묶음 하나만 쓰기·말하기 평가, #/pkg/:id/eval/:kind/g/:첫 문장 ID),
 *   자주 틀리는 문장(취약 문장 표시, SRS-STA-005)을 골라 보기 → 듣기 → 말하기 → 쓰기 순으로 연습.
 * 평가·연습은 평가형 부품(studyEval.js mountEval)을 콘텐츠 없이 붙여 쓰고, 이력은 package_id(평가는 eval_id·eval_kind)와 함께
 * addHistory로 저장해 숙련도·통계에도 반영한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate, renderTicket } from '../../core/router.js';
import { now, newId, getSetting, applyRecordingRetention } from '../../data/index.js';
import { loadPackageText, loadDocument, structure } from '../../document/index.js';
import {
  defaultSettings, ActivityClock, buildHistoryRecords, addHistory, listAttempts,
  EVAL_METHOD, EVAL_UNITS, evalGroups, compareTexts, evalSessions, wrongSentences, evalScopes, loadPackageData, packageSummaryStats,
  packageReview, reviewOptions, smallGroupScopes, groupRates, getMastery, reciteRate,
} from '../../learning/index.js';
import { getTTSProvider } from '../../audio/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/feedback.js';
import { mountEval, renderDiff } from './studyEval.js';
import { fmtDate } from './contentList.js';

/** 연습에 한 번에 넣는 최대 문장 수. */
export const PRACTICE_MAX = 20;
/** 목록에 보이는 최대 자주 틀리는 문장 수. */
const WRONG_LIST_MAX = 50;

/** 화면 간 유지: 고른 평가 범위·단위, 연습할 문장. */
const state = {
  /** @type {Record<string, { scope: string, unit: 'sentence'|'small'|'big' }>} */ evalOpt: {},
  /** @type {{ packageId: string, ids: string[] } | null} */ practice: null,
};

/** 학습 시간 표시: "1시간 5분" / "12분" / "30초". @param {number} sec */
export function fmtDuration(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  if (hh) return t('time.hm', { h: hh, m: mm });
  if (mm) return t('time.m', { m: mm });
  return t('time.s', { s });
}

/**
 * 패키지 요약 카드(학습 시간·쓰기/말하기 암송률).
 * @param {{ seconds: number, rates: ReturnType<typeof import('../../learning/index.js').packageRates> }} st
 */
export function packageStatsCard(st) {
  const rate = (kind) => h('div', { class: 'pkg-stat' },
    h('span', { class: 'small muted' }, t(`eval.rate.${kind}`)),
    h('strong', null, `${st.rates[kind].rate}%`),
    h('span', { class: 'small muted' }, t('eval.covered', { n: st.rates[kind].covered, total: st.rates[kind].total })));
  return h('section', { class: 'card pkg-stats', 'aria-label': t('eval.summary') },
    h('div', { class: 'pkg-stat' }, h('span', { class: 'small muted' }, t('eval.time')), h('strong', null, fmtDuration(st.seconds))),
    h('div', { class: 'pkg-stat' }, h('span', { class: 'small muted' }, t('eval.rate.recite')),
      h('strong', null, `${reciteRate(st.rates.write.rate, st.rates.speak.rate, st.rates.speak.covered > 0)}%`), h('span', { class: 'small muted' }, t('eval.rate.reciteHint'))),
    rate('write'), rate('speak'));
}

/**
 * 복습 설정(설정 > 학습 > 복습): 암송 완료 기준 암송률, 처음 간격·기간, 이후 간격.
 * @returns {ReturnType<typeof reviewOptions>}
 */
export function reviewSettings() {
  return reviewOptions({ rate: getSetting('learning.reviewRate'), earlyDays: getSetting('learning.reviewEarlyDays'),
    earlyPeriod: getSetting('learning.reviewEarlyPeriod'), lateDays: getSetting('learning.reviewLateDays') });
}

/** 다음 복습일 표시: "12월 20일". */
const fmtDay = (d) => d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

/**
 * 복습 상태 한 줄(라이브러리 카드·복습 탭 공용).
 * @param {ReturnType<typeof packageReview>} rv
 */
export function reviewLine(rv) {
  if (!rv.lastStudy) return t('review.never');
  const last = rv.daysSince ? t('review.daysAgo', { n: rv.daysSince }) : t('review.lastToday');
  if (!rv.done) return last;
  return rv.due ? t('review.dueLine', { last }) : t('review.nextLine', { last, date: fmtDay(rv.nextAt) });
}

/** 범위 이름. */
const scopeName = (sc) => (sc.id === 'all' ? t('eval.scopeAll') : sc.bigIndex ? t('eval.scopeBig', { n: sc.bigIndex, name: sc.label ? ` · ${sc.label}` : '' }) : sc.label || t('eval.scopeChapter'));

/**
 * 평가 탭 본문.
 * @param {{ packageId: string, data: Awaited<ReturnType<typeof loadPackageData>>, scopes: ReturnType<typeof evalScopes>, sentenceIds: string[] }} p
 */
export function evalTab(p) {
  const opt = state.evalOpt[p.packageId] ||= { scope: 'all', unit: 'sentence' };
  if (!p.scopes.some((s) => s.id === opt.scope && !s.hidden)) opt.scope = 'all';
  const sessions = evalSessions(p.data.history, p.packageId);
  const st = packageSummaryStats(p.data, p.packageId, p.sentenceIds);
  // 가장 최근 평가가 미완료(중간 저장)면 → 이어서 하기 / 처음부터(같은 범위·단위로 새 평가, 끝내면 이 카드는 사라진다)
  const open = sessions[0]?.unfinished ? sessions[0] : null;
  const scopeSel = h('select', { id: 'ev-scope', class: 'select', onChange: (e) => { opt.scope = e.target.value; } },
    p.scopes.filter((sc) => !sc.hidden).map((sc) => h('option', { value: sc.id, selected: sc.id === opt.scope },
      `${scopeName(sc)} (${t('eval.sentences', { n: sc.sentenceIds.length })})`)));
  const unitBox = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('eval.unit') },
    EVAL_UNITS.map((u) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(opt.unit === u),
      onClick: (e) => { opt.unit = /** @type {any} */ (u); e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b === e.currentTarget))); } },
    t(`eval.unit.${u}`))));
  return h('div', { class: 'eval-tab' },
    packageStatsCard(st),
    open ? h('section', { class: 'card eval-resume', style: 'display: flex; flex-direction: column; gap: 8px' },
      h('h2', { style: 'margin: 0; font-size: 16px' }, t('eval.resumeTitle')),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.resumeMeta', { kind: t(`eval.kind.${open.kind}`), scope: open.scope || t('eval.scopeAll'),
        unit: t(`eval.unit.${open.unit}`), done: open.unitsDone, total: open.units, date: fmtDate(open.at) })),
      h('div', { class: 'row', style: 'gap: 8px' },
        h('a', { class: 'btn', style: 'flex: 1', href: open.scopeId.startsWith('grp:') ? `#/pkg/${p.packageId}/eval/${open.kind}/g/${open.scopeId.slice(4)}` : `#/pkg/${p.packageId}/eval/${open.kind}`,
          onClick: () => { if (!open.scopeId.startsWith('grp:')) state.evalOpt[p.packageId] = { scope: open.scopeId, unit: /** @type {any} */ (open.unit) }; } }, t('eval.restart')),
        h('a', { class: 'btn primary', style: 'flex: 1', href: `#/pkg/${p.packageId}/eval/${open.kind}/c/${open.id}` }, t('eval.resume')))) : null,
    h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 12px' },
      h('h2', { style: 'margin: 0; font-size: 16px' }, t('eval.start')),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.intro')),
      h('div', { class: 'field' }, h('label', { for: 'ev-scope' }, t('eval.scope')), scopeSel),
      h('div', { class: 'field' }, h('span', { class: 'label' }, t('eval.unit')), unitBox,
        h('span', { class: 'small muted' }, t('eval.unitHint'))),
      h('div', { class: 'row', style: 'gap: 8px' },
        ['write', 'speak'].map((kind) => h('a', { class: 'btn primary', style: 'flex: 1', href: `#/pkg/${p.packageId}/eval/${kind}` },
          icon(kind === 'write' ? 'edit' : 'recite', 18), t(`eval.kind.${kind}`))))),
    h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px' },
      h('h2', { style: 'margin: 0; font-size: 16px' }, t('eval.history')),
      sessions.length
        ? h('ul', { class: 'eval-hist' }, sessions.map((s) => h('li', null,
          h('a', { href: `#/pkg/${p.packageId}/eval/r/${s.id}` },
            h('span', { class: 'eval-hist-main' },
              h('strong', null, t(`eval.kind.${s.kind}`)),
              h('span', { class: 'small muted' }, `${fmtDate(s.at)} · ${s.scope || t('eval.scopeAll')} · ${t('eval.sentences', { n: s.sentenceIds.length })} · ${fmtDuration(s.seconds)}`)),
            s.unfinished ? h('span', { class: 'chip weak' }, t('eval.unfinished', { done: s.unitsDone, total: s.units })) : null,
            h('span', { class: 'chip' }, `${s.score}%`)))))
        : h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.noHistory'))));
}

/** 복습할 묶음 목록에 바로 보이는 최대 수. */
const GROUP_LIST_MAX = 50;

/**
 * 복습 탭 본문: 복습 일정 → 복습할 묶음(암송률 낮은 작은 묶음) → 자주 틀리는 문장 연습.
 * @param {{ packageId: string, data: Awaited<ReturnType<typeof loadPackageData>>, sentences: { id: string, text: string }[],
 *   groups: ReturnType<typeof smallGroupScopes>, mastery: Map<string, any> }} p
 */
export function reviewTab(p) {
  const opt = reviewSettings();
  const contentIds = new Set(p.data.contents.filter((c) => c.package_id === p.packageId).map((c) => c.id));
  const rv = packageReview(p.data.history, p.packageId, contentIds, p.sentences.map((s) => s.id), opt);
  const byId = new Map(p.sentences.map((s) => [s.id, s]));

  // 1) 복습 일정
  const plan = h('section', { class: 'card review-plan' + (rv.due ? ' due' : ''), 'aria-labelledby': 'rp-h' },
    h('div', { class: 'row', style: 'gap: 8px; justify-content: space-between; align-items: center' },
      h('h2', { id: 'rp-h', style: 'margin: 0; font-size: 16px' }, t('review.planTitle')),
      rv.due ? h('span', { class: 'chip weak' }, t('review.due')) : rv.done ? h('span', { class: 'chip' }, t('review.done')) : null),
    h('p', { style: 'margin: 0' }, reviewLine(rv)),
    h('p', { class: 'small muted', style: 'margin: 0' }, rv.done
      ? t('review.planDone', { early: opt.earlyDays, period: opt.earlyPeriod, late: opt.lateDays })
      : t('review.planNotYet', { goal: opt.rate, rate: rv.rate })),
    rv.due ? h('p', { class: 'small', style: 'margin: 0' }, t('review.howTo')) : null);

  // 2) 복습할 묶음: 평가한 묶음 중 암송률이 기준보다 낮은 것(낮은 순). 모든 묶음은 접어서 문서 순으로.
  const rates = groupRates(p.data.history, p.packageId, p.groups);
  const groupItem = (g) => {
    const r = rates.get(g.id);
    const first = byId.get(g.sentenceIds[0])?.text || '';
    return h('li', { class: 'review-item group-item' },
      h('div', { class: 'review-text' },
        h('strong', { class: 'small' }, g.label, ' ', h('span', { class: 'muted' }, t('eval.sentences', { n: g.sentenceIds.length }))),
        h('span', { lang: 'en', class: 'review-sentence group-first' }, first),
        h('span', { class: 'block small muted' }, r.evaluated ? t('review.groupRates', { w: r.write, s: r.speak }) : t('review.groupNotYet'))),
      h('div', { class: 'row', style: 'gap: 6px' },
        ['write', 'speak'].map((kind) => h('a', { class: 'btn small-btn', href: `#/pkg/${p.packageId}/eval/${kind}/g/${g.sentenceIds[0]}`,
          'aria-label': `${g.label} ${t(`eval.kind.${kind}`)}` }, t(`eval.kindShort.${kind}`)))));
  };
  const low = p.groups.filter((g) => rates.get(g.id).evaluated && rates.get(g.id).rate < opt.rate)
    .sort((a, b) => rates.get(a.id).rate - rates.get(b.id).rate);
  const notYet = p.groups.filter((g) => !rates.get(g.id).evaluated).length;
  const groupsSec = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px', 'aria-labelledby': 'rg-h' },
    h('h2', { id: 'rg-h', style: 'margin: 0; font-size: 16px' }, t('review.groupsTitle'), ' ', h('span', { class: 'muted' }, low.length)),
    low.length ? h('p', { class: 'small muted', style: 'margin: 0' }, t('review.groupsIntro', { goal: opt.rate })) : null,
    low.length ? h('ul', { class: 'review-list' }, low.slice(0, GROUP_LIST_MAX).map(groupItem))
      : h('p', { class: 'small', style: 'margin: 0' }, p.groups.length - notYet ? t('review.groupsNone') : t('review.groupsNoEval')),
    notYet && notYet < p.groups.length ? h('p', { class: 'small muted', style: 'margin: 0' }, t('review.groupsNotYet', { n: notYet })) : null,
    p.groups.length ? h('details', { class: 'all-groups' },
      h('summary', { class: 'more-summary' }, t('review.allGroups', { n: p.groups.length })),
      h('ul', { class: 'review-list' }, p.groups.map(groupItem))) : null);

  // 3) 자주 틀리는 문장(취약 문장 표시) → 보기 → 듣기 → 말하기 → 쓰기 연습
  const order = new Map(p.sentences.map((s, i) => [s.id, i]));
  const list = wrongSentences(p.data.attempts, new Set(order.keys())).slice(0, WRONG_LIST_MAX);
  const picked = new Set(list.slice(0, Math.min(10, PRACTICE_MAX)).map((x) => x.id));
  const startBtn = h('button', { class: 'btn primary', onClick: () => {
    const ids = [...picked].sort((a, b) => order.get(a) - order.get(b));
    state.practice = { packageId: p.packageId, ids };
    navigate(`#/pkg/${p.packageId}/practice`);
  } });
  const paintBtn = () => { startBtn.disabled = !picked.size; startBtn.textContent = t('pkgReview.start', { n: picked.size }); };
  paintBtn();
  const wrongSec = h('section', { class: 'card', style: 'display: flex; flex-direction: column; gap: 8px', 'aria-labelledby': 'rw-h' },
    h('h2', { id: 'rw-h', style: 'margin: 0; font-size: 16px' }, t('pkgReview.title'), ' ', h('span', { class: 'muted' }, list.length)),
    list.length ? [
      h('p', { class: 'small muted', style: 'margin: 0' }, t('pkgReview.intro', { max: PRACTICE_MAX })),
      h('ul', { class: 'review-list' }, list.map((x) => h('li', { class: 'review-item wrong-item' },
        h('label', { class: 'row', style: 'gap: 10px; align-items: flex-start' },
          h('input', { type: 'checkbox', checked: picked.has(x.id), style: 'margin-top: 4px',
            onChange: (e) => {
              if (e.target.checked && picked.size >= PRACTICE_MAX) { e.target.checked = false; toast(t('pkgReview.max', { max: PRACTICE_MAX })); return; }
              if (e.target.checked) picked.add(x.id); else picked.delete(x.id);
              paintBtn();
            } }),
          h('span', { class: 'review-text' },
            h('span', { lang: 'en', class: 'review-sentence' }, byId.get(x.id)?.text),
            h('span', { class: 'block small muted' }, t('pkgReview.meta', { wrong: x.wrong, tries: x.tries, rate: x.lastRate,
              kinds: x.kinds.map((k) => t(`eval.kindShort.${k}`)).join('·') }),
            p.mastery.get(x.id)?.is_weak ? [' ', h('span', { class: 'chip weak' }, t('pkgReview.weak'))] : null)))))),
      startBtn,
    ] : h('p', { class: 'small muted', style: 'margin: 0' }, t('pkgReview.emptyHint')));

  return h('div', { class: 'eval-tab' }, plan, groupsSec, wrongSec);
}

/** 평가·연습 화면 공통 틀(닫기·제목·진행 막대). */
function studyFrame(title, sub, closeHref) {
  const progressFill = h('div');
  const progressText = h('span');
  const titleEl = h('h1', null, title, h('span', { class: 'sub' }, sub));
  const host = h('div', { class: 'eval' });
  const status = h('section', { class: 'study-status', 'aria-live': 'polite' });
  const el = h('div', { class: 'study' },
    h('header', { class: 'study-head' },
      h('div', { class: 'appbar' }, h('a', { class: 'icon-btn', href: closeHref, dataset: { back: '' }, 'aria-label': t('study.close') }, icon('close')), titleEl),
      h('div', { class: 'progress' }, h('div', { class: 'track' }, progressFill), progressText)),
    h('main', { class: 'study-main' }, host, status));
  const progress = (pos, total) => { progressFill.style.width = `${total ? Math.round((pos / total) * 100) : 0}%`; progressText.textContent = t('study.sentencePos', { m: pos, total }); };
  return { el, head: el.firstChild, host, status, titleEl, progress };
}

/** 평가·연습용 가상 단계(콘텐츠 없음). 평가는 통과 기준 0: 한 번 답하면 그 일치율이 점수가 된다. groups가 있으면 묶음 하나가 한 단위. */
function virtualStep(kind, sentenceIds, passRate, groups) {
  const settings = { ...defaultSettings(EVAL_METHOD[kind]), unit: groups ? 'bundle' : 'sentence', repeat: 1, showText: false, passRate, reevaluate: true, hints: { firstWord: false, listenOnce: false } };
  return { id: null, content_id: null, step_type: EVAL_METHOD[kind], settings, sentence_ids: sentenceIds, groups };
}

/**
 * 평가 진행(#/pkg/:id/eval/:kind, 이어 하기 #/pkg/:id/eval/:kind/c/:evalId).
 * 중간 저장: 단위를 마칠 때마다 그 단위의 이력·시도를 바로 저장한다(같은 eval_id, result_json에 전체 단위 수·범위·단위).
 * 결과를 본 채 나가면 그 단위까지 저장한다. 이어 하기는 저장된 이력에서 범위·단위를 되살려 아직 저장되지 않은 첫 단위부터 시작한다.
 * @param {HTMLElement} main
 * @param {string} packageId
 * @param {'write'|'speak'} kind
 * @param {string} [resumeId] 이어 할 평가 ID
 * @param {string} [groupScope] 묶음 하나만 평가(복습 탭의 복습할 묶음): 'grp:<첫 문장 ID>'
 */
export async function renderEvalRun(main, packageId, kind, resumeId, groupScope) {
  const current = renderTicket();
  const ctx = await loadPackageText(packageId);
  const docData = ctx && await loadDocument(ctx.doc.id);
  const prev = resumeId && ctx ? evalSessions((await loadPackageData(packageId, [])).history, packageId).find((x) => x.id === resumeId) : null;
  if (!current()) return () => {};
  const opt = prev ? { scope: prev.scopeId, unit: prev.unit } : groupScope ? { scope: groupScope, unit: 'small' } : state.evalOpt[packageId] || { scope: 'all', unit: 'sentence' };
  const isGroup = String(opt.scope).startsWith('grp:');
  const back = `#/pkg/${packageId}/learn${isGroup ? '/review' : ''}`;
  if (!ctx || !docData || !EVAL_METHOD[kind]) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back })); return () => {}; }
  // 묶음 범위는 작은 묶음 목록에서 찾는다(구조가 바뀌어 없어졌으면 문서 전체가 아니라 "문장 없음"으로 알린다).
  const scopes = isGroup ? smallGroupScopes(docData.items, structure.chapterLabel) : evalScopes(docData.items, structure.chapterLabel);
  const scope = scopes.find((s) => s.id === opt.scope) || (isGroup ? { id: opt.scope, label: '', level: 0, sentenceIds: [] } : scopes[0]);
  const sentences = scope.sentenceIds.map((id) => ctx.byId.get(id)).filter(Boolean).map((s) => ({ id: s.id, text: s.text }));
  if (!sentences.length) { replaceChildren(main, appBar({ title: t(`eval.kind.${kind}`), back }), h('div', { class: 'empty' }, h('h2', null, t('eval.noSentences')))); return () => {}; }

  const evalId = prev ? prev.id : newId();
  let curKind = kind;
  const unit = EVAL_UNITS.includes(opt.unit) ? opt.unit : 'sentence';
  // 한 문장씩도 문장 하나짜리 묶음 목록으로 다룬다(단위별 저장·이어 하기가 같은 방식으로 단위를 센다).
  const groups = evalGroups(docData.items, sentences.map((s) => s.id), unit) || sentences.map((s) => [s.id]);
  // 이어 하기: 이미 저장된 문장이 시작하는 단위는 건너뛴다(저장된 첫 연속 구간 다음부터).
  const savedIds = new Set(prev ? prev.sentenceIds : []);
  let savedUnits = prev ? Math.max(0, groups.findIndex((g) => !savedIds.has(g[0]))) : 0;
  if (prev && savedUnits === 0 && groups.every((g) => savedIds.has(g[0]))) savedUnits = groups.length;
  let step = virtualStep(curKind, sentences.map((s) => s.id), 0, groups);
  const content = { id: null, name: t('eval.historyName', { kind: t(`eval.kind.${kind}`) }) };
  const clock = new ActivityClock();
  let savedSeconds = 0;
  let startedAt = now();
  let peekCount = 0;
  const savedAttempts = new Set();
  const f = studyFrame(t(`eval.kind.${kind}`), `${ctx.doc.title} · ${scopeName(scope)}`, back);

  let writing = Promise.resolve();
  /**
   * 단위 [savedUnits, end)를 저장한다(차례대로, 한 번씩).
   * @param {number} end 저장할 마지막 단위 + 1
   * @param {any[]} attempts 세션의 시도 전체
   * @param {{ fileId: string, sentenceIds: string[] }[]} recordings
   * @param {Promise<any>} [settled] 발음 평가가 끝날 때까지 기다릴 약속
   */
  function saveUnits(end, attempts, recordings, settled = Promise.resolve()) {
    clock.mark();
    const from = savedUnits;
    if (end <= from) return writing;
    savedUnits = end;
    const unitGroups = groups.slice(from, end);
    const secs = clock.activeSeconds - savedSeconds;
    savedSeconds = clock.activeSeconds;
    const started = startedAt;
    startedAt = now();
    const kindNow = curKind;
    const stepNow = step;
    writing = writing.then(async () => {
      await settled;
      const ids = new Set(unitGroups.flat());
      const subset = sentences.filter((s) => ids.has(s.id));
      const mine = attempts.filter((a) => !savedAttempts.has(a) && ids.has(a.sentence_ids[0]));
      mine.forEach((a) => savedAttempts.add(a));
      const records = buildHistoryRecords({ content, step: { ...stepNow, groups: unitGroups }, sentences: subset, startedAt: started, endedAt: now(),
        activeSeconds: Math.max(0, secs), round: 1, peekCount, recordings: recordings.filter((r) => r.sentenceIds.some((x) => ids.has(x))), attempts: mine });
      for (const r of records) {
        r.package_id = packageId; r.eval_id = evalId; r.eval_kind = kindNow;
        r.result_json.scope = scope.id === 'all' ? '' : scopeName(scope);
        Object.assign(r.result_json, { eval_units: groups.length, eval_scope_id: scope.id, eval_unit: unit });
      }
      await addHistory(records, mine);
    }).catch(() => toast(t('error.save')));
    return writing;
  }

  async function complete(attempts, recordings) {
    f.host.hidden = true;
    await saveUnits(groups.length, attempts, recordings);
    if (getSetting('learning.recordingRetention') === 'result') await applyRecordingRetention('result', 0).catch(() => {});
    const allIds = ctx.sentences.map((s) => s.id);
    const data = await loadPackageData(packageId, allIds);
    const score = evalSessions(data.history, packageId).find((x) => x.id === evalId)?.score ?? 0;
    const st = packageSummaryStats(data, packageId, allIds);
    replaceChildren(f.status, h('div', { class: 'done-box' },
      h('strong', null, t('eval.doneTitle', { score })),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.doneRate', { kind: t(`eval.rate.${curKind}`), rate: st.rates[curKind].rate })),
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap; justify-content: center' },
        h('a', { class: 'btn', href: `#/pkg/${packageId}/eval/r/${evalId}`, dataset: { replace: '' } }, t('eval.viewResult')),
        h('a', { class: 'btn primary', href: back, dataset: { back: '' } }, t(isGroup ? 'pkgReview.backToTab' : 'eval.backToTab')))));
  }

  let ctl = null;
  let finished = false;
  const mount = () => {
    ctl = mountEval({
      host: f.host, kind: curKind, step, sentences, unitIndex: Math.min(savedUnits, groups.length - 1),
      onActivity: () => clock.mark(),
      onPeek: () => ++peekCount,
      onUnit: () => {},
      onUnitDone: (next, settled) => { saveUnits(next, ctl.session.attempts, recordingsOf(), settled); },
      onState: () => { const pr = ctl?.progress(); if (pr) f.progress(pr.pos, pr.total); },
      onComplete: (attempts, recs) => { finished = true; complete(attempts, recs); },
      onFallbackWrite: () => { ctl?.dispose(); curKind = 'write'; step = virtualStep('write', sentences.map((s) => s.id), 0, groups); mount(); },
    });
  };
  /** 지금까지의 녹음(시도의 recording_path로 모은다). */
  const recordingsOf = () => (ctl?.session.attempts || []).filter((a) => a.recording_path).map((a) => ({ fileId: a.recording_path, sentenceIds: a.sentence_ids }));
  if (savedUnits >= groups.length) { finished = true; replaceChildren(main, f.el); complete([], []); return () => {}; }
  if (prev) toast(t('eval.resumed', { done: savedUnits, total: groups.length }));
  mount();
  replaceChildren(main, f.el);
  const pr = ctl?.progress();
  if (pr) f.progress(pr.pos, pr.total);
  return () => {
    // 결과를 본 채 나가면 그 단위까지 저장한다(다음에 이어 하기는 그다음 단위부터).
    if (!finished && ctl) {
      const st = ctl.session.state;
      if (st.phase === 'result' && !st.practice) saveUnits(st.unit + 1, ctl.session.attempts, recordingsOf());
    }
    ctl?.dispose();
  };
}

/**
 * 지난 평가 결과(#/pkg/:id/eval/r/:evalId): 문장별 일치율과 입력(인식) 내용.
 * @param {HTMLElement} main
 * @param {string} packageId
 * @param {string} evalId
 */
export async function renderEvalDetail(main, packageId, evalId) {
  const current = renderTicket();
  const ctx = await loadPackageText(packageId);
  const data = ctx ? await loadPackageData(packageId, []) : { history: [] };
  const session = evalSessions(data.history, packageId).find((s) => s.id === evalId);
  const attempts = session ? (await Promise.all(session.records.map((r) => listAttempts(r.id)))).flat() : [];
  if (!current()) return;
  const back = `#/pkg/${packageId}/learn`;
  if (!session) { replaceChildren(main, appBar({ title: t('viewer.notFound'), back })); return; }
  // 단위마다 마지막 시도만("다시" = 재평가). 다시 한 횟수는 함께 표시한다.
  const sorted = attempts.filter((a) => !a.practice).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const byUnit = new Map();
  for (const a of sorted) { const k = `${a.history_id}|${a.sentence_ids.join(',')}`; byUnit.set(k, { a, tries: (byUnit.get(k)?.tries || 0) + 1 }); }
  const real = [...byUnit.values()].map((x) => Object.assign(x.a, { _tries: x.tries }));
  const order = new Map((ctx?.sentences || []).map((s, i) => [s.id, i]));
  const ctxIndex = (id) => order.get(id);
  replaceChildren(main, appBar({ title: t('eval.resultTitle', { kind: t(`eval.kind.${session.kind}`) }), sub: `${fmtDate(session.at)} · ${session.scope || t('eval.scopeAll')}`, back }),
    h('div', { class: 'page' },
      h('section', { class: 'card pkg-stats' },
        h('div', { class: 'pkg-stat' }, h('span', { class: 'small muted' }, t('eval.score')), h('strong', null, `${session.score}%`)),
        h('div', { class: 'pkg-stat' }, h('span', { class: 'small muted' }, t('eval.time')), h('strong', null, fmtDuration(session.seconds))),
        h('div', { class: 'pkg-stat' }, h('span', { class: 'small muted' }, t('eval.sentenceCount')), h('strong', null, String(session.sentenceIds.length)))),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('eval.detailHint')),
      h('ul', { class: 'review-list eval-detail' }, real.map((a) => {
        const texts = a.sentence_ids.map((id) => ctx?.byId.get(id)?.text).filter(Boolean);
        const ref = texts.join(' ') || session.records.find((r) => r.id === a.history_id)?.target_snapshot || '';
        const said = a.input_text ?? a.stt_text ?? '';
        // 틀린 곳 표시: 원문과 입력(인식)을 평가 때와 같은 규칙으로 다시 비교해 평가 결과와 같은 차이 표시를 그린다.
        const res = said ? compareTexts(texts.length ? texts : [ref], said, { speech: session.kind === 'speak',
          strict: session.kind === 'write' && !!getSetting('learning.strictWriting'), ignoreFillers: getSetting('learning.ignoreFillers') !== false }) : null;
        return h('li', { class: 'review-item' },
          h('div', { class: 'review-text' },
            h('div', { class: 'row', style: 'justify-content: space-between; gap: 8px' },
              h('span', { class: 'small muted' }, t('eval.sentRange', { a: (ctxIndex(a.sentence_ids[0]) ?? 0) + 1, b: (ctxIndex(a.sentence_ids.at(-1)) ?? 0) + 1 })),
              h('span', { class: 'row', style: 'gap: 6px' },
                a._tries > 1 ? h('span', { class: 'small muted' }, t('eval.retried', { n: a._tries - 1 })) : null,
                h('span', { class: 'chip' + (a.match_rate >= 80 ? '' : ' weak') }, `${a.match_rate}%`))),
            res ? renderDiff(res, session.kind) : h('p', { lang: 'en', class: 'review-sentence' }, ref),
            res ? null : h('p', { class: 'small muted', style: 'margin: 4px 0 0' }, t(`eval.said.${session.kind}`), ' —')));
      }))));
}

/**
 * 자주 틀리는 문장 연습(#/pkg/:id/practice): 보기 → 듣기 → 말하기 → 쓰기.
 * 보기·듣기는 문장마다 원문 음성을 들으며 넘기고, 말하기·쓰기는 평가형 부품으로 문장별 평가(통과 기준 80)를 한다.
 * @param {HTMLElement} main
 * @param {string} packageId
 */
export async function renderPractice(main, packageId) {
  const current = renderTicket();
  const ctx = await loadPackageText(packageId);
  if (!current()) return () => {};
  const back = `#/pkg/${packageId}/learn`;
  const ids = state.practice?.packageId === packageId ? state.practice.ids : [];
  const sentences = ctx ? ids.map((id) => ctx.byId.get(id)).filter(Boolean).map((s) => ({ id: s.id, text: s.text })) : [];
  if (!sentences.length) { location.replace(`#${back.slice(1)}`); return () => {}; }

  const STAGES = /** @type {const} */ (['see', 'listen', 'speak', 'write']);
  let stage = 0;
  let idx = 0;
  let ctl = null;
  let speaking = null;
  const clock = new ActivityClock();
  const f = studyFrame(t('pkgReview.title'), ctx.doc.title, back);
  const stageBar = h('ol', { class: 'practice-stages', 'aria-label': t('pkgReview.stages') });
  f.head.append(stageBar);

  const tts = () => getTTSProvider(getSetting('voice.provider'));
  const speak = (text) => {
    speaking?.cancel();
    speaking = tts()?.speak(text, { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: Number(getSetting('voice.rate')), volume: Number(getSetting('voice.volume')) }) || null;
  };
  const stop = () => { speaking?.cancel(); speaking = null; };

  function paintStages() {
    replaceChildren(stageBar, ...STAGES.map((s, i) => h('li', { class: i === stage ? 'now' : i < stage ? 'done' : '', 'aria-current': i === stage ? 'step' : null },
      i < stage ? icon('check', 14) : null, t(`pkgReview.stage.${s}`))));
  }

  /** 보기·듣기 단계: 문장마다 듣고 넘긴다. */
  function showCard() {
    const s = sentences[idx];
    const see = STAGES[stage] === 'see';
    f.progress(idx + 1, sentences.length);
    const textBox = h('p', { lang: 'en', class: 'practice-text' + (see ? '' : ' hidden-text') }, s.text);
    replaceChildren(f.host, h('div', { class: 'practice-card' },
      h('p', { class: 'small muted', style: 'margin: 0' }, t(see ? 'pkgReview.seeHint' : 'pkgReview.listenHint')),
      textBox,
      h('div', { class: 'row', style: 'gap: 8px; justify-content: center; flex-wrap: wrap' },
        h('button', { class: 'btn', onClick: () => { clock.mark(); speak(s.text); } }, icon('replay', 18), t('pkgReview.listen')),
        see ? null : h('button', { class: 'btn ghost', onClick: (e) => { textBox.classList.toggle('hidden-text'); e.currentTarget.setAttribute('aria-pressed', String(!textBox.classList.contains('hidden-text'))); } }, icon('eye', 18), t('pkgReview.peek')),
        h('button', { class: 'btn primary', onClick: () => { clock.mark(); stop(); next(); } }, t(idx + 1 < sentences.length ? 'pkgReview.next' : 'pkgReview.nextStage')))));
    speak(s.text);
  }

  function next() {
    if (idx + 1 < sentences.length) { idx++; showCard(); return; }
    stage++; idx = 0;
    paintStages();
    run();
  }

  async function finishEval(kind, attempts, recordings) {
    clock.mark();
    try {
      const step = virtualStep(kind, sentences.map((s) => s.id), 80);
      const records = buildHistoryRecords({ content: { id: null, name: t('pkgReview.historyName') }, step, sentences, startedAt, endedAt: now(), activeSeconds: clock.activeSeconds, round: 1, peekCount: 0, recordings, attempts });
      for (const r of records) { r.package_id = packageId; r.result_json.review = 'package'; }
      await addHistory(records, attempts);
      clock.reset();
    } catch { toast(t('error.save')); }
    stage++; idx = 0;
    paintStages();
    run();
  }

  let startedAt = now();
  function run() {
    ctl?.dispose(); ctl = null;
    const s = STAGES[stage];
    if (!s) {
      f.host.hidden = true;
      f.progress(sentences.length, sentences.length);
      replaceChildren(f.status, h('div', { class: 'done-box' },
        h('strong', null, t('pkgReview.done')),
        h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap; justify-content: center' },
          h('a', { class: 'btn primary', href: back, dataset: { back: '' } }, t('pkgReview.backToTab')))));
      return;
    }
    if (s === 'see' || s === 'listen') { showCard(); return; }
    startedAt = now();
    const kind = s === 'speak' ? 'speak' : 'write';
    const step = virtualStep(kind, sentences.map((x) => x.id), 80);
    ctl = mountEval({
      host: f.host, kind, step, sentences, unitIndex: 0,
      onActivity: () => clock.mark(), onPeek: () => {}, onUnit: () => {},
      onState: () => { const pr = ctl?.progress(); if (pr) f.progress(pr.pos, pr.total); },
      onComplete: (attempts, recs) => { finishEval(kind, attempts, recs); },
      // 마이크를 쓸 수 없으면 말하기를 건너뛰고 쓰기로 간다(SRS-ERR-007).
      onFallbackWrite: () => { stage = STAGES.indexOf('write'); paintStages(); run(); },
    });
    const pr = ctl.progress();
    f.progress(pr.pos, pr.total);
  }

  replaceChildren(main, f.el);
  paintStages();
  run();
  return () => { ctl?.dispose(); stop(); };
}

/** 패키지 ID로 콘텐츠·문서 문장을 읽어 탭에 쓸 자료를 만든다. */
export async function loadPackageTabs(packageId, ctx) {
  const ids = ctx.sentences.map((s) => s.id);
  const [data, docData, mastery] = await Promise.all([loadPackageData(packageId, ids), loadDocument(ctx.doc.id), getMastery(ids).catch(() => new Map())]);
  return {
    data, mastery, sentenceIds: ids,
    scopes: docData ? evalScopes(docData.items, structure.chapterLabel) : [],
    groups: docData ? smallGroupScopes(docData.items, structure.chapterLabel) : [],
  };
}

