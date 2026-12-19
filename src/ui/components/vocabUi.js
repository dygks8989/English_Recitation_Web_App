/**
 * 단어장 공통 UI: 사전 팝업의 즐겨찾기 버튼(SRS-WBK-001/002), 직접 등록(SRS-ITF-014 ③),
 * 레이블 편집 대화상자(SRS-WBK-005/006), 레이블 지정 시트(SRS-WBK-008).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { trackOverlay } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { findVocab, addFavorite, removeFavorites, saveLabel, listLabels, setLabelFor, LABEL_COLORS, VOCAB_LIMITS, POS_KEYS, getDictionary, lemmaKey } from '../../words/index.js';
import { openUserEntryEditor } from './userDictUi.js';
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

/**
 * 단어 뜻 요약(즐겨찾기 목록·상세): 품사별로 "[명사] 국가, 민족 [동사] 세우다". 내 사전 뜻을 앞에 합친 senses(withUserSenses)를 받는다.
 * @param {{ pos: string, ko?: string, en?: string }[]} senses
 * @param {{ maxPos?: number, maxPerPos?: number }} [opt]
 */
export function meaningsView(senses, opt = {}) {
  const { maxPos = 4, maxPerPos = 5 } = opt;
  const byPos = new Map();
  for (const sn of senses || []) {
    const m = String(sn.ko || sn.en || '').trim();
    if (!m) continue;
    const pos = sn.pos || 'other';
    const list = byPos.get(pos) || [];
    if (!list.includes(m)) list.push(m);
    byPos.set(pos, list);
  }
  const groups = [...byPos].slice(0, maxPos);
  return h('span', { class: 'meanings-view' }, groups.map(([pos, ms]) => h('span', { class: 'meanings-pos' },
    h('span', { class: 'pos-tag', dataset: { pos } }, t(`dict.pos.${pos}`)), // 품사가 없는 뜻도 "기타"로 표시해 줄을 맞춘다
    h('span', null, ms.slice(0, maxPerPos).join(', ') + (ms.length > maxPerPos ? ' …' : '')))));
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
 * 직접 등록(SRS-ITF-014 ③): 사전에 없거나 검색에 실패한 단어. 뜻은 즐겨찾기가 아니라 내 사전에 넣고(뜻 편집은 내 사전 한 곳, v0.41.0),
 * 단어는 즐겨찾기에 함께 등록한다(뜻 표시·단어 학습은 내 사전 뜻을 합쳐 쓴다).
 * @param {string} term
 * @param {VocabContext} [context]
 * @param {string[]} [categories] 새 뜻의 기본 카테고리(지금 패키지)
 * @returns {Promise<any | null>} 등록한 단어
 */
export async function openManualEntry(term, context = null, categories = []) {
  const saved = await openUserEntryEditor({ term, categories });
  if (!saved || saved.deleted) return null;
  try {
    const word = saved.term;
    const r = await addFavorite({ term: word, display: word, kind: word.includes(' ') ? 'phrase' : 'word', source: 'manual', senses: [], memo: '', context });
    toast(t(r.created ? 'wbk.addedManual' : 'wbk.already', { term: r.vocab.display }));
    return r.vocab;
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

/**
 * 내 사전 표제어를 즐겨찾기에 넣거나 뺀다(내 사전 목록의 ☆/★).
 * 넣을 때는 내장 사전에서 같은 표제어를 찾으면 그 뜻·발음을 함께 담고(내 사전 뜻은 목록에서 따로 앞에 보인다),
 * 없거나 원형이 달라지면(활용형 등) 뜻 없이 그 표제어로 직접 등록한다.
 * @param {string} term 내 사전 표제어
 * @param {any|null} saved 이미 담긴 단어장 항목(없으면 null)
 * @returns {Promise<any|null|undefined>} 담은 항목 / 뺐으면 null / 취소·실패 undefined
 */
export async function toggleFavoriteTerm(term, saved) {
  try {
    if (saved) {
      const ok = await confirmDialog({ title: t('wbk.removeTitle', { term: saved.display }), body: t('wbk.removeBody'), confirmLabel: t('wbk.remove'), danger: true });
      if (!ok) return undefined;
      await removeFavorites([saved.id]);
      toast(t('wbk.removed', { term: saved.display }));
      return null;
    }
    const words = term.trim().split(/\s+/);
    let payload = null;
    try {
      const dict = getDictionary();
      const res = words.length > 1 ? await dict.lookupPhrase(words, {}) : await dict.lookupWord(words[0], {});
      // 구는 사전에 있는 숙어일 때만(직역은 담지 않는다)
      payload = res.type === 'phrase' && !res.idiom ? null : favoritePayload(res);
      if (payload && lemmaKey(payload.term) !== lemmaKey(term)) payload = null;
    } catch { payload = null; }
    const r = await addFavorite(payload || { term, display: term, kind: words.length > 1 ? 'phrase' : 'word', source: 'manual', senses: [], memo: '' });
    toast(t(r.created ? 'wbk.added' : 'wbk.already', { term: r.vocab.display }));
    return r.vocab;
  } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); return undefined; }
}
