/**
 * 단어장 공통 UI: 사전 팝업의 즐겨찾기 버튼(SRS-WBK-001/002), 직접 등록(SRS-ITF-014 ③),
 * 레이블 편집 대화상자(SRS-WBK-005/006), 레이블 지정 시트(SRS-WBK-008).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { findVocab, addFavorite, updateVocab, removeFavorites, saveLabel, listLabels, setLabelFor, LABEL_COLORS, VOCAB_LIMITS, POS_KEYS } from '../../words/index.js';
import { senseEditor } from './senseEditor.js';
import { icon } from './icons.js';
import { toast, confirmDialog, openSheet } from './feedback.js';

/**
 * 사전 결과 → 단어장 등록 내용. 결과가 없거나 실패면 null.
 * 내장 사전 뜻(한국어)을 기본으로 하고, 온라인 예문은 같은 품사의 첫 뜻에 최대 3개 붙인다.
 * @param {any} res lookupWord / lookupPhrase 결과
 */
export function favoritePayload(res) {
  if (res.type === 'word') {
    if (res.status !== 'ok') return null;
    const e = res.entry, o = res.online;
    let senses = e ? e.senses.filter((s) => s.ko) : (o?.senses || []);
    if (e && o) {
      const used = new Set();
      senses = senses.map((s) => {
        if (used.has(s.pos)) return s;
        used.add(s.pos);
        const ex = o.senses.filter((x) => x.pos === s.pos).flatMap((x) => x.examples).slice(0, 3);
        return ex.length ? { ...s, examples: ex } : s;
      });
    }
    const term = e?.term || res.lemma;
    return { term, display: term, kind: 'word', senses, phonetic: res.phonetic || '' };
  }
  if (res.idiom) return { term: res.idiom.term, display: res.idiom.term, kind: 'idiom', senses: res.idiom.senses.filter((s) => s.ko), phonetic: '' };
  return { term: res.query, display: res.query, kind: 'phrase', senses: [{ pos: 'phrase', ko: res.literal?.text || '', en: '', examples: [] }], phonetic: '' };
}

/** @typedef {{ text: string, sentenceId?: string|null, documentId?: string|null } | null} VocabContext */

/**
 * 즐겨찾기(☆/★) 버튼. 이미 등록된 단어에서 새 문장을 보고 있으면 "이 문장 추가"를 고를 수 있다.
 * @param {any} res 사전 결과
 * @param {VocabContext} context
 */
export function favoriteButton(res, context) {
  const payload = favoritePayload(res);
  if (!payload) return null;
  const btn = h('button', { class: 'icon-btn fav-btn', 'aria-pressed': 'false', 'aria-label': t('wbk.add'), disabled: true });
  /** @type {any} */
  let saved = null;
  const ctxSaved = () => !!(saved && context?.text && saved.contexts.some((c) => (context.sentenceId ? c.sentence_id === context.sentenceId : c.sentence_snapshot === context.text)));
  const paint = () => {
    btn.disabled = false;
    btn.setAttribute('aria-pressed', String(!!saved));
    btn.setAttribute('aria-label', t(saved ? 'wbk.saved' : 'wbk.add'));
    btn.classList.toggle('on', !!saved);
    replaceChildren(btn, icon(saved ? 'starFill' : 'star', 22));
  };
  const refresh = async () => { saved = await findVocab(payload.term); paint(); };
  const add = async () => {
    const r = await addFavorite({ ...payload, context });
    toast(t(r.created ? 'wbk.added' : r.contextAdded ? 'wbk.contextAdded' : r.contextFull ? 'wbk.contextFull' : 'wbk.already', { term: payload.display, max: VOCAB_LIMITS.contexts }));
    await refresh();
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: t('wbk.removeTitle', { term: saved.display }), body: t('wbk.removeBody'), confirmLabel: t('wbk.remove'), danger: true });
    if (!ok) return;
    await removeFavorites([saved.id]);
    toast(t('wbk.removed', { term: saved.display }));
    await refresh();
  };
  btn.addEventListener('click', async () => {
    try {
      if (!saved) await add();
      else if (context?.text && !ctxSaved()) {
        openSheet({ title: saved.display, items: [
          { label: t('wbk.addContext'), icon: icon('plus', 20), onSelect: () => add() },
          { label: t('wbk.remove'), icon: icon('close', 20), onSelect: () => remove() },
        ] });
      } else await remove();
    } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); }
  });
  refresh().catch(() => paint());
  return btn;
}

/** 필드 하나(라벨 + 입력). */
function field(id, label, control, hint) {
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hint ? h('span', { class: 'small muted' }, hint) : null);
}

