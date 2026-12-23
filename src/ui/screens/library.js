/**
 * 라이브러리(홈): 학습 패키지 목록(SRS-PKG-005 카드·목록 보기, 정렬, 페이지)·검색(SRS-PKG-006)과 문서 등록·패키지 가져오기 진입.
 * 패키지별 메뉴: 학습·편집, 내보내기(PKG-011), 삭제(PKG-010).
 */
import { h, s as svg, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { getSetting, setSetting, storageStatus, listAllCategories, categoryMap, APP_VERSION } from '../../data/index.js';
import { openTranslationSheet, copyWholeText } from '../components/sentenceTr.js';
import { listPackages, queryPackages, setPackageCategories, PACKAGE_SORTS, PACKAGE_SEARCH_DEBOUNCE, translatedCounts, listReading } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { dueWordCount, packageProgress, loadHistoryAndContents, packageSummaryStats, loadStreak, packageReview, reciteRate } from '../../learning/index.js';
import { fmtDuration, reviewSettings, reviewLine } from './pkgEval.js';
import { maybeStartTour } from '../components/tutorial.js';
import { presetDueWordStudy } from './wordStudy.js';
import { openSheet, toast } from '../components/feedback.js';
import { categoryChips, openCategoryDialog } from '../components/categoryUi.js';
import { exportPackageFlow, deletePackageFlow, pickAndImport } from '../components/packageUi.js';
import { openRecitationEntry } from './recitationEntry.js';
import { startSample } from '../components/quickStart.js';
import { navigate } from '../../core/router.js';
import { runBackup, backupReminderDays } from '../components/backupUi.js';
import { installBanner } from '../components/install.js';

/** 패키지 표지 타일 색(ID 해시 → 테마·민트·노랑). */
const coverTone = (id) => ['accent', 'mint', 'sun'][[...String(id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 3];

const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

/** @param {HTMLElement} main */
export async function renderLibrary(main) {
  const hash = location.hash;
  const [items, dueWords, progress, storage, cats] = await Promise.all([listPackages(), dueWordCount().catch(() => 0), packageProgress().catch(() => new Map()),
    storageStatus().catch(() => null), listAllCategories().catch(() => [])]);
  for (const it of items) it.progress = progress.get(it.pkg.id) ?? 0;
  pkgStats = null;
  // 읽는 동안 다른 화면으로 옮겼으면 그 화면을 덮어쓰지 않는다.
  if (location.hash !== hash) return;
  // 복습(SRS-STA-006): 복습할 때가 된 패키지(이력 전체를 읽으므로 목록 요약과 함께 채운다)와 복습할 단어가 있으면 홈 위쪽에 보인다.
  reviewSlot = h('div', { 'aria-live': 'polite' });
  reviewWords = dueWords;
  paintReviewCard();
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
  // 저장 공간 경고(SRS-REL-007 ③): 할당량의 80% 이상이면 음성 캐시 정리를 제안한다.
  const storageCard = storage?.warn
    ? h('section', { class: 'page', 'aria-labelledby': 'st-h', style: 'padding-bottom: 0' },
      h('div', { class: 'card review-card backup-card', role: 'alert' },
        h('div', { class: 'stack', style: 'gap: 4px' },
          h('h2', { id: 'st-h', class: 'section-title', style: 'margin: 0' }, t('home.storageTitle')),
          h('span', { class: 'small muted' }, t('home.storageBody', { pct: Math.round(storage.ratio * 100) }))),
        h('a', { class: 'btn primary small-btn', href: '#/settings/audio' }, t('home.storageGo'))))
    : null;
  // 오늘의 학습(동기 부여): 연속 학습일·오늘 목표·이어하기. 일별 요약을 읽으므로 화면을 그린 뒤 채운다(PRF-001).
  const todayCard = items.length ? todayLearning(items) : null;
  const catMap = categoryMap(cats);
  const list = items.length ? packageList(main, items, catMap) : h('div', { class: 'empty page' },
    h('h2', null, t('library.empty.title')),
    h('p', { class: 'muted', style: 'margin: 0' }, t('library.empty.body')),
    // 첫 실행: 이 앱으로 어떻게 공부하는지 3단계로 보이고, 샘플 글로 바로 체험하게 한다.
    h('ol', { class: 'how-steps' }, [1, 2, 3].map((n) => h('li', null, h('strong', null, t(`library.how${n}`)), h('span', { class: 'small muted' }, t(`library.how${n}Sub`))))),
    h('button', { class: 'btn primary block sample-btn', onClick: async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await startSample();
        toast(t('library.sampleDone'));
        navigate(r.contentIds.length ? `/study/${r.contentIds[0]}/restart` : `/pkg/${r.packageId}/learn`);
      } catch (err) { e.currentTarget.disabled = false; toast(err.key ? t(err.key, err.params) : t('error.save')); }
    } }, icon('play', 20), t('library.sample')),
    // 최초 실행 안내(SRS-REL-007 ④): 사이트 데이터·앱 삭제 시 데이터도 삭제됨
    h('p', { class: 'small muted', style: 'margin: 8px 0 0; max-width: 420px' }, t('library.empty.notice')),
    h('div', { class: 'row', style: 'margin-top: 12px; gap: 8px; justify-content: center' },
      h('a', { class: 'btn', href: '#/register' }, icon('plus', 20), t('library.add')),
      h('button', { class: 'btn', onClick: () => importThen(main) }, icon('upload', 20), t('pkg.import'))));
  replaceChildren(main, ...[
    appBar({ title: t('library.title'), root: true, actions: [
      h('a', { class: 'icon-btn', href: '#/search', 'aria-label': t('ts.title') }, icon('search')),
      h('button', { class: 'icon-btn', 'aria-label': t('pkg.import'), onClick: () => importThen(main) }, icon('upload')),
      h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': t('nav.settings') }, icon('settings'))] }),
    storageCard,
    installBanner(),
    todayCard,
    backupCard,
    reviewSlot,
    list,
    // 앱 버전(SRS-MNT-006): 배포 반영 여부를 첫 화면에서 확인
    h('p', { class: 'small muted app-version', style: 'text-align: center; margin: 16px 0 8px' }, t('app.version', { version: APP_VERSION })),
    items.length ? h('a', { class: 'fab', href: '#/register' }, icon('plus', 20), t('library.add')) : null,
  ].filter(Boolean));  // 첫 실행 튜토리얼(한 번만, 설정 › 도움말에서 다시 보기)
  maybeStartTour('home', () => location.hash === '' || location.hash === '#/');
}

/**
 * 홈 맨 위 "오늘의 학습" 카드: 연속 학습일, 오늘 학습 시간 / 하루 목표, 가장 최근에 학습한 패키지 이어하기.
 * @param {{ pkg: any, doc: any }[]} items
 */
function todayLearning(items) {
  const goal = Math.max(1, Number(getSetting('learning.dailyGoalMin')) || 10);
  const recent = [...items].filter((x) => x.pkg.last_studied_at).sort((a, b) => b.pkg.last_studied_at.localeCompare(a.pkg.last_studied_at))[0] || null;
  const target = recent || items[0];
  const streakEl = h('strong', { class: 'streak-num' }, '–');
  const streakSub = h('strong', { class: 'today-msg' });
  const minEl = h('strong', { class: 'ring-min' }, '0');
  const goalEl = h('span', { class: 'ring-goal' }, t('home.ringGoal', { goal }));
  // 오늘 목표 진행: 원 둘레(2πr)를 stroke-dasharray로 두고 남은 만큼 dashoffset으로 가린다.
  const R = 35, C = 2 * Math.PI * R;
  const arc = svg('circle', { class: 'ring-fill', cx: '42', cy: '42', r: String(R), 'stroke-dasharray': C.toFixed(1), 'stroke-dashoffset': C.toFixed(1) });
  const ring = h('div', { class: 'goal-ring', role: 'progressbar', 'aria-label': t('home.goalLabel'), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' },
    svg('svg', { viewBox: '0 0 84 84', 'aria-hidden': 'true' }, svg('circle', { class: 'ring-track', cx: '42', cy: '42', r: String(R) }), arc),
    h('span', { class: 'ring-text' }, minEl, goalEl));
  // 이어하기: 가장 최근 활동 — 독해(뷰어, 읽던 위치) 또는 학습 콘텐츠(그 콘텐츠의 이어 하기) — 으로 바로 간다.
  const act = recent?.pkg.last_activity || (recent?.pkg.last_position ? { kind: 'read' } : null);
  const resumePath = !recent ? null
    : act?.kind === 'read' ? `/doc/${target.doc.id}${target.pkg.last_position?.sentence_id ? `/s/${target.pkg.last_position.sentence_id}` : ''}`
      : act?.content_id ? `/${act.kind === 'quiz' ? 'quiz' : 'study'}/${act.content_id}/resume`
        : `/pkg/${target.pkg.id}/learn`;
  const go = h('button', { class: 'btn primary block', onClick: () => (resumePath ? navigate(resumePath) : openRecitationEntry({ pkg: target.pkg, title: target.doc.title })) },
    icon(act?.kind === 'read' ? 'book' : 'play', 18), h('span', { class: 'go-label' }, t(!recent ? 'home.start' : act?.kind === 'read' ? 'home.resumeRead' : 'home.resume', { name: target.pkg.name })));
  const card = h('section', { class: 'page', 'aria-labelledby': 'td-h', style: 'padding-bottom: 0' },
    h('div', { class: 'card today-card' },
      h('div', { class: 'row', style: 'gap: 16px; align-items: center' },
        ring,
        h('div', { class: 'stack', style: 'flex: 1; gap: 8px; min-width: 0' },
          h('span', { class: 'streak-chip', 'aria-live': 'polite' }, icon('flame', 15), h('span', { id: 'td-h' }, t('home.streakTitle')), streakEl),
          streakSub)),
      go));
  loadStreak().then((st) => {
    const min = Math.floor(st.todaySeconds / 60);
    const pct = Math.min(100, Math.round((st.todaySeconds / 60 / goal) * 100));
    streakEl.textContent = t('home.streakDays', { n: st.days });
    minEl.textContent = t('home.ringMin', { n: min });
    arc.setAttribute('stroke-dashoffset', (C * (1 - pct / 100)).toFixed(1));
    ring.setAttribute('aria-valuenow', String(pct));
    ring.setAttribute('aria-valuetext', t('home.goalValue', { min, goal }));
    ring.classList.toggle('done', pct >= 100);
    streakSub.textContent = pct >= 100 ? t('home.goalDone') : st.studiedToday ? t('home.goalLeft', { n: Math.max(1, goal - min) }) : st.days ? t('home.keepStreak', { n: st.days + 1 }) : t('home.firstDay');
  }).catch(() => { streakEl.textContent = t('home.streakDays', { n: 0 }); });
  return card;
}

/** 홈 복습 카드 자리와 복습할 단어 수(목록 요약을 읽은 뒤 다시 그린다). */
let reviewSlot = h('div');
let reviewWords = 0;

/** 홈 복습 카드: 복습할 패키지(최대 3개 이름) + 복습할 단어. 없으면 비운다. */
function paintReviewCard() {
  const due = pkgStats ? [...pkgStats.values()].filter((x) => x.review?.due).sort((a, b) => b.review.overdue - a.review.overdue) : [];
  if (!due.length && !reviewWords) { replaceChildren(reviewSlot); return; }
  replaceChildren(reviewSlot, h('section', { class: 'page', 'aria-labelledby': 'rv-h', style: 'padding-bottom: 0' },
    h('div', { class: 'card review-card' },
      h('div', { class: 'stack', style: 'gap: 6px; flex: 1; min-width: 0' },
        h('h2', { id: 'rv-h', class: 'section-title', style: 'margin: 0' }, t('home.reviewTitle')),
        due.length ? h('span', { class: 'small' }, t('home.reviewPkgs', { n: due.length })) : null,
        due.length ? h('div', { class: 'chip-row' }, due.slice(0, 3).map((x) => h('a', { class: 'chip weak', href: `#/pkg/${x.pkgId}/learn/review` }, x.name))) : null,
        reviewWords ? h('a', { class: 'small', href: '#/words/study', onClick: () => presetDueWordStudy() }, t('home.reviewWords', { n: reviewWords })) : null),
      due.length ? h('a', { class: 'btn primary small-btn', href: `#/pkg/${due[0].pkgId}/learn/review` }, t('home.reviewGo')) : null)));
}

/** 가져오기 후 목록을 새로 그린다. */
function importThen(main) {
  pickAndImport(() => renderLibrary(main));
}

/** 패키지별 학습 요약(목록을 그릴 때마다 다시 읽는다). @type {Map<string, any> | null} */
let pkgStats = null;

/** 목록 상태(화면을 다시 그려도 검색어·필터·페이지를 유지). */
const state = { q: '', category: '', page: 1 };

/**
 * 패키지 목록 영역: 검색·분류 필터·정렬·보기·페이지 크기 + 목록 + 페이지 이동.
 * @param {HTMLElement} main
 * @param {{ pkg: any, doc: any, progress: number }[]} items
 * @param {Map<string, any>} catMap 카테고리 ID → 카테고리(SRS-PKG-015)
 */
function packageList(main, items, catMap) {
  const names = new Map([...catMap].map(([id, c]) => [id, c.name]));
  let timer = 0;
  const body = h('div', { class: 'pkg-list-body' });
  const count = h('span', { class: 'muted' });
  const status = h('p', { class: 'small muted', role: 'status', 'aria-live': 'polite', style: 'margin: 0' });
  const textLink = h('div', { class: 'pkg-textlink' });
  const search = h('input', { class: 'input', type: 'search', placeholder: t('pkg.searchPh'), 'aria-label': t('pkg.search'), value: state.q,
    onInput: () => {
      // 입력 후 300ms 디바운스(PKG-006)
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = search.value; state.page = 1; paint(); }, PACKAGE_SEARCH_DEBOUNCE);
    } });
  const select = (label, value, options, onChange) => h('label', { class: 'pkg-select' }, h('span', { class: 'visually-hidden' }, label),
    h('select', { class: 'select', 'aria-label': label, onChange: (e) => onChange(e.currentTarget.value) },
      options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l))));
  const categories = queryPackages(items, { names }).categories;
  if (state.category && !categories.includes(state.category)) state.category = '';
  const view = () => getSetting('library.view');
  const viewBtn = h('button', { class: 'icon-btn', 'aria-label': t('pkg.viewToggle'), 'aria-pressed': String(view() === 'list'), onClick: () => {
    setSetting('library.view', view() === 'list' ? 'card' : 'list');
    viewBtn.setAttribute('aria-pressed', String(view() === 'list'));
    paint();
  } }, icon('toc'));
  const tools = h('div', { class: 'pkg-tools' },
    h('div', { class: 'row', style: 'gap: 8px' }, search, viewBtn),
    h('div', { class: 'row pkg-filters' },
      categories.length ? select(t('pkg.category'), state.category, [['', t('pkg.allCategories')], ...categories.map((c) => [c, names.get(c)])], (v) => { state.category = v; state.page = 1; paint(); }) : null,
      select(t('pkg.sort'), getSetting('library.sort'), PACKAGE_SORTS.map((k) => [k, t(`pkg.sort.${k}`)]), (v) => { setSetting('library.sort', v); state.page = 1; paint(); })));
  // 패키지 학습 시간·암송률(평가 탭 기준, 문장 수로 나눔): 이력 전체를 읽으므로 목록을 그린 뒤 채운다(PRF-001).
  const statText = (id) => {
    const st = pkgStats?.get(id);
    return st?.seconds ? ` · ${t('pkg.studyTime', { time: fmtDuration(st.seconds) })}` : '';
  };
  // 카드 막대: 암송률(말하기 기준, 말하기 평가가 없으면 쓰기 × 80%) — 읽기 전에는 빈 막대 자리를 먼저 그려 카드 높이가 바뀌지 않게 한다.
  const paintRates = (el, id) => {
    const st = pkgStats?.get(id);
    el.setAttribute('aria-busy', String(!st));
    // 번역률 = 내 번역·저장된 기계 번역이 있는 문장 / 전체 문장(SRS-STA-010)
    // 독해율 = 책갈피까지 읽은 비율, 오른쪽에 완독 횟수(SRS-VWR-013)
    const bars = [
      { kind: 'read', label: t('pkg.rate.read'), rate: st?.read?.rate ?? 0, extra: st?.read?.completions ? t('pkg.completions', { n: st.read.completions }) : '' },
      { kind: 'recite', label: t('pkg.rate.recite'), rate: st ? reciteRate(st.rates.write.rate, st.rates.speak.rate, st.rates.speak.covered > 0) : 0 },
      { kind: 'translate', label: t('pkg.rate.translate'), rate: st?.translateRate ?? 0 },
    ];
    replaceChildren(el, ...bars.map((b) => h('div', { class: `pkg-rate ${b.kind}` },
      h('span', { class: 'pkg-rate-label', 'aria-hidden': 'true' }, b.label),
      h('span', { class: 'pkg-rate-track', role: 'meter', 'aria-label': b.label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(b.rate),
        'aria-valuetext': st ? `${b.rate}%${b.extra ? ` · ${b.extra}` : ''}` : t('pkg.rateLoading') },
        h('span', { class: 'pkg-rate-fill', style: `width: ${b.rate}%` })),
      h('span', { class: 'pkg-rate-value', 'aria-hidden': 'true' }, st ? `${b.rate}%` : '', b.extra ? h('span', { class: 'pkg-rate-extra' }, b.extra) : null))));
    return el;
  };
  const statLine = (id) => h('span', { dataset: { statFor: id } }, statText(id));
  // 복습(SRS-STA-006): 마지막 학습 n일 전 + 복습할 때가 되면 "복습 필요"(복습 탭으로). 목록 보기는 배지만.
  const paintReview = (el, id) => {
    const rv = pkgStats?.get(id)?.review;
    const compact = view() === 'list';
    replaceChildren(el, !rv ? null
      : [compact ? null : h('span', { class: 'small muted' }, reviewLine(rv)),
        rv.due ? h('a', { class: 'chip weak review-due', href: `#/pkg/${id}/learn/review` }, t('review.due')) : null]);
    return el;
  };
  const reviewBadge = (id) => paintReview(h('span', { class: 'pkg-review', dataset: { reviewFor: id } }), id);
  const rateBars = (id) => paintRates(h('div', { class: 'pkg-rates', dataset: { ratesFor: id } }), id);
  if (!pkgStats) {
    Promise.all([loadHistoryAndContents(), translatedCounts().catch(() => new Map()), listReading().catch(() => new Map())]).then(([hist, trCounts, readMap]) => {
      const opt = reviewSettings();
      const byPkg = new Map();
      for (const c of hist.contents) { if (!byPkg.has(c.package_id)) byPkg.set(c.package_id, new Set()); byPkg.get(c.package_id).add(c.id); }
      pkgStats = new Map(items.map((it) => [it.pkg.id, {
        ...packageSummaryStats(hist, it.pkg.id, it.doc.sentence_count || 0), pkgId: it.pkg.id, name: it.pkg.name,
        review: packageReview(hist.history, it.pkg.id, byPkg.get(it.pkg.id) || new Set(), it.doc.sentence_count || 0, opt),
        read: readMap.get(it.doc.id) || null,
        translateRate: it.doc.sentence_count ? Math.min(100, Math.round(((trCounts.get(it.doc.id) || 0) / it.doc.sentence_count) * 100)) : 0,
      }]));
      for (const el of main.querySelectorAll('[data-stat-for]')) el.textContent = statText(el.dataset.statFor);
      for (const el of main.querySelectorAll('[data-rates-for]')) paintRates(el, el.dataset.ratesFor);
      for (const el of main.querySelectorAll('[data-review-for]')) paintReview(el, el.dataset.reviewFor);
      paintReviewCard();
    }).catch(() => {});
  }
  const card = ({ pkg, doc, progress }) => {
    const list = view() === 'list';
    return h('article', { class: 'card pkg-card' + (list ? ' compact' : '') },
      h('a', { class: 'card-link', href: `#/doc/${doc.id}` },
        list ? h('span', { class: 'pkg-name' }, pkg.name) : h('span', { class: 'pkg-top' },
          // 책 표지처럼 보이는 첫 글자 타일(색은 패키지 ID로 고정)
          h('span', { class: `pkg-cover tone-${coverTone(pkg.id)}`, 'aria-hidden': 'true' }, (pkg.name.trim()[0] || '·').toUpperCase()),
          h('span', { class: 'pkg-titles' },
            h('span', { class: 'pkg-name' }, pkg.name),
            h('span', { class: 'muted small' }, t('library.meta', { count: doc.sentence_count, date: fmtDate(pkg.last_studied_at || pkg.updated_at) }),
              progress ? ` · ${t('pkg.progress', { pct: progress })}` : '', statLine(pkg.id)))),
        rateBars(pkg.id),
        list ? null : categoryChips(pkg.categories, catMap, 3)),
      reviewBadge(pkg.id),
      list ? null : h('div', { class: 'pkg-actions' },
        h('a', { class: 'btn primary small-btn', href: `#/doc/${doc.id}` }, icon('book', 18), t('library.read')),
        h('a', { class: 'btn small-btn', href: `#/pkg/${pkg.id}/summary` }, icon('summary', 18), t('sum.button')),
        h('button', { class: 'btn small-btn', 'aria-label': t('viewer.recitation'), onClick: () => openRecitationEntry({ pkg, title: doc.title }) }, icon('learn', 18), h('span', { 'aria-hidden': 'true' }, t('library.learn')))),
      h('button', { class: 'icon-btn', 'aria-label': t('pkg.menu', { name: pkg.name }), onClick: () => openSheet({
        title: pkg.name,
        items: [
          { label: t('viewer.recitation'), icon: icon('learn', 20), onSelect: () => openRecitationEntry({ pkg, title: doc.title }) },
          { label: t('translate.book'), icon: icon('translate', 20), onSelect: () => openTranslationSheet({ documentId: doc.id, title: doc.title, categories: pkg.categories || [] }) },
          { label: t('viewer.copyAll'), icon: icon('copy', 20), onSelect: () => copyWholeText(doc.id) },
          { label: t('category.set'), icon: icon('label', 20), onSelect: async () => {
            const r = await openCategoryDialog({ title: t('category.setFor', { name: pkg.name }), selected: pkg.categories || [], hint: t('category.pkgHint') });
            if (!r) return;
            await setPackageCategories(pkg.id, r.ids, r.names.join(', '));
            toast(t('category.saved'));
            renderLibrary(main);
          } },
          { label: t('pkg.export'), icon: icon('download', 20), onSelect: () => exportPackageFlow(pkg) },
          { label: t('pkg.delete'), icon: icon('trash', 20), onSelect: async () => { if (await deletePackageFlow(pkg)) renderLibrary(main); } },
        ],
      }) }, icon('more')));
  };
  // 페이지 번호 대신 이어서 불러오기: 목록 끝이 화면에 가까워지면 다음 묶음(library.pageSize개)을 붙인다.
  const pager = h('div', { class: 'pkg-more' });
  const more = () => { state.page++; paint(); };
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && pager.dataset.more === '1') more(); }, { rootMargin: '400px 0px' })
    : null;
  io?.observe(pager);
  function paint() {
    const opt = { names, q: state.q, category: state.category, sort: getSetting('library.sort'), size: getSetting('library.pageSize') };
    const first = queryPackages(items, { ...opt, page: 1 });
    state.page = Math.min(Math.max(1, state.page), first.pages);
    const r = { ...first, items: [...first.items] };
    for (let pg = 2; pg <= state.page; pg++) r.items.push(...queryPackages(items, { ...opt, page: pg }).items);
    const left = r.total - r.items.length;
    count.textContent = (state.q || state.category) ? `${r.total} / ${items.length}` : String(items.length);
    status.textContent = state.q || state.category ? t('pkg.found', { n: r.total }) : '';
    // 패키지 검색어로 전체 본문에서도 찾을 수 있게(SRS-PKG-017)
    replaceChildren(textLink, state.q.trim() ? h('a', { class: 'btn small-btn', href: `#/search/${encodeURIComponent(state.q.trim())}` }, icon('search', 16), t('ts.fromLibrary', { q: state.q.trim() })) : null);
    body.className = 'pkg-list-body' + (view() === 'list' ? ' list' : '');
    replaceChildren(body, ...(r.items.length ? r.items.map(card) : [h('p', { class: 'muted' }, t('pkg.noMatch'))]));
    pager.dataset.more = left > 0 ? '1' : '';
    // 자동으로 붙이지만, 스크롤 감지가 안 되는 환경·키보드 사용자를 위해 버튼도 둔다.
    replaceChildren(pager, left > 0 ? h('button', { class: 'btn block', onClick: more }, t('pkg.loadMore', { n: left })) : null);
  }
  paint();
  return h('section', { class: 'page', 'aria-labelledby': 'pk-h' },
    h('h2', { id: 'pk-h', class: 'section-title' }, t('library.packages'), ' ', count),
    tools, status, textLink, body, pager);
}
