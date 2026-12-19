/**
 * 성장 탭(하단 탭, 예전 "통계"): 내 학습 현황·레벨과 경험치·오늘의 퀘스트·이번 주 목표·칭호(보상)·배지 + 자세한 통계(stats.js).
 * 값은 모두 learning/growth.js growthSummary가 이력 요약에서 계산한다(저장값 없음).
 * 경로: #/stats(성장), #/stats/detail(자세한 통계)
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { getSetting } from '../../data/index.js';
import { loadStatSummary, studyStreak, growthSummary, loadHistoryAndContents, packageReview, reviewOptions, XP_RULES, TITLES } from '../../learning/index.js';
import { listPackages, listReading, listHighlightSets } from '../../document/index.js';
import { listVocabulary } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';

/** 배지 종류 → 선 아이콘·색(앞부분 id로 고른다). */
const BADGE_LOOK = [['first', 'sprout', 'mint'], ['streak', 'flame', 'sun'], ['hours', 'clock', 'accent'], ['finish', 'book', 'mint'], ['recite', 'recite', 'accent'],
  ['words', 'words', 'sun'], ['correct', 'check', 'mint'], ['highlight', 'highlight', 'sun'], ['quest', 'star', 'accent']];
const badgeLook = (id) => BADGE_LOOK.find(([k]) => id.startsWith(k)) || ['', 'star', 'accent'];

/**
 * 성장 / 자세한 통계 전환(두 화면 위에 같은 모양).
 * @param {'growth'|'detail'} cur
 */
export function growthSwitch(cur) {
  return h('nav', { class: 'segmented words-switch', 'aria-label': t('growth.switch') },
    [['growth', '#/stats', 'growth.tab'], ['detail', '#/stats/detail', 'growth.detail']].map(([id, href, key]) =>
      h('a', { href, dataset: { replace: '' }, 'aria-current': cur === id ? 'page' : null }, t(key))));
}

/** 암송 완료 패키지 수(라이브러리 복습 표시와 같은 기준). */
async function recitedCount() {
  const [hist, items] = await Promise.all([loadHistoryAndContents(), listPackages()]);
  const byPkg = new Map();
  for (const c of hist.contents) { if (!byPkg.has(c.package_id)) byPkg.set(c.package_id, new Set()); byPkg.get(c.package_id).add(c.id); }
  const opt = reviewOptions({
    rate: getSetting('learning.reviewRate'), earlyDays: getSetting('learning.reviewEarlyDays'),
    earlyPeriod: getSetting('learning.reviewEarlyPeriod'), lateDays: getSetting('learning.reviewLateDays'),
  });
  return items.filter((it) => packageReview(hist.history, it.pkg.id, byPkg.get(it.pkg.id) || new Set(), it.doc.sentence_count || 0, opt).done).length;
}

/**
 * @param {HTMLElement} main
 */