/** 품사 선택 상자. */
export function posSelect(id, value) {
  return h('select', { id, class: 'select' }, POS_KEYS.map((p) => h('option', { value: p, selected: p === value }, t(`dict.pos.${p}`))));
}

/**
 * 직접 등록(SRS-ITF-014 ③): 사전에 없거나 검색에 실패한 단어를 뜻·품사·메모로 등록한다.
 * @param {string} term
 * @param {VocabContext} [context]
 * @returns {Promise<any | null>} 등록한 단어
 */
export async function openManualEntry(term, context = null) {
  const word = h('input', { id: 'me-term', class: 'input', lang: 'en', value: term, maxlength: 100, required: true });
  const rows = [{ pos: 'noun', ko: '', en: '', examples: [], mine: true }];
  const editor = senseEditor({ rows, maxLength: VOCAB_LIMITS.meaning, idPrefix: 'me' });
  const memo = h('textarea', { id: 'me-memo', class: 'textarea', maxlength: VOCAB_LIMITS.memo, style: 'min-height: 72px; font-family: var(--font-ui); font-size: 15px' });
  const content = h('div', { class: 'stack' },
    field('me-term', t('wbk.term'), word),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('wbk.meanings')), editor.el),
    field('me-memo', t('wbk.memo'), memo, t('wbk.memoHint', { max: VOCAB_LIMITS.memo })));
  const ok = await confirmDialog({ title: t('wbk.manualTitle'), content, confirmLabel: t('wbk.addShort'), pinTop: true,
    onConfirm: () => {
      if (!word.value.trim()) { word.focus(); toast(t('wbk.err.term')); return false; }
      if (!rows.some((r) => r.ko.trim())) { editor.focusFirstEmpty(); toast(t('wbk.err.meaning')); return false; }
      return true;
    } });
  if (!ok) return null;
  try {
    const r = await addFavorite({ term: word.value, display: word.value.trim(), kind: word.value.trim().includes(' ') ? 'phrase' : 'word', source: 'manual',
      senses: rows, memo: memo.value, context });
    toast(t(r.created ? 'wbk.added' : 'wbk.already', { term: r.vocab.display }));
    return r.vocab;
  } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); return null; }
}

/**
 * 사전 팝업의 "뜻 추가": 내 사전에 등록하지 않고 이 단어의 뜻을 더하거나 고친다(단어장에 저장).
 * 단어장에 있으면 그 뜻 목록을, 없으면 사전 뜻을 펼쳐 놓고 빈 줄 하나를 더해 연다. 저장하면 단어장에 없던 단어는 등록된다.
 * @param {any} res 사전 결과
 * @param {VocabContext} context
 * @returns {Promise<any | null>} 저장한 단어
 */
export async function openMeaningEditor(res, context) {
  const payload = favoritePayload(res);
  if (!payload) return null;
  const saved = await findVocab(payload.term);
  const rows = (saved ? saved.senses : payload.senses).map((x) => ({ ...x, examples: [...(x.examples || [])] }));
  rows.push({ pos: rows[0]?.pos || 'noun', ko: '', en: '', examples: [], mine: true });
  const editor = senseEditor({ rows, maxLength: VOCAB_LIMITS.meaning, idPrefix: 'mm' });
  const content = h('div', { class: 'stack' },
    h('p', { class: 'small muted', style: 'margin: 0' }, t(saved ? 'wbk.meaningEditHint' : 'wbk.meaningAddHint')),
    editor.el);
  const asked = confirmDialog({ title: t('wbk.meaningTitle', { term: payload.display }), content, confirmLabel: t('common.save'), pinTop: true,
    onConfirm: () => {
      if (!rows.some((r) => r.ko.trim())) { editor.focusFirstEmpty(); toast(t('wbk.err.meaning')); return false; }
      return true;
    } });
  editor.focusFirstEmpty(); // 대화상자가 붙은 뒤 새 빈 줄에 바로 입력
  if (!(await asked)) return null;
  try {
    let vocab;
    if (saved) vocab = await updateVocab(saved.id, { senses: rows });
    else {
      const r = await addFavorite({ ...payload, senses: rows, context });
      vocab = r.vocab;
    }
    toast(t(saved ? 'wbk.meaningSaved' : 'wbk.meaningAdded', { term: payload.display }));
    return vocab;
  } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); return null; }
}

/**
 * 레이블 만들기·고치기 대화상자.
 * @param {any} [label] 고칠 레이블
 * @returns {Promise<any | null>}
 */
