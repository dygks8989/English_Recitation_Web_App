/**
 * 문장 번역 표시 공용(SRS-VWR-011·019): 뷰어 문장 번역·학습 화면 해석·번역본이 같은 규칙을 쓴다.
 * - 내 번역이 있으면 그것, 없으면 저장한 기계 번역(원문·내 사전 반영 글이 같을 때만), 그래도 없으면 새로 번역해 저장한다.
 * - 내 번역 입력·수정·삭제 대화상자, 번역본(전체 번역 추출·복사·저장) 시트.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import {
  listTranslations, pickTranslation, saveMachineTranslations, saveUserTranslation, buildTranslationText, buildPlainText,
  USER_TRANSLATION_MAX, loadDocument, structure,
} from '../../document/index.js';
import { translateSentences, TRANSLATE_MAX_TEXTS } from '../../words/index.js';
import { confirmDialog, copyText, toast, openSheet } from './feedback.js';
import { icon } from './icons.js';
import { download } from './saveFile.js';

/**
 * @typedef {{ text: string, source: 'user'|'machine', provider: string|null }} ShownTranslation
 */

/**
 * 문장들의 번역(저장본 우선). 새로 번역한 것은 저장한다.
 * @param {string} documentId
 * @param {{ id: string, text: string }[]} sentences
 * @param {string[] | undefined} categories 패키지 카테고리(내 사전 적용 범위)
 * @param {{ onPart?: (done: Map<string, ShownTranslation>) => void }} [opt] 묶음마다 알림(긴 목록)
 * @returns {Promise<{ map: Map<string, ShownTranslation>, error: string | null }>}
 */
export async function translateStored(documentId, sentences, categories, opt = {}) {
  const saved = await listTranslations(documentId).catch(() => new Map());
  const map = new Map();
  const rest = [];
  for (const s of sentences) {
    const u = pickTranslation(saved.get(s.id), s.text, null);
    if (u?.source === 'user') map.set(s.id, u); else rest.push(s);
  }
  if (map.size) opt.onPart?.(map);
  let error = null;
  for (let i = 0; i < rest.length; i += TRANSLATE_MAX_TEXTS) {
    const part = rest.slice(i, i + TRANSLATE_MAX_TEXTS);
    const r = await translateSentences(part.map((x) => x.text), categories, {
      reuse: (k, src) => pickTranslation(saved.get(part[k].id), part[k].text, src),
    }).catch(() => ({ texts: null, error: 'unavailable' }));
    if (!r.texts) { error = r.error || 'unavailable'; break; }
    const fresh = [];
    part.forEach((x, k) => {
      map.set(x.id, { text: r.texts[k], source: 'machine', provider: r.providers[k] });
      if (!r.reused[k] && r.texts[k]) fresh.push({ sentence_id: x.id, text: x.text, src: r.srcs[k], translated: r.texts[k], provider: r.providers[k] });
    });
    await saveMachineTranslations(documentId, fresh).catch(() => { /* 저장 실패해도 보여 준다 */ });
    opt.onPart?.(map);
  }
  return { map, error };
}

/**
 * 번역 출처 표시 문구.
 * @param {ShownTranslation} tr
 */
export const trSourceLabel = (tr) => (tr.source === 'user' ? t('translate.mine') : tr.provider ? t(`translate.provider.${tr.provider}`) : '');

/**
 * 내 번역 입력·수정·삭제 대화상자. 처음 값은 내 번역 → 지금 보이는 기계 번역.
 * @param {{ documentId: string, sentence: { id: string, text: string }, current?: ShownTranslation | null, title?: string }} p
 * @returns {Promise<ShownTranslation | null | undefined>} 저장한 번역(삭제면 null), 취소면 undefined
 */
