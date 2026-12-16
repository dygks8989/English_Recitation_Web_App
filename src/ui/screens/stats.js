/**
 * 통계 탭(SRS-STA-007/008): 기간·패키지·콘텐츠·학습 방식 필터, 지표 6종(학습 횟수·학습 시간·완료율·정답률·평균 일치율·평균 발음 점수),
 * 일·주·월 단위 막대 차트와 표, 학습 결과 목록과 CSV(UTF-8 BOM) 내보내기.
 * 지표는 일별 요약(stat_daily)을 aggregateDaily로 모으고(1년치 ≤ 2초), 결과 목록은 최근 순 커서로 100세션만,
 * CSV는 조건에 맞는 원자료 전부를 읽는다.
 */
import { h, s, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import {
  loadStatSummary, loadResults, aggregateDaily, completionRate, resultRows, toCsv, presetRange, dayRange, STAT_METHODS, STAT_PRESETS,
  studyStreak,
} from '../../learning/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { growthSwitch } from './growth.js';

/** 화면 간 유지(메모리). */
const filter = {
  preset: /** @type {number|'custom'} */ (30), from: '', to: '',
  packageId: '', contentId: '', method: '',
  unit: /** @type {'day'|'week'|'month'} */ ('day'),
  metric: /** @type {'sessions'|'minutes'|'accuracy'|'avgMatch'} */ ('minutes'),
};

/** 차트에 그리는 최대 구간 수(최근 구간부터). 표에는 전부 나온다. */
const CHART_MAX = 60;
/** 결과 목록에 바로 보이는 최대 행 수(CSV는 전부). */
const LIST_MAX = 100;

const fmt = (v, unit = '') => (v == null ? '—' : `${v}${unit}`);
const methodName = (m) => t(m === 'quiz' ? 'stats.method.quiz' : m === 'word' ? 'stats.method.word' : `step.${m}`);
const localDateTime = (iso) => new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

function segmented(label, options, current, onPick) {
  const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (v) => box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === String(v))));
  box.append(...options.map((o) => h('button', { type: 'button', role: 'radio', dataset: { v: String(o.value) }, 'aria-checked': String(o.value === current), onClick: () => { paint(o.value); onPick(o.value); } }, o.label)));
  return box;
}

/**
 * 단일 계열 막대 차트(SVG). 기준선에서 시작, 막대 위 끝 4px 둥글게, 막대 사이 2px 이상, 마우스·포커스 시 값 표시.
 * @param {{ key: string, value: number | null }[]} points
 * @param {string} unitLabel
 */
function barChart(points, unitLabel) {
  const W = 640; const H = 200; const padL = 36; const padB = 22; const padT = 10;
  const vals = points.map((p) => p.value ?? 0);
  const max = Math.max(1, ...vals);
  const nice = (() => { const e = 10 ** Math.floor(Math.log10(max)); const m = max / e; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * e; })();
  const plotW = W - padL - 4; const plotH = H - padB - padT;
  const slot = plotW / Math.max(1, points.length);
  const bw = Math.max(2, Math.min(28, slot - 2));
  const y = (v) => padT + plotH - (v / nice) * plotH;
  const readout = h('p', { class: 'chart-readout small', 'aria-live': 'polite' });
  const bars = points.map((p, i) => {
    const v = p.value ?? 0;
    const x = padL + i * slot + (slot - bw) / 2;
    const top = y(v); const base = y(0); const r = Math.min(4, bw / 2, base - top);
    const d = v > 0
      ? `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + bw - r}Q${x + bw},${top} ${x + bw},${top + r}V${base}Z`
      : '';
    const label = `${p.key} · ${fmt(p.value, unitLabel)}`;
    const show = () => { readout.textContent = label; };
    return s('g', { class: 'bar', tabindex: '0', role: 'img', 'aria-label': label, onPointerenter: show, onFocus: show },
      s('rect', { x: padL + i * slot, y: padT, width: slot, height: plotH, fill: 'transparent' }),
      d ? s('path', { d, class: 'bar-fill' }) : null,
      s('title', null, label));
  });
  const ticks = [0, nice / 2, nice].map((v) => s('g', null,
    s('line', { x1: padL, x2: W - 4, y1: y(v), y2: y(v), class: 'grid' }),
    s('text', { x: padL - 6, y: y(v) + 4, 'text-anchor': 'end', class: 'axis' }, String(Math.round(v * 10) / 10))));
  const every = Math.ceil(points.length / 6);
  const labels = points.map((p, i) => (i % every === 0 || i === points.length - 1
    ? s('text', { x: padL + i * slot + slot / 2, y: H - 6, 'text-anchor': 'middle', class: 'axis' }, p.key.length > 7 ? p.key.slice(5) : p.key) : null));
  return h('figure', { class: 'chart' },
    s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bar-chart', 'aria-label': t('stats.chartLabel') }, ticks, bars, labels),
    readout);
}

/**
 * 통계 탭.
 * @param {HTMLElement} main
 */