export async function openLabelEditor(label = null) {
  let color = label?.color || LABEL_COLORS[0];
  const name = h('input', { id: 'lb-name', class: 'input', maxlength: VOCAB_LIMITS.labelName, value: label?.name || '', required: true });
  const desc = h('input', { id: 'lb-desc', class: 'input', maxlength: VOCAB_LIMITS.labelDesc, value: label?.description || '' });
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': t('wbk.labelColor') });
  const paintSw = () => replaceChildren(swatches, ...LABEL_COLORS.map((c, i) => h('button', { type: 'button', class: 'swatch', role: 'radio', 'aria-checked': String(c === color),
    'aria-label': t('wbk.colorN', { n: i + 1 }), style: `background: ${c}`, onClick: () => { color = c; paintSw(); } }, c === color ? '✓' : '')));
  paintSw();
  const content = h('div', { class: 'stack' },
    field('lb-name', t('wbk.labelName'), name, t('wbk.labelNameHint', { max: VOCAB_LIMITS.labelName })),
    field('lb-desc', t('wbk.labelDesc'), desc),
    h('div', { class: 'field' }, h('span', { class: 'label' }, t('wbk.labelColor')), swatches));
  /** @type {any} */
  let saved = null;
  const ok = await confirmDialog({ title: t(label ? 'wbk.labelEdit' : 'wbk.labelNew'), content, confirmLabel: t('common.save'),
    onConfirm: () => {
      if (!name.value.trim()) { name.focus(); toast(t('wbk.err.labelName', { max: VOCAB_LIMITS.labelName })); return false; }
      return true;
    } });
  if (!ok) return null;
  try {
    saved = await saveLabel({ id: label?.id, name: name.value, description: desc.value, color });
    return saved;
  } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); return null; }
}

/** 레이블 표시 칩(색 점 + 이름). */
export const labelChip = (l, extra = {}) => h('span', { class: 'label-chip', ...extra }, h('i', { style: `background: ${l.color}`, 'aria-hidden': 'true' }), l.name);

/**
 * 여러 단어에 레이블 지정·해제(SRS-WBK-008 일괄). 레이블마다 "모두 있음/일부/없음"을 보여 주고 누르면 붙이거나 뗀다.
 * @param {string[]} vocabIds
 * @param {Map<string, string[]>} current 단어 ID → 레이블 ID 목록
 * @returns {Promise<void>} 닫히면 끝난다
 */
export function openLabelAssign(vocabIds, current) {
  return new Promise((resolve) => {
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey, true); resolve(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const list = h('div', { class: 'label-assign' });
    const paint = async () => {
      const labels = await listLabels();
      replaceChildren(list, ...(labels.length ? labels.map((l) => {
        const n = vocabIds.filter((id) => (current.get(id) || []).includes(l.id)).length;
        const state = n === 0 ? 'false' : n === vocabIds.length ? 'true' : 'mixed';
        return h('button', { class: 'sheet-item', role: 'checkbox', 'aria-checked': state, onClick: async () => {
          const on = state !== 'true';
          let r;
          try { r = await setLabelFor(vocabIds, l.id, on); } catch (err) { console.error(err); toast(t(err.key || 'wbk.err.save', err.params)); return; }
          for (const id of vocabIds) {
            const cur = new Set(current.get(id) || []);
            if (on && (cur.has(l.id) || cur.size < VOCAB_LIMITS.labelsPerWord)) cur.add(l.id); else if (!on) cur.delete(l.id);
            current.set(id, [...cur]);
          }
          if (r.skipped) toast(t('wbk.err.labelsPerWordSkip', { n: r.skipped, max: VOCAB_LIMITS.labelsPerWord }));
          paint();
        } }, h('span', { class: 'check-box', 'aria-hidden': 'true' }, state === 'true' ? '✓' : state === 'mixed' ? '–' : ''), labelChip(l), h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, String(l.count)));
      }) : [h('p', { class: 'small muted' }, t('wbk.noLabels'))]));
    };
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('wbk.assignTitle') },
      h('h2', null, t('wbk.assignTitle')), h('p', { class: 'small muted sheet-sub' }, t('wbk.assignSub', { n: vocabIds.length })), list,
      h('button', { class: 'sheet-item', onClick: async () => { const l = await openLabelEditor(); if (l) paint(); } }, icon('plus', 20), t('wbk.labelNew')),
      h('button', { class: 'sheet-item muted', onClick: close }, t('common.done')));
    const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onKey, true);
    paint().then(() => /** @type {HTMLElement | null} */ (list.querySelector('button'))?.focus());
  });
}
