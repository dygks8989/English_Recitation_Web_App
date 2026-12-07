/**
 * 문서 등록: 텍스트 직접 입력(SRS-DOC-001), 문서 정보(SRS-DOC-006), 저작권 고지(SRS-DOC-008).
 * 파일 등록(TXT·PDF·DOCX·HWPX)은 이후 단계에서 추가한다.
 */
import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { navigate } from '../../core/router.js';
import { registerText, structureText, suggestTitle, LIMITS } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { toast } from '../components/feedback.js';

/** @param {HTMLElement} main */
export function renderRegister(main) {
  const field = (id, key, attrs = {}) => h('div', { class: 'field' },
    h('label', { for: id }, t(key), attrs.optional ? h('span', { class: 'muted small' }, ` (${t('common.optional')})`) : null),
    h(attrs.multiline ? 'textarea' : 'input', { id, class: attrs.multiline ? 'textarea' : 'input', maxlength: attrs.max, style: attrs.multiline ? 'min-height: 96px; font-family: var(--font-ui); font-size: 15px' : null }));

  const text = h('textarea', { id: 'reg-text', class: 'textarea', maxlength: LIMITS.textMax + 1, 'aria-describedby': 'reg-count reg-hint', lang: 'en', spellcheck: 'false' });
  const count = h('span', { id: 'reg-count', class: 'small muted', 'aria-live': 'polite' });
  const preview = h('span', { class: 'small muted' });
  const title = h('input', { id: 'reg-title', class: 'input', maxlength: LIMITS.title, required: true });
  const submit = h('button', { class: 'btn primary block', type: 'submit', disabled: true }, t('register.submit'));
  const error = h('p', { class: 'small', role: 'alert', style: 'margin: 0; color: var(--err-ink)' });

  let previewTimer = null;
  function update() {
    const len = text.value.length;
    count.textContent = t('register.count', { count: len.toLocaleString(), max: LIMITS.textMax.toLocaleString() });
    count.style.color = len > LIMITS.textMax ? 'var(--err-ink)' : '';
    submit.disabled = !text.value.trim() || len > LIMITS.textMax;
    error.textContent = len > LIMITS.textMax ? t('register.err.tooLong', { max: LIMITS.textMax.toLocaleString() }) : '';
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      const s = structureText(text.value.slice(0, LIMITS.textMax));
      preview.textContent = text.value.trim() ? t('register.preview', { paragraphs: s.paragraphs.length, sentences: s.sentenceCount }) : '';
    }, 300);
  }
  text.addEventListener('input', update);

  const form = h('form', { class: 'page', novalidate: true, onSubmit: async (e) => {
    e.preventDefault();
    if (!title.value.trim()) title.value = suggestTitle(text.value);
    const val = (id) => form.querySelector('#' + id)?.value || '';
    submit.disabled = true;
    try {
      const r = await registerText({ text: text.value, title: title.value, author: val('reg-author'), category: val('reg-category'), source: val('reg-source'), description: val('reg-desc') });
      toast(t('register.done', { count: r.sentenceCount }));
      navigate(`/doc/${r.documentId}`);
    } catch (err) {
      error.textContent = err.key ? t(err.key, err.params) : t('error.save');
      submit.disabled = false;
    }
  } },
    h('div', { class: 'field' },
      h('label', { for: 'reg-text' }, t('register.text')),
      h('span', { id: 'reg-hint', class: 'small muted' }, t('register.textHint')),
      text,
      h('div', { class: 'row' }, preview, h('span', { class: 'spacer' }), count)),
    h('div', { class: 'field' },
      h('label', { for: 'reg-title' }, t('register.titleLabel')),
      h('div', { class: 'row' }, title, h('button', { type: 'button', class: 'btn', style: 'flex-shrink: 0', onClick: () => { title.value = suggestTitle(text.value); } }, t('register.titleSuggest')))),
    h('details', null,
      h('summary', { style: 'min-height: 44px; display: flex; align-items: center; cursor: pointer; font-weight: 500' }, t('register.more')),
      h('div', { style: 'display: flex; flex-direction: column; gap: 12px; padding-top: 8px' },
        field('reg-author', 'register.author', { max: LIMITS.author, optional: true }),
        field('reg-category', 'register.category', { max: LIMITS.category, optional: true }),
        field('reg-source', 'register.source', { max: LIMITS.source, optional: true }),
        field('reg-desc', 'register.description', { max: LIMITS.description, optional: true, multiline: true }))),
    h('p', { class: 'small muted', style: 'margin: 0' }, t('register.copyright')),
    error,
    submit,
  );
  main.replaceChildren(appBar({ title: t('register.title'), back: '#/' }), form);
  update();
  text.focus();
}
