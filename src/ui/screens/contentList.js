/**
 * 편집 모드 콘텐츠 목록(SRS-CNT-014): 유형·상태·단계 수·수정일, 새 콘텐츠·편집·복제·삭제(SRS-CNT-001/013, SRS-DAT-008),
 * 암송 콘텐츠 자동 생성(SRS-CNT-020: 한도·속도 → 미리 보기 → 완료 상태로 저장).
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate } from '../../core/router.js';
import { loadPackageText, loadDocument } from '../../document/index.js';
import {
  listContents, createContent, duplicateContent, deleteContent, planAuto, autoCompositions, autoStepCount, createAutoContents, AUTO_LIMITS,
} from '../../learning/index.js';
import { newId } from '../../data/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { openSheet, toast, confirmDialog } from '../components/feedback.js';

export const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

/**
 * @param {HTMLElement} main
 * @param {string} packageId
 */
export async function renderContentList(main, packageId) {
  const ctx = await loadPackageText(packageId);
  if (!ctx) { main.replaceChildren(appBar({ title: t('viewer.notFound'), back: '#/' })); return; }
  const rerender = () => renderContentList(main, packageId);
  const items = await listContents(packageId);

  async function create() {
    openSheet({
      title: t('content.new'),
      items: ['recitation', 'quiz'].map((type) => ({
        label: t(`content.type.${type}`), desc: t(`content.typeDesc.${type}`), icon: icon(type === 'quiz' ? 'check' : 'recite', 22),
        onSelect: async () => {
          try {
            const comp = await createContent({ packageId, type, name: t(`content.defaultName.${type}`, { n: items.length + 1 }) });
            navigate(`/content/${comp.content.id}/edit`);
          } catch (err) { toast(err.key ? t(err.key, err.params) : t('error.save')); }
        },
      })).concat([{ label: t('auto.title'), desc: t('auto.desc'), icon: icon('recite', 22), onSelect: autoBuild }]),
    });
  }

  /** 암송 콘텐츠 자동 생성(SRS-CNT-020). */
  async function autoBuild() {
    const data = await loadDocument(ctx.doc.id);
    if (!data) return;
    const opt = { bigMax: AUTO_LIMITS.bigMax, smallMax: AUTO_LIMITS.smallMax, rate: AUTO_LIMITS.rate };
    let plan = [];
    const preview = h('div', { class: 'auto-preview', 'aria-live': 'polite' });
    const paintPreview = () => {
      plan = planAuto(data.items, opt);
      const comps = autoCompositions(plan, { packageId, fallbackName: ctx.pkg.name || ctx.doc.title, batch: '', rate: opt.rate, label: () => '' });
      preview.replaceChildren(
        h('p', { class: 'small muted', style: 'margin: 0 0 6px' }, t('auto.summary', { count: plan.length, words: plan.reduce((n, p) => n + p.words, 0) })),
        h('ol', { class: 'auto-list' }, comps.map((c, i) => h('li', null,
          h('strong', null, c.content.name),
          h('span', { class: 'small muted' }, t('auto.item', { words: plan[i].words, groups: plan[i].groups.length, steps: autoStepCount(plan[i].groups.length) }))))));
    };
    const num = (key, label, min, max, step) => h('label', { class: 'field' }, h('span', { class: 'label' }, label),
      h('input', { class: 'input', type: 'number', min, max, step, value: opt[key], onChange: (e) => {
        const v = Number(e.target.value);
        opt[key] = Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : opt[key];
        e.target.value = String(opt[key]);
        paintPreview();
      } }));
    const form = h('div', { class: 'auto-form' },
      h('div', { class: 'auto-fields' },
        num('bigMax', t('auto.bigMax'), AUTO_LIMITS.bigMin, AUTO_LIMITS.bigTop, 100),
        num('smallMax', t('auto.smallMax'), AUTO_LIMITS.smallMin, AUTO_LIMITS.smallTop, 10),
        num('rate', t('auto.rate'), 0.5, 2, 0.1)),
      preview);
    paintPreview();
    const ok = await confirmDialog({ title: t('auto.title'), body: t('auto.body'), content: form, confirmLabel: t('auto.make') });
    if (!ok || !plan.length) { if (ok) toast(t('auto.empty')); return; }
    try {
      const comps = autoCompositions(plan, { packageId, fallbackName: ctx.pkg.name || ctx.doc.title, batch: newId(), rate: opt.rate, label: t });
      await createAutoContents(comps, ctx.order);
      toast(t('auto.done', { count: comps.length }));
      rerender();
    } catch (err) { toast(err.key ? t(err.key, err.params) : t('error.save')); }
  }

  function menu(it) {
    openSheet({
      title: it.content.name,
      items: [
        { label: t('content.edit'), icon: icon('edit', 20), onSelect: () => navigate(`/content/${it.content.id}/edit`) },
        { label: t('content.duplicate'), onSelect: async () => {
          try {
            await duplicateContent(it.content.id, t('content.copySuffix'), ctx.order);
            toast(t('content.duplicated'));
            rerender();
          } catch (err) { toast(err.key ? t(err.key, err.params) : t('error.save')); }
        } },
        { label: t('content.delete'), onSelect: async () => {
          const ok = await confirmDialog({ title: t('content.deleteTitle', { name: it.content.name }), body: t('content.deleteBody'), confirmLabel: t('content.delete'), danger: true });
          if (!ok) return;
          await deleteContent(it.content.id);
          toast(t('content.deleted'));
          rerender();
        } },
      ],
    });
  }

  const card = (it) => {
    const c = it.content;
    const status = c.status === 'draft' ? 'draft' : it.draft ? 'editing' : 'done';
    return h('article', { class: 'card content-card' + (status === 'draft' ? ' is-draft' : '') },
      h('a', { class: 'content-main', href: `#/content/${c.id}/edit` },
        h('span', { class: 'content-name' }, c.name),
        h('span', { class: 'row', style: 'gap: 6px; flex-wrap: wrap' },
          h('span', { class: 'chip' }, t(`content.type.${c.content_type}`)),
          h('span', { class: 'chip ' + (status === 'done' ? 'ok' : 'warn') }, t(`content.status.${status}`))),
        h('span', { class: 'muted small' }, t(c.content_type === 'quiz' ? 'content.metaQuiz' : 'content.meta', { steps: it.stepIds.length, count: it.quizCount, sentences: it.sentenceCount, date: fmtDate((it.draft || c).updated_at) }))),
      h('button', { class: 'icon-btn', 'aria-label': t('content.menu', { name: c.name }), onClick: () => menu(it) }, icon('more', 22)));
  };

  main.replaceChildren(
    appBar({
      title: t('mode.edit'), sub: ctx.doc.title, back: `#/doc/${ctx.doc.id}`,
      actions: [h('a', { class: 'btn ghost small-btn', href: `#/pkg/${packageId}/learn` }, t('mode.learn'))],
    }),
    items.length
      ? h('section', { class: 'page', 'aria-labelledby': 'cl-h' },
        h('h2', { id: 'cl-h', class: 'section-title' }, t('content.list'), ' ', h('span', { class: 'muted' }, items.length)),
        items.map(card),
        h('p', { class: 'small muted', style: 'margin: 0' }, t('content.listHint')))
      : h('div', { class: 'empty page' },
        h('h2', null, t('content.empty.title')),
        h('p', { class: 'muted', style: 'margin: 0' }, t('content.empty.body'))),
    h('button', { class: 'fab', onClick: create }, icon('plus', 20), t('content.new')),
  );
}