export async function renderStats(main) {
  const body = h('div', { class: 'stack' });
  const filtersBox = h('section', { class: 'card stack stats-filters', 'aria-label': t('stats.filters') });
  /** @type {Awaited<ReturnType<typeof loadStatSummary>> | null} */
  let data = null;
  let token = 0;

  const range = () => (filter.preset === 'custom' ? dayRange(filter.from, filter.to) : presetRange(Number(filter.preset)));

  async function refresh() {
    if (!data) {
      const t0 = performance.now();
      data = await loadStatSummary();
      main.dataset.loadMs = String(Math.round(performance.now() - t0));
    }
    paintFilters();
    await paintBody();
  }

  function paintFilters() {
    const contents = data.contents.filter((c) => !filter.packageId || c.package_id === filter.packageId);
    if (filter.contentId && !contents.some((c) => c.id === filter.contentId)) filter.contentId = '';
    const select = (id, label, value, options, onPick) => h('div', { class: 'field' }, h('label', { for: id }, label),
      h('select', { id, class: 'select', onChange: (e) => onPick(e.target.value) },
        options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label))));
    replaceChildren(filtersBox,
      segmented(t('stats.period'), [...STAT_PRESETS.map((d) => ({ value: d, label: d ? t('stats.preset', { n: d }) : t('stats.presetAll') })), { value: 'custom', label: t('stats.presetCustom') }],
        filter.preset, (v) => { filter.preset = /** @type {any} */ (v); refresh(); }),
      filter.preset === 'custom' ? h('div', { class: 'cond-grid' },
        h('div', { class: 'field' }, h('label', { for: 'st-from' }, t('stats.from')), h('input', { id: 'st-from', class: 'input', type: 'date', value: filter.from, onChange: (e) => { filter.from = e.target.value; refresh(); } })),
        h('div', { class: 'field' }, h('label', { for: 'st-to' }, t('stats.to')), h('input', { id: 'st-to', class: 'input', type: 'date', value: filter.to, onChange: (e) => { filter.to = e.target.value; refresh(); } }))) : null,
      h('div', { class: 'cond-grid' },
        select('st-pkg', t('stats.package'), filter.packageId, [{ value: '', label: t('stats.all') }, ...data.packages.map((p) => ({ value: p.id, label: p.name }))],
          (v) => { filter.packageId = v; filter.contentId = ''; refresh(); }),
        select('st-content', t('stats.content'), filter.contentId, [{ value: '', label: t('stats.all') }, ...contents.map((c) => ({ value: c.id, label: c.name }))],
          (v) => { filter.contentId = v; refresh(); }),
        select('st-method', t('stats.method'), filter.method, [{ value: '', label: t('stats.all') }, ...STAT_METHODS.map((m) => ({ value: m, label: methodName(m) }))],
          (v) => { filter.method = v; refresh(); })));
  }

  async function paintBody() {
    const my = ++token;
    const contentPackage = new Map(data.contents.map((c) => [c.id, c.package_id]));
    const r = range();
    const f = { from: r.from, to: r.to, packageId: filter.packageId || null, contentId: filter.contentId || null, method: filter.method || null };
    const agg = aggregateDaily(data.daily, f, filter.unit, contentPackage);
    const keepHistory = (x) => (!f.method || x.method === f.method) && (!f.contentId || x.content_id === f.contentId)
      && (!f.packageId || contentPackage.get(x.content_id) === f.packageId);
    const withWords = !f.packageId && !f.contentId && (!f.method || f.method === 'word');
    const recent = await loadResults(r, keepHistory, withWords, LIST_MAX);
    if (my !== token) return;
    const scope = new Set(data.contents.filter((c) => (!f.packageId || c.package_id === f.packageId) && (!f.contentId || c.id === f.contentId)).map((c) => c.id));
    const comp = completionRate(data.contentSentences.filter((x) => scope.has(x.content_id)).map((x) => x.sentence_id), data.mastery, data.doneAt);
    const T = agg.total;
    const streak = studyStreak(data.daily); // 연속 학습일은 필터와 무관하게 전체 기준
    const tile = (key, value, sub) => h('div', { class: 'stat-tile', dataset: { metric: key } },
      h('span', { class: 'small muted' }, t(`stats.m.${key}`)), h('strong', null, value), sub ? h('span', { class: 'small muted' }, sub) : null);
    const tiles = h('section', { class: 'stat-tiles', 'aria-label': t('stats.summary') },
      tile('sessions', fmt(T.sessions)),
      tile('minutes', fmt(T.minutes, t('stats.minUnit'))),
      tile('completion', fmt(comp.rate, '%'), t('stats.completionSub', { done: comp.done, total: comp.total })),
      tile('accuracy', fmt(T.accuracy, '%'), T.questions ? t('stats.questionsSub', { n: T.questions }) : t('stats.accuracySub')),
      tile('avgMatch', fmt(T.avgMatch, '%'), t('stats.avgMatchSub')),
      tile('streak', t('stats.streakValue', { n: streak.days }), t('stats.streakSub', { best: streak.best })));

    const metricUnit = { sessions: t('stats.countUnit'), minutes: t('stats.minUnit'), accuracy: '%', avgMatch: '%' }[filter.metric];
    const chartPoints = agg.rows.slice(-CHART_MAX).map((row) => ({ key: row.key, value: row[filter.metric] }));
    const chartSec = h('section', { class: 'card stack', 'aria-labelledby': 'st-chart' },
      h('h2', { id: 'st-chart', class: 'section-title', style: 'margin: 0' }, t('stats.trend')),
      segmented(t('stats.unit'), ['day', 'week', 'month'].map((u) => ({ value: u, label: t(`stats.unit.${u}`) })), filter.unit, (v) => { filter.unit = /** @type {any} */ (v); paintBody(); }),
      h('div', { class: 'field' }, h('label', { for: 'st-metric' }, t('stats.metric')),
        h('select', { id: 'st-metric', class: 'select', onChange: (e) => { filter.metric = e.target.value; paintBody(); } },
          ['sessions', 'minutes', 'accuracy', 'avgMatch'].map((m) => h('option', { value: m, selected: m === filter.metric }, t(`stats.m.${m}`))))),
      agg.rows.length ? barChart(chartPoints, metricUnit) : h('p', { class: 'muted' }, t('stats.empty')),
      agg.rows.length > CHART_MAX ? h('p', { class: 'small muted' }, t('stats.chartMax', { n: CHART_MAX })) : null,
      agg.rows.length ? h('div', { class: 'table-wrap' }, h('table', { class: 'stat-table' },
        h('caption', { class: 'visually-hidden' }, t('stats.tableCaption')),
        h('thead', null, h('tr', null, [t(`stats.unit.${filter.unit}`), t('stats.m.sessions'), t('stats.m.minutes'), t('stats.m.accuracy'), t('stats.m.avgMatch')].map((x) => h('th', { scope: 'col' }, x)))),
        h('tbody', null, [...agg.rows].reverse().map((row) => h('tr', null,
          h('th', { scope: 'row' }, row.key), h('td', null, row.sessions), h('td', null, row.minutes),
          h('td', null, fmt(row.accuracy, '%')), h('td', null, fmt(row.avgMatch, '%')))))) ) : null);

    const rows = resultRows(recent).slice(0, LIST_MAX);
    const csv = async () => {
      const all = resultRows(await loadResults(r, keepHistory, withWords));
      const pkgName = new Map(data.packages.map((p) => [p.id, p.name]));
      const table = [[t('stats.col.at'), t('stats.col.package'), t('stats.col.content'), t('stats.col.method'), t('stats.col.target'), t('stats.col.seconds'), t('stats.col.score')],
        ...all.map((x) => [localDateTime(x.at), pkgName.get(contentPackage.get(x.contentId)) || '', x.contentId ? x.content : (x.method === 'word' ? t('stats.method.word') : t('review.historyName')),
          methodName(x.method), x.method === 'word' ? t('stats.wordCount', { n: x.target }) : x.target, x.seconds, x.score])];
      const blob = new Blob([toCsv(table)], { type: 'text/csv;charset=utf-8' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `learning-results-${new Date().toISOString().slice(0, 10)}.csv` });
      document.body.append(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    };
    const listSec = h('section', { class: 'card stack', 'aria-labelledby': 'st-list' },
      h('div', { class: 'row', style: 'justify-content: space-between; gap: 8px' },
        h('h2', { id: 'st-list', class: 'section-title', style: 'margin: 0' }, t('stats.results')),
        h('button', { class: 'btn small-btn', disabled: !rows.length, onClick: csv }, icon('download', 18), t('stats.csv'))),
      rows.length ? h('ul', { class: 'result-list' }, rows.map((x) => h('li', null,
        h('div', { class: 'row', style: 'justify-content: space-between; gap: 8px' },
          h('strong', null, methodName(x.method)), h('span', { class: 'small muted' }, localDateTime(x.at))),
        h('span', { class: 'small muted' }, [x.contentId ? x.content : x.method === 'word' ? t('stats.wordCount', { n: x.target }) : t('review.historyName'),
          t('stats.rowMeta', { sec: x.seconds, score: fmt(x.score) })].join(' · ')),
        x.method !== 'word' ? h('p', { class: 'small result-target', lang: 'en' }, x.target) : null)))
        : h('p', { class: 'muted', style: 'margin: 0' }, t('stats.empty')),
      rows.length >= LIST_MAX ? h('p', { class: 'small muted' }, t('stats.listMax', { n: LIST_MAX })) : null);

    replaceChildren(body, tiles, chartSec, listSec);
  }

  replaceChildren(main, appBar({ title: t('nav.stats'), root: true }), h('div', { class: 'page stack stats-page' }, growthSwitch('detail'), filtersBox, body));
  await refresh();
}