export async function renderGrowth(main) {
  const ticket = renderTicket();
  const body = h('div', { class: 'page stack growth-page' }, growthSwitch('growth'), h('p', { class: 'muted' }, t('growth.loading')));
  replaceChildren(main, appBar({ title: t('nav.stats'), root: true }), body);
  const [sum, reading, sets, vocab] = await Promise.all([
    loadStatSummary(), listReading().catch(() => new Map()), listHighlightSets().catch(() => []), listVocabulary().catch(() => []),
  ]);
  if (!ticket()) return;
  // 암송 완료 수는 이력 전체를 읽으므로(PRF-001) 지난 값으로 먼저 그리고, 다 세면 달라졌을 때만 다시 그린다.
  paint(lastRecited);
  recitedCount().then((n) => {
    if (n === lastRecited) return;
    lastRecited = n;
    if (ticket() && body.isConnected) paint(n);
  }, () => {});

  /** @param {number} recited */
  function paint(recited) {
  const completions = [...reading.values()].reduce((n, r) => n + (r.completions || 0), 0);
  const g = growthSummary({
    daily: sum.daily, completions, recited, vocab: vocab.length, highlightSets: sets.length,
    goalMin: Number(getSetting('learning.dailyGoalMin')) || 10, streak: studyStreak(sum.daily),
  });

  // ---------- 레벨·경험치(옅은 테마 바탕 카드) ----------
  const levelCard = h('section', { class: 'card growth-level', 'aria-labelledby': 'gr-lv' },
    h('div', { class: 'row', style: 'align-items: center; gap: 14px' },
      h('div', { class: 'lv-badge', 'aria-hidden': 'true' }, String(g.level)),
      h('div', { style: 'flex: 1; min-width: 0' },
        h('span', { class: 'lv-num' }, t('growth.level', { n: g.level })),
        h('h2', { id: 'gr-lv', class: 'lv-title' }, h('span', { class: 'visually-hidden' }, t('growth.level', { n: g.level }), ' · '), t(`growth.title.${g.title.id}`)))),
    h('div', { class: 'meter', role: 'progressbar', 'aria-label': t('growth.xpBar'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': g.pct },
      h('div', { style: `width: ${g.pct}%` })),
    h('p', { class: 'small lv-xp' }, t('growth.xpLine', { xp: g.xp, need: g.next - g.xp, next: g.level + 1 })),
    g.nextTitle ? h('p', { class: 'small lv-next' }, t('growth.nextTitle', { n: g.nextTitle.level, title: t(`growth.title.${g.nextTitle.id}`) })) : null);

  // ---------- 이번 주: 요일별 학습 시간 막대(오늘은 테마 색) ----------
  const dayNames = t('growth.weekdays').split(',');
  const todayIdx = g.week.reduce((k, d, i) => (d.future ? k : i), 0);
  const maxMin = Math.max(g.goalMin, ...g.week.map((d) => d.minutes));
  const weekCard = h('section', { class: 'card', 'aria-labelledby': 'gr-w' },
    h('div', { class: 'card-head' }, h('h2', { id: 'gr-w', class: 'section-title' }, t('growth.week')),
      h('span', { class: 'small muted' }, t('growth.weekGoal', { n: g.weekDays, goal: g.weekGoalDays }))),
    h('ol', { class: 'week-bars' }, g.week.map((d, i) => h('li', { class: (d.studied ? 'on' : '') + (i === todayIdx ? ' today' : '') + (d.future ? ' future' : ''), title: t('growth.weekMin', { n: d.minutes }) },
      h('span', { class: 'wk-col', 'aria-hidden': 'true' }, h('span', { class: 'wk-fill', style: `height: ${d.minutes ? Math.max(12, Math.round((d.minutes / maxMin) * 100)) : 0}%` })),
      h('span', { class: 'small wk-day' }, dayNames[i] || ''),
      h('span', { class: 'visually-hidden' }, d.studied ? t('growth.weekMin', { n: d.minutes }) : t('growth.weekNone'))))),
    h('div', { class: 'stat-tiles' },
      tile(t('growth.todayMin'), t('growth.minOf', { n: g.todayMinutes, goal: g.goalMin })),
      tile(t('growth.streak'), t('growth.daysN', { n: g.streak })),
      tile(t('growth.best'), t('growth.daysN', { n: g.stats.bestStreak })),
      tile(t('growth.totalMin'), fmtMinutes(g.stats.totalMinutes))));

  // ---------- 오늘의 퀘스트 ----------
  const questCard = h('section', { class: 'card', 'aria-labelledby': 'gr-q' },
    h('div', { class: 'card-head' }, h('h2', { id: 'gr-q', class: 'section-title' }, t('growth.quests')),
      h('span', { class: 'small muted' }, t('growth.questXp', { xp: XP_RULES.perQuest }))),
    h('ul', { class: 'quest-list' }, g.quests.map((q) => h('li', { class: q.done ? 'done' : '' },
      h('span', { class: 'quest-check', 'aria-hidden': 'true' }, q.done ? icon('check', 14) : null),
      h('span', { class: 'quest-name' }, t(`growth.quest.${q.id}`, { n: q.target })),
      h('span', { class: 'small quest-value' }, q.done ? t('growth.done') : `${q.value}/${q.target}`),
      null))));

  // ---------- 배지(선 아이콘 타일) ----------
  const earned = g.badges.filter((b) => b.earned).length;
  const badgeCard = h('section', { class: 'card', 'aria-labelledby': 'gr-b' },
    h('div', { class: 'card-head' }, h('h2', { id: 'gr-b', class: 'section-title' }, t('growth.badges')),
      h('span', { class: 'small muted' }, t('growth.badgeCount', { n: earned, total: g.badges.length }))),
    h('ul', { class: 'badge-grid' }, g.badges.map((b) => {
      const [, ic, tone] = badgeLook(b.id);
      return h('li', { class: 'badge' + (b.earned ? ' earned' : '') },
        h('span', { class: `badge-icon tone-${tone}`, 'aria-hidden': 'true' }, icon(ic, 20)),
        h('strong', { class: 'small' }, t(`growth.badge.${b.id}`)),
        h('span', { class: 'small muted' }, b.earned ? t('growth.earned') : `${b.value}/${b.goal}`));
    })));

  // ---------- 칭호(보상)·경험치 내역 ----------
  const rewardCard = h('section', { class: 'card', 'aria-labelledby': 'gr-r' },
    h('h2', { id: 'gr-r', class: 'section-title', style: 'margin: 0' }, t('growth.rewards')),
    h('ul', { class: 'title-list' }, TITLES.map((x) => h('li', { class: g.level >= x.level ? 'earned' : '' },
      h('span', null, t(`growth.title.${x.id}`)), h('span', { class: 'small muted' }, g.level >= x.level ? t('growth.earned') : t('growth.atLevel', { n: x.level }))))),
    h('details', { class: 'xp-detail' }, h('summary', { class: 'small' }, t('growth.xpHow')),
      h('ul', { class: 'small muted' },
        Object.entries(g.xpParts).map(([k, v]) => h('li', null, t(`growth.xp.${k}`), ` ${v} XP`)),
        h('li', null, t('growth.xpRules', XP_RULES)))));

  replaceChildren(body, growthSwitch('growth'), levelCard, weekCard, questCard, badgeCard, rewardCard);
  }
}

/** 지난번에 센 암송 완료 패키지 수(다음 방문 때 먼저 그리는 값). */
let lastRecited = 0;

function tile(label, value) {
  return h('div', { class: 'stat-tile' }, h('span', { class: 'small muted' }, label), h('strong', null, value));
}

function fmtMinutes(min) {
  return min >= 60 ? t('growth.hm', { h: Math.floor(min / 60), m: min % 60 }) : t('growth.minN', { n: min });
}
