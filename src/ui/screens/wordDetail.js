/**
 * 단어 상세(SRS-WBK-003/004/010): 뜻(내 사전 뜻 + 사전 뜻, 보기 전용), 예문, 메모(0~500자), 레이블, 문맥 원문 문장(문서 위치 이동),
 * 단어 학습 정답률. 뜻은 즐겨찾기에서 고치지 않고 "내 사전에 뜻 추가"로 내 사전에 넣는다(v0.41.0 사용자 결정). 메모는 자동 저장(SRS-REL-008).
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { goBack } from '../../core/router.js';
import { AutoSaver, getSetting } from '../../data/index.js';
import { getTTSProvider } from '../../audio/index.js';
import { getVocabDetail, updateVocab, removeFavorites, removeContext, VOCAB_LIMITS, wordTokens, termEntries, POS_KEYS } from '../../words/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, confirmDialog, openSheet } from '../components/feedback.js';
import { labelChip, openLabelAssign } from '../components/vocabUi.js';
import { openUserEntryEditor, userEntriesSection } from '../components/userDictUi.js';

const fmtTime = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
const fmtDate = (iso) => new Date(iso).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });

/** 문맥 문장에서 단어(표시형·원형 앞부분이 같은 활용형)를 굵게. */
function highlight(text, v) {
  const key = v.lemma.split(' ')[0];
  const stem = key.length > 3 ? key.slice(0, key.length - 1) : key;
  const parts = [];
  let p = 0;
  for (const tk of wordTokens(text)) {
    const w = tk.text.toLowerCase();
    if (w === key || (w.startsWith(stem) && w.length <= key.length + 3)) {
      parts.push(text.slice(p, tk.start), h('mark', null, tk.text));
      p = tk.end;
    }
  }
  parts.push(text.slice(p));
  return parts;
}

/**
 * @param {HTMLElement} main
 * @param {string} id
 * @returns {Promise<() => void>}
 */
