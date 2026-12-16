/**
 * 하이라이트 탭(SRS-VWR-014): 뷰어에서 한 번에 칠한 문장들을 한 세트로 모아 보인다.
 * 날짜별·패키지별로 묶어 보고, 세트마다 원문으로 가기·복사·지우기를 한다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { renderTicket } from '../../core/router.js';
import { listHighlightSets, removeHighlightSet, listPackages } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { confirmDialog, copyText, toast } from '../components/feedback.js';

/** 묶어 보기 방식(화면을 다시 그려도 유지). */
let groupBy = /** @type {'date'|'package'} */ ('date');

const dayKey = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayLabel = (iso) => new Date(iso).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const timeLabel = (iso) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/**
 * @param {HTMLElement} main
 */
export async function renderHighlights(main) {
  const ticket = renderTicket();
  const [sets, pkgs] = await Promise.all([listHighlightSets().catch(() => []), listPackages().catch(() => [])]);
  if (!ticket()) return;
  const pkgOf = new Map(pkgs.map((x) => [x.doc.id, x]));
  const body = h('div', { class: 'hl-sets' });
  const seg = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('hls.groupBy') });
  const paintSeg = () => replaceChildren(seg, ...['date', 'package'].map((v) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(groupBy === v),
    onClick: () => { groupBy = /** @type {any} */ (v); paintSeg(); paint(); } }, t(`hls.by.${v}`))));
  paintSeg();

  function setCard(set) {
    const p = pkgOf.get(set.document_id);
    const text = set.sentences.map((s) => s.text).join(' ');
    const memos = set.sentences.filter((s) => s.note);
    return h('article', { class: `card hl-set hl-edge-${set.color}` },
      h('a', { class: 'hl-set-link', href: `#/doc/${set.document_id}/s/${set.sentences[0].id}` },
        h('p', { class: 'hl-set-text', lang: 'en' }, h('mark', { class: `hl-${set.color}` }, text)),
        memos.length ? h('ul', { class: 'hl-set-notes' }, memos.map((m) => h('li', null, icon('note', 14), m.note))) : null,
        h('span', { class: 'small muted' }, [
          groupBy === 'date' ? (p?.pkg.name || t('hls.noPackage')) : dayLabel(set.at),
          groupBy === 'date' ? timeLabel(set.at) : null,
          t('hls.count', { n: set.sentences.length }),
        ].filter(Boolean).join(' · '))),
      h('div', { class: 'hl-set-actions' },
        h('button', { class: 'icon-btn', 'aria-label': t('common.copy'), title: t('common.copy'), onClick: () => copyText(text) }, icon('copy', 20)),
        h('button', { class: 'icon-btn', 'aria-label': t('hls.remove'), title: t('hls.remove'), onClick: async () => {
          if (!await confirmDialog({ title: t('hls.remove'), body: t('hls.removeBody', { n: set.sentences.length }), confirmLabel: t('common.delete'), danger: true })) return;
          await removeHighlightSet(set).catch(() => toast(t('error.save')));
          renderHighlights(main);
        } }, icon('trash', 20))));
  }

  function paint() {
    if (!sets.length) {
      replaceChildren(body, h('div', { class: 'empty' }, h('h2', null, t('hls.empty.title')), h('p', { class: 'muted', style: 'margin: 0' }, t('hls.empty.body'))));
      return;
    }
    // 날짜별: 칠한 날(최근 순) / 패키지별: 패키지 이름 순, 안에서는 최근 순
    const groups = new Map();
    for (const s of sets) {
      const key = groupBy === 'date' ? dayKey(s.at) : s.document_id;
      if (!groups.has(key)) groups.set(key, { title: groupBy === 'date' ? dayLabel(s.at) : (pkgOf.get(s.document_id)?.pkg.name || t('hls.noPackage')), sets: [] });
      groups.get(key).sets.push(s);
    }
    const list = [...groups.values()];
    if (groupBy === 'package') list.sort((a, b) => a.title.localeCompare(b.title, 'ko'));
    replaceChildren(body, ...list.map((g, gi) => h('section', { class: 'hl-group', 'aria-labelledby': `hlg-${gi}` },
      h('h2', { id: `hlg-${gi}`, class: 'section-title' }, g.title, ' ', h('span', { class: 'muted' }, g.sets.length)),
      ...g.sets.map(setCard))));
  }

  paint();
  replaceChildren(main, appBar({ title: t('hls.title'), root: true }),
    h('div', { class: 'page stack', style: 'gap: 12px' },
      h('p', { class: 'small muted', style: 'margin: 0' }, t('hls.intro', { n: sets.length })),
      seg, body));
}