export async function editUserTranslation(p) {
  const isUser = p.current?.source === 'user';
  const ta = h('textarea', { id: 'utr-text', class: 'textarea', maxlength: USER_TRANSLATION_MAX, rows: 4, lang: 'ko', placeholder: t('translate.minePh') }, p.current?.text || '');
  let removed = false;
  queueMicrotask(() => { ta.focus(); ta.select(); });
  const ok = await confirmDialog({
    title: p.title || t('translate.mineTitle'),
    content: h('div', { class: 'stack', style: 'gap: 8px' },
      h('p', { class: 'note-quote', lang: 'en' }, p.sentence.text),
      h('label', { for: 'utr-text', class: 'visually-hidden' }, t('translate.mine')), ta,
      h('span', { class: 'small muted' }, t(isUser ? 'translate.mineHintEdit' : 'translate.mineHint')),
      isUser ? h('button', { type: 'button', class: 'btn ghost danger-text', style: 'align-self: flex-start',
        onClick: (e) => { removed = true; ta.value = ''; /** @type {HTMLElement} */ (e.currentTarget).closest('.dialog')?.querySelector('.dialog-actions .btn:last-child')?.click(); } },
      icon('trash', 18), t('translate.mineDelete')) : null),
    confirmLabel: t('common.save'),
  });
  if (!ok) return undefined;
  const text = removed ? '' : ta.value;
  const rec = await saveUserTranslation(p.documentId, p.sentence.id, text);
  toast(t(rec?.user_text ? 'translate.mineSaved' : 'translate.mineRemoved'));
  if (rec?.user_text) return { text: rec.user_text, source: 'user', provider: null };
  // 지우면 저장된 기계 번역이 있으면 그것으로 돌아간다.
  const back = pickTranslation(rec || undefined, p.sentence.text, null);
  return back || null;
}

/**
 * 번역본 시트(SRS-VWR-015): 장·절 제목 + 문단, 문장은 내 번역 → 저장 기계 번역 → 영어 원문.
 * 남은 문장을 기계 번역해 채울 수 있고, 복사·텍스트 파일 저장을 한다.
 * @param {{ documentId: string, title: string, categories?: string[] }} p
 */
export async function openTranslationSheet(p) {
  const doc = await loadDocument(p.documentId);
  if (!doc) return;
  const label = structure.chapterLabel;
  let built = buildTranslationText(doc.items, await listTranslations(p.documentId), label);
  const pre = h('pre', { class: 'tr-book', lang: 'ko', tabindex: '0' });
  const stat = h('p', { class: 'small muted', role: 'status', style: 'margin: 0' });
  const paint = () => {
    pre.textContent = built.text;
    stat.textContent = t('translate.bookStat', { done: built.translated, total: built.total, pct: built.total ? Math.round((built.translated / built.total) * 100) : 0 });
    fill.disabled = built.translated >= built.total;
  };
  const fill = h('button', { class: 'btn', onClick: async () => {
    const all = doc.items.filter((it) => it.kind === 'para').flatMap((x) => x.sentences);
    const saved = await listTranslations(p.documentId);
    const todo = all.filter((s) => !pickTranslation(saved.get(s.id), s.text));
    fill.disabled = true;
    fill.textContent = t('translate.filling', { n: todo.length });
    const r = await translateStored(p.documentId, todo, p.categories, {
      onPart: (m) => { fill.textContent = t('translate.filling', { n: Math.max(0, todo.length - m.size) }); },
    });
    if (r.error) toast(t(r.error === 'quota' ? 'translate.quota' : 'translate.unavailable'), 5000);
    built = buildTranslationText(doc.items, await listTranslations(p.documentId), label);
    replaceLabel();
    paint();
  } });
  const replaceLabel = () => { replaceChildren(fill, icon('translate', 18), t('translate.fill')); };
  replaceLabel();
  paint();
  openSheet({
    title: t('translate.book'),
    sub: p.title,
    content: h('div', { class: 'stack', style: 'gap: 8px' }, stat, pre,
      h('div', { class: 'row', style: 'gap: 8px; flex-wrap: wrap' },
        h('button', { class: 'btn primary', onClick: () => copyText(built.text) }, icon('copy', 18), t('common.copy')),
        h('button', { class: 'btn', onClick: () => saveText(`${p.title}-번역본.txt`, built.text) }, icon('download', 18), t('translate.saveTxt')),
        fill)),
    closeLabel: t('common.close'),
    items: [],
  });
}

/**
 * 패키지 전체 영어 원문 복사(SRS-VWR-015).
 * @param {string} documentId
 */
export async function copyWholeText(documentId) {
  const doc = await loadDocument(documentId);
  if (doc) await copyText(buildPlainText(doc.items, structure.chapterLabel));
}

/** 텍스트 파일 내려받기. */
function saveText(name, text) {
  const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80);
  download(new File([text], safe, { type: 'text/plain;charset=utf-8' }));
  toast(t('save.downloaded'));
}