export async function renderWordDetail(main, id) {
  const data = await getVocabDetail(id);
  if (!data) {
    replaceChildren(main, appBar({ title: t('wbk.notFound'), back: '#/words' }));
    return () => {};
  }
  let v = data.vocab;
  const { contexts, stats } = data;
  let labels = data.labels;
  let memo = v.memo || '';

  const statusEl = h('span', { class: 'sub', role: 'status' }, t('wbk.autosave'));
  const saver = new AutoSaver(async () => { await updateVocab(id, { memo }); }, {
    onStatus: (s, info) => {
      if (s === 'pending' || s === 'saving') statusEl.textContent = t('editor.status.saving');
      else if (s === 'saved') statusEl.textContent = t('wbk.savedAt', { time: fmtTime(info.at) });
      else if (s === 'error') statusEl.textContent = t('error.save');
    },
  });
  const changed = () => saver.change(null);

  // ---------- 뜻: 내 사전 뜻(모든 카테고리, 고치기 버튼) → 즐겨찾기할 때 담은 사전 뜻 ----------
  // 사전 뜻의 글은 고치지 않지만(뜻 편집은 내 사전 한 곳) 품사는 뜻마다 직접 정할 수 있다(사전에 품사가 없으면 "기타", v0.47.0).
  const meanBox = h('div', { class: 'stack' });
  /** i번째 사전 뜻의 품사를 고른다. */
  const pickPos = (i) => {
    const sn = v.senses[i];
    const cur = sn.pos || 'other';
    openSheet({
      title: t('wbk.posTitle'), sub: sn.ko || sn.en,
      items: POS_KEYS.map((p) => ({ label: t(`dict.pos.${p}`), icon: p === cur ? icon('check', 20) : h('span', { style: 'width: 20px' }), primary: p === cur,
        onSelect: async () => {
          if (p === cur) return;
          try {
            v = await updateVocab(id, { senses: v.senses.map((x, k) => (k === i ? { ...x, pos: p } : x)) });
            toast(t('wbk.posSaved', { pos: t(`dict.pos.${p}`) }));
            paintMeanings();
          } catch (err) { toast(t(err.key || 'wbk.err.save', err.params)); }
        } })),
    });
  };
  const dictSenses = () => {
    const rows = v.senses.map((sn, i) => ({ sn, i })).filter(({ sn }) => sn.ko || sn.en);
    if (!rows.length) return null;
    return h('div', { class: 'wd-dict-senses' }, h('h4', { class: 'small muted', style: 'margin: 0' }, t('wbk.dictMeanings')),
      h('ul', { class: 'dict-senses' }, rows.map(({ sn, i }) => {
        const pos = sn.pos || 'other';
        return h('li', null,
          h('button', { class: 'pos-tag pos-btn' + (pos === 'other' ? ' unset' : ''), dataset: { pos }, title: t('wbk.posChange'),
            'aria-label': t('wbk.posChangeFor', { pos: t(`dict.pos.${pos}`), meaning: sn.ko || sn.en }), onClick: () => pickPos(i) },
          t(`dict.pos.${pos}`)),
          h('span', null, sn.ko || sn.en),
          ...(sn.examples || []).slice(0, 2).map((ex) => h('p', { class: 'small muted', lang: 'en', style: 'margin: 2px 0 0; font-style: italic' }, ex)));
      })));
  };
  async function paintMeanings() {
    const mine = await termEntries(v.lemma);
    const edit = async (entry) => { if (await openUserEntryEditor(entry ? { entry } : { term: v.display })) paintMeanings(); };
    replaceChildren(meanBox,
      await userEntriesSection(mine, edit, v.display),
      dictSenses(),
      !mine.length && !v.senses.some((x) => x.ko || x.en) ? h('p', { class: 'small muted', style: 'margin: 0' }, t('wbk.noMeanings')) : null,
      h('button', { class: 'btn ghost small-btn', style: 'align-self: flex-start', onClick: () => edit(null) }, icon('plus', 16), t(mine.length ? 'udict.addAnother' : 'udict.addHere')),
      h('p', { class: 'small muted', style: 'margin: 0' }, t('wbk.meaningsHint')));
  }
  await paintMeanings();

  // ---------- 메모 ----------
  const memoCount = h('span', { class: 'small muted' }, `${memo.length}/${VOCAB_LIMITS.memo}`);
  const memoEl = h('textarea', { id: 'wd-memo', class: 'textarea', maxlength: VOCAB_LIMITS.memo, style: 'min-height: 88px; font-family: var(--font-ui); font-size: 15px',
    onInput: (e) => { memo = e.currentTarget.value; memoCount.textContent = `${memo.length}/${VOCAB_LIMITS.memo}`; changed(); } }, memo);

  // ---------- 레이블 ----------
  const labelRow = h('div', { class: 'chip-row' });
  const paintLabels = () => replaceChildren(labelRow, ...(labels.length ? labels.map((l) => labelChip(l)) : [h('span', { class: 'small muted' }, t('wbk.noWordLabels'))]),
    h('button', { class: 'btn small-btn', onClick: async () => {
      await openLabelAssign([id], new Map([[id, labels.map((l) => l.id)]]));
      labels = (await getVocabDetail(id))?.labels || [];
      paintLabels();
    } }, icon('label', 16), t('wbk.assign')));
  paintLabels();

  // ---------- 문맥 ----------
  const ctxList = h('ul', { class: 'ctx-list' });
  const paintContexts = () => replaceChildren(ctxList, ...(contexts.length ? contexts.map((c) => h('li', null,
    h('p', { lang: 'en' }, highlight(c.sentence_snapshot, v)),
    h('div', { class: 'row small' },
      h('span', { class: 'muted' }, fmtDate(c.created_at)), h('span', { class: 'spacer' }),
      c.document_id && c.sentence_id && c.source_exists ? h('a', { class: 'link', href: `#/doc/${c.document_id}/s/${c.sentence_id}` }, t('wbk.gotoSource')) : null,
      h('button', { class: 'icon-btn sm', 'aria-label': t('wbk.removeContext'), onClick: async () => {
        await removeContext(c.id);
        contexts.splice(contexts.indexOf(c), 1);
        paintContexts();
      } }, icon('close', 16))))) : [h('li', { class: 'small muted' }, t('wbk.noContext'))]));
  paintContexts();

  const speak = () => getTTSProvider(getSetting('voice.provider'))?.speak(v.display, { locale: getSetting('voice.locale'), voiceId: getSetting('voice.voiceName') || undefined, rate: getSetting('voice.rate'), volume: getSetting('voice.volume') });
  async function unfavorite() {
    const ok = await confirmDialog({ title: t('wbk.removeTitle', { term: v.display }), body: t('wbk.removeBody'), confirmLabel: t('wbk.remove'), danger: true });
    if (!ok) return;
    await saver.dispose();
    await removeFavorites([id]);
    toast(t('wbk.removed', { term: v.display }));
    goBack('/words');
  }

  replaceChildren(main, appBar({ title: v.display, sub: statusEl, back: '#/words', actions: [
      h('button', { class: 'icon-btn', 'aria-label': t('dict.speak', { term: v.display }), onClick: speak }, icon('volume')),
      h('button', { class: 'icon-btn fav-btn on', 'aria-pressed': 'true', 'aria-label': t('wbk.saved'), onClick: unfavorite }, icon('starFill')),
    ] }),
    h('div', { class: 'page word-detail' },
      h('section', { class: 'card stack' },
        h('div', { class: 'dict-term' }, h('h2', { lang: 'en' }, v.display),
          v.phonetic ? h('span', { class: 'phon', lang: 'en' }, v.phonetic) : null,
          v.entry_kind !== 'word' ? h('span', { class: 'chip small-chip' }, t(`wbk.kind.${v.entry_kind}`)) : null),
        h('p', { class: 'small', style: 'margin: 0' }, stats.total ? t('wbk.statLine', { rate: stats.rate, correct: stats.correct, total: stats.total }) : t('wbk.noStudyLong')),
        h('p', { class: 'small muted', style: 'margin: 0' }, t('wbk.addedAt', { date: fmtDate(v.created_at) }))),
      h('section', { class: 'card stack', 'aria-labelledby': 'wd-lb' }, h('h3', { id: 'wd-lb', class: 'settings-sub' }, t('wbk.labels')), labelRow),
      h('section', { class: 'card stack', 'aria-labelledby': 'wd-mean' }, h('h3', { id: 'wd-mean', class: 'settings-sub' }, t('wbk.meanings')), meanBox),
      h('section', { class: 'card stack', 'aria-labelledby': 'wd-memo-h' },
        h('div', { class: 'row' }, h('h3', { id: 'wd-memo-h', class: 'settings-sub', style: 'flex: 1' }, h('label', { for: 'wd-memo' }, t('wbk.memo'))), memoCount), memoEl),
      h('section', { class: 'card stack', 'aria-labelledby': 'wd-ctx' }, h('h3', { id: 'wd-ctx', class: 'settings-sub' }, t('wbk.contexts', { n: contexts.length, max: VOCAB_LIMITS.contexts })), ctxList)),
  );
  return () => { saver.dispose(); };
}
