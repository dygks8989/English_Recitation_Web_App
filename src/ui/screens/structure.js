/**
 * 구조 편집(SRS-TXT-005~014, SRS-ERR-004).
 * - 장·절 제목과 문단·문장을 문서 순서로 보여 주고, 문장을 탭해 선택한 뒤 하단 바에서 병합·분리·수정·이동·삭제한다.
 * - 문단: 드래그 핸들·▲▼·Alt+↑/↓로 순서 변경, 메뉴에서 소속 장·절 변경·앞에 장·절 추가.
 * - 장·절: 탭하면 이름·번호 변경, 승격·강등, 삭제.
 * - 본문 추가: 텍스트를 붙여 넣으면 등록 때처럼 문단·문장(장·절 자동 인식)으로 나눠 문서 처음·끝·문장 뒤에 넣는다.
 * - 모든 변경은 실행 취소(최근 50단계, Ctrl+Z)되고 1초 자동 저장 + 저장 버튼(Ctrl+S)으로 단일 트랜잭션 저장된다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { setLeaveGuard, trackOverlay } from '../../core/router.js';
import { AutoSaver } from '../../data/index.js';
import { loadStructure, saveStructure, countReferences, detectHeadings, structureText, fixPunctSpacing, LIMITS, structure as S } from '../../document/index.js';
import { appBar } from '../components/shell.js';
import { icon } from '../components/icons.js';
import { toast, openSheet, confirmDialog } from '../components/feedback.js';
import { startDrag, altArrowMove } from '../components/sortable.js';

/** 실행 취소 단계 수(SRS-TXT-005). */
export const UNDO_LIMIT = 50;
const fmtTime = (d) => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/**
 * @param {HTMLElement} main
 * @param {string} documentId
 * @param {string} [focusId] 처음에 선택할 문장(뷰어 메뉴 "편집"에서 옴)
 */
export async function renderStructure(main, documentId, focusId) {
  const data = await loadStructure(documentId);
  if (!data) {
    replaceChildren(main, appBar({ title: t('viewer.notFound'), back: '#/' }));
    return () => {};
  }
  const { doc, saved } = data;
  let m = data.model;
  /** @type {string[]} */
  const undo = [];
  /** @type {Set<string>} 선택한 문장 ID */
  let sel = new Set(focusId ? [focusId] : []);
  /** @type {string|null} 선택한 장·절 ID(문장 선택과 동시에 쓰지 않는다) */
  let selCh = null;
  let editing = null;

  const statusEl = h('span', { role: 'status' }, t('struct.status.saved0'));
  const saver = new AutoSaver(() => saveStructure(m, saved), {
    onStatus: (s, info) => {
      statusEl.textContent = s === 'saved' ? t('struct.status.saved', { time: fmtTime(info.at) })
        : s === 'error' ? t('struct.status.error') : t('struct.status.saving');
    },
  });

  /** 변경 실행: 실행 취소용 사본을 남기고 바꾼 뒤 다시 그리고 자동 저장한다. */
  function apply(fn) {
    const before = JSON.stringify(m);
    const r = fn();
    if (r === false) return r;
    undo.push(before);
    if (undo.length > UNDO_LIMIT) undo.shift();
    saver.change(m);
    render();
    return r;
  }
  function doUndo() {
    const prev = undo.pop();
    if (!prev) { toast(t('struct.undoEmpty')); return; }
    const revisions = m.revisions;
    m = JSON.parse(prev);
    m.revisions = revisions; // 개정 이력은 기록으로 남긴다(같은 ID라 다시 써도 중복 없음).
    sel = new Set([...sel].filter((id) => S.liveSentences(m).some((x) => x.s.id === id)));
    saver.change(m);
    render();
    toast(t('struct.undone'));
  }
  async function saveNow() {
    await saver.flush();
    if (!saver.hasPending) toast(t('struct.savedToast'));
  }

  // ---------- 목록 ----------
  const list = h('ol', { class: 'struct-list', 'aria-label': t('struct.title') });
  const bar = h('div', { class: 'struct-bar', role: 'toolbar', 'aria-label': t('struct.selBar'), hidden: true });
  const page = h('div', { class: 'page struct' });
  const trashBtn = h('button', { class: 'btn small-btn', onClick: () => openTrash() });
  const suspectBtn = h('button', { class: 'btn small-btn', onClick: () => jumpSuspect() });
  const undoBtn = h('button', { class: 'icon-btn', 'aria-label': t('struct.undo'), 'aria-keyshortcuts': 'Control+Z', onClick: doUndo }, icon('replay'));

  const FOCUSABLE = 'button, [tabindex]';
  /**
   * 다시 그리기 전 화면 기준점: 포커스가 있던 행(눌린 행)을, 없으면 화면 위쪽에 보이는 행들을 화면상 위치와 함께 기억한다.
   * 목록을 통째로 바꾸면 눌린 버튼·스크롤 기준 요소가 사라져 브라우저(특히 Android Chrome)가 스크롤을 다시 잡으며 화면이 튀므로,
   * 다시 그린 뒤 같은 ID의 행을 같은 위치로 되돌리고 포커스도 스크롤 없이 옮긴다.
   */
  function captureView() {
    const active = /** @type {HTMLElement|null} */ (document.activeElement);
    const focusRow = list.contains(active) ? /** @type {HTMLElement|null} */ (active.closest('[data-id]')) : null;
    const focusIdx = focusRow ? [...focusRow.querySelectorAll(FOCUSABLE)].indexOf(active) : -1;
    const rows = [...list.querySelectorAll('.st-s[data-id], .st-ch[data-id], .st-para[data-id]')];
    const visible = rows.filter((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })
      .filter((el) => !el.matches('.st-para')).slice(0, 8);
    const anchors = [focusRow, ...visible].filter(Boolean).map((el) => ({ id: el.dataset.id, top: el.getBoundingClientRect().top }));
    return { anchors, focusId: focusIdx >= 0 ? focusRow.dataset.id : null, focusIdx };
  }
  function restoreView(v) {
    for (const a of v.anchors) {
      const el = list.querySelector(`[data-id="${CSS.escape(a.id)}"]`);
      if (!el) continue;
      const d = el.getBoundingClientRect().top - a.top;
      if (Math.abs(d) >= 1) scrollBy({ top: d, behavior: 'instant' });
      break;
    }
    if (!v.focusId || list.contains(document.activeElement)) return;
    const row = list.querySelector(`[data-id="${CSS.escape(v.focusId)}"]`);
    /** @type {HTMLElement|undefined} */ (row?.querySelectorAll(FOCUSABLE)[v.focusIdx])?.focus({ preventScroll: true });
  }

  function render() {
    const view = captureView();
    const live = S.liveSentences(m);
    const no = new Map(live.map((x, i) => [x.s.id, i + 1]));
    let pno = 0;
    replaceChildren(list, ...m.items.map((it, idx) => {
      if (it.kind === 'chapter') {
        const on = selCh === it.id;
        // 장·절: 탭 = 선택(아래 바에서 위·아래 이동·이름·삭제), 핸들 끌기 = 어느 문장 앞으로든 이동(SRS-TXT-009)
        return h('li', { class: `st-ch lv${it.level}${on ? ' selected' : ''}`, dataset: { id: it.id } },
          h('span', { class: 'drag', 'aria-hidden': 'true', title: t('struct.chDragHint'), onPointerdown: (e) => dragChapter(e, it.id) }, icon('drag', 20)),
          h('button', { class: 'st-ch-btn', 'aria-pressed': String(on),
            onClick: () => { selCh = on ? null : it.id; sel = new Set(); render(); },
            onKeydown: (e) => { if (altArrowMove(e, 0, (_f, to) => apply(() => S.moveChapter(m, it.id, to < 0 ? -1 : 1)))) focusChapter(it.id); } },
          h('span', { class: 'chip' }, t('struct.level', { n: it.level })),
          h('span', { class: 'st-ch-label' }, S.chapterLabel(it) || t('struct.untitled'))));
      }
      pno++;
      const sl = h('ol', { class: 'st-sents' }, it.sentences.map((s, si) => sentenceRow(it, s, si, no.get(s.id))));
      const head = h('div', { class: 'st-para-head', tabindex: 0, 'aria-label': t('struct.paraAria', { n: pno }),
        onKeydown: (e) => altArrowMove(e, idx, (_f, to) => apply(() => S.moveParagraph(m, it.id, to < idx ? -1 : 1))) },
      h('span', { class: 'drag', 'aria-hidden': 'true', title: t('editor.dragHint'), onPointerdown: (e) => startDrag(e, list, idx, (from, to) => { if (from !== to) apply(() => S.moveItem(m, from, to)); }) }, icon('drag', 20)),
      h('span', { class: 'small muted' }, t('viewer.paragraph', { n: pno }), it.restored ? ` · ${t('struct.restoredPara')}` : '', it.cont ? ` · ${t('struct.contPara')}` : '', !it.sentences.length ? ` · ${t('struct.emptyPara')}` : ''),
      h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn sm', 'aria-label': t('struct.paraUp', { n: pno }), disabled: idx === 0, onClick: () => apply(() => S.moveParagraph(m, it.id, -1)) }, icon('up', 18)),
      h('button', { class: 'icon-btn sm', 'aria-label': t('struct.paraDown', { n: pno }), disabled: idx === m.items.length - 1, onClick: () => apply(() => S.moveParagraph(m, it.id, 1)) }, icon('down', 18)),
      h('button', { class: 'icon-btn sm', 'aria-label': t('struct.paraMenu', { n: pno }), onClick: () => paraMenu(it, pno) }, icon('more', 20)));
      return h('li', { class: 'st-para', dataset: { id: it.id } }, head, sl);
    }));
    const suspects = live.filter((x) => S.isSuspect(x.s.text)).length;
    suspectBtn.textContent = t('struct.suspects', { n: suspects });
    suspectBtn.disabled = !suspects;
    replaceChildren(trashBtn, t('struct.trash', { n: m.trash.length }));
    undoBtn.disabled = !undo.length;
    paintBar();
    restoreView(view);
  }

  function sentenceRow(para, s, si, n) {
    if (editing === s.id) {
      const ta = h('textarea', { class: 'textarea st-edit', lang: 'en', maxlength: S.SENTENCE_MAX, 'aria-label': t('struct.editAria', { n }) }, s.text);
      const commit = () => {
        const v = fixPunctSpacing(ta.value.replace(/\s+/g, ' ').trim()); // 문장부호 뒤 띄어쓰기 자동 보정
        if (!v) { toast(t('struct.err.empty')); return; }
        editing = null;
        sel = new Set(); // 적용하면 할 일이 끝났으므로 선택을 푼다(다시 눌러 해제할 필요 없음).
        if (v === s.text) { render(); return; }
        apply(() => S.editSentence(m, s.id, v));
      };
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); editing = null; render(); }
      });
      queueMicrotask(() => { ta.focus({ preventScroll: true }); ta.select(); ta.scrollIntoView({ block: 'nearest' }); });
      return h('li', { class: 'st-s editing' }, ta,
        h('div', { class: 'row' }, h('span', { class: 'small muted', style: 'flex: 1' }, t('struct.editHint')),
          h('button', { class: 'btn', onClick: () => { editing = null; render(); } }, t('common.cancel')),
          h('button', { class: 'btn primary', onClick: commit }, t('struct.apply'))));
    }
    const suspect = S.isSuspect(s.text);
    const li = h('li', { class: 'st-s' + (sel.has(s.id) ? ' selected' : '') + (suspect ? ' suspect' : '') + (s.indent ? ' indent' : ''), dataset: { id: s.id } },
      h('span', { class: 'drag sm', 'aria-hidden': 'true', onPointerdown: (e) => startDrag(e, /** @type {HTMLElement} */ (li.parentElement), si, (from, to) => {
        if (from === to) return;
        apply(() => { const [x] = para.sentences.splice(from, 1); para.sentences.splice(to, 0, x); });
      }) }, icon('drag', 16)),
      h('button', { class: 'st-s-btn', 'aria-pressed': String(sel.has(s.id)), lang: 'en',
        onClick: () => { selCh = null; toggleSelect(s.id); render(); },
        onKeydown: (e) => { if (altArrowMove(e, 0, (_f, to) => apply(() => S.moveSentence(m, s.id, to < 0 ? -1 : 1)))) focusSentence(s.id); } },
      si > 0 && s.gap ? h('span', { class: 'st-gap', lang: 'ko' }, icon('enter', 14), t(s.gap === 2 ? 'struct.gapBlank' : 'struct.gapLine')) : null,
      h('span', { class: 'st-no', lang: 'ko' }, n), s.indent ? h('span', { class: 'st-indent', 'aria-label': t('struct.indent'), title: t('struct.indent') }) : null, s.text,
      suspect ? h('span', { class: 'chip warn', lang: 'ko' }, t('struct.suspect')) : null));
    return li;
  }

  /**
   * 선택 토글. 떨어진 문장은 함께 할 수 있는 일이 없으므로 선택은 항상 이어진 한 구간으로 유지한다:
   * 구간에 붙지 않은 문장을 누르면 그 문장으로 새로 선택하고, 구간 가운데를 해제하면 앞쪽만 남긴다.
   */
  function toggleSelect(id) {
    const order = S.liveSentences(m).map((x) => x.s.id);
    if (sel.has(id)) {
      const k = order.indexOf(id);
      const before = [...sel].filter((x) => order.indexOf(x) < k);
      sel = new Set(before.length ? before : [...sel].filter((x) => order.indexOf(x) > k));
      return;
    }
    const next = [...sel, id];
    sel = new Set(next.length === 1 || S.canMerge(m, next) ? next : [id]);
  }

  const focusChapter = (id) => queueMicrotask(() => list.querySelector(`.st-ch[data-id="${id}"] .st-ch-btn`)?.focus());

  /**
   * 장·절 끌어 놓기: 문장 사이 어디든 놓을 수 있다. 가장 가까운 문장 경계에 선을 보이고, 화면 끝에서는 자동 스크롤한다.
   * @param {PointerEvent} e
   * @param {string} id
   */
  function dragChapter(e, id) {
    e.preventDefault();
    selCh = id; sel = new Set();
    list.querySelector(`.st-ch[data-id="${id}"]`)?.classList.add('dragging', 'selected');
    const line = h('div', { class: 'drop-line', 'aria-hidden': 'true' });
    document.body.append(line);
    let y = e.clientY;
    let pos = null;
    let raf = 0;
    const pick = () => {
      const rows = [...list.querySelectorAll('.st-s')];
      if (!rows.length) return;
      // 경계 i = i번째 문장 바로 앞. 그 문장의 윗변과 앞 문장의 아랫변 둘 다 후보(사이에 문단 머리·장·절이 끼어 있어도 가까운 쪽).
      const gaps = rows.flatMap((el, i) => { const r = el.getBoundingClientRect(); return [{ pos: i, y: r.top }, { pos: i + 1, y: r.bottom }]; });
      const best = gaps.reduce((a, g) => (Math.abs(g.y - y) < Math.abs(a.y - y) ? g : a));
      pos = best.pos;
      const lr = list.getBoundingClientRect();
      Object.assign(line.style, { top: `${best.y - 1}px`, left: `${lr.left}px`, width: `${lr.width}px` });
    };
    const tick = () => {
      const edge = 90;
      if (y < edge) scrollBy(0, -Math.ceil((edge - y) / 6));
      else if (y > innerHeight - edge) scrollBy(0, Math.ceil((y - innerHeight + edge) / 6));
      pick();
      raf = requestAnimationFrame(tick);
    };
    const onMove = (ev) => { y = ev.clientY; };
    const end = (ok) => {
      cancelAnimationFrame(raf);
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onCancel);
      line.remove();
      if (ok && pos != null) apply(() => S.placeChapter(m, id, pos));
      render();
      list.querySelector(`.st-ch[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    const onUp = () => end(true);
    const onCancel = () => end(false);
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
    addEventListener('pointercancel', onCancel);
    raf = requestAnimationFrame(tick);
  }

  const focusSentence = (id) => queueMicrotask(() => list.querySelector(`[data-id="${id}"] .st-s-btn`)?.focus());

  // ---------- 선택 바 ----------
  function paintBar() {
    const ids = S.liveSentences(m).map((x) => x.s.id).filter((id) => sel.has(id));
    sel = new Set(ids);
    const chIdx = selCh ? m.items.findIndex((x) => x.kind === 'chapter' && x.id === selCh) : -1;
    if (chIdx < 0) selCh = null;
    bar.hidden = (!ids.length && !selCh) || !!editing;
    page.classList.toggle('has-bar', !bar.hidden);
    if (bar.hidden) return;
    // 좁은 화면에서도 한 줄: 아이콘 + 작은 이름, 쓸 수 없는 동작은 숨긴다.
    const b = (label, ic, fn, cls = '') => h('button', { class: `bar-btn ${cls}`, title: label, onClick: fn }, icon(ic, 20), h('span', null, label));
    if (selCh) {
      const c = /** @type {any} */ (m.items[chIdx]);
      const move = (dir) => { if (apply(() => S.moveChapter(m, c.id, dir)) !== false) { focusChapter(c.id); list.querySelector(`.st-ch[data-id="${c.id}"]`)?.scrollIntoView({ block: 'nearest' }); } };
      replaceChildren(bar, ...[
        h('span', { class: 'sel-count ch', 'aria-label': t('struct.chSelected', { name: S.chapterLabel(c) || t('struct.untitled') }) }, t('struct.chShort')),
        h('span', { class: 'spacer' }),
        chIdx > 0 ? b(t('struct.up'), 'up', () => move(-1)) : null,
        chIdx < m.items.length - 1 ? b(t('struct.down'), 'down', () => move(1)) : null,
        b(t('struct.edit'), 'edit', () => chapterDialog({ item: c })),
        b(t('struct.delete'), 'trash', async () => {
          if (await confirmDialog({ title: t('struct.deleteChapterTitle', { name: S.chapterLabel(c) || t('struct.untitled') }), body: t('struct.deleteChapterBody'), confirmLabel: t('struct.delete'), danger: true })) {
            apply(() => S.deleteChapter(m, c.id)); selCh = null; render();
          }
        }, 'danger-text'),
        b(t('struct.clear'), 'close', () => { selCh = null; render(); })].filter(Boolean));
      return;
    }
    const one = ids.length === 1;
    const merge = S.canMerge(m, ids);
    replaceChildren(bar, ...[
      h('span', { class: 'sel-count', 'aria-label': t('struct.selected', { n: ids.length }) }, String(ids.length)),
      h('span', { class: 'spacer' }),
      merge ? b(t('struct.merge'), 'merge', () => { apply(() => S.mergeSentences(m, ids)); sel = new Set(); render(); toast(t('struct.merged', { n: ids.length })); }) : null,
      one ? b(t('struct.split'), 'split', () => splitDialog(ids[0])) : null,
      one ? b(t('struct.edit'), 'edit', () => { editing = ids[0]; render(); }) : null,
      b(t('struct.addChapterShort'), 'plus', () => chapterDialog({ at: ids[0] })),
      one ? b(t('struct.more'), 'more', () => sentenceMore(ids[0])) : null,
      b(t('struct.delete'), 'trash', () => deleteSelected(ids), 'danger-text'),
      b(t('struct.clear'), 'close', () => { sel = new Set(); render(); })].filter(Boolean));
  }

  async function deleteSelected(ids) {
    const refs = await countReferences(ids);
    const ok = await confirmDialog({
      title: t('struct.deleteTitle', { n: ids.length }),
      body: [t('struct.deleteBody', { days: S.TRASH_DAYS }), refs ? t('struct.deleteRefs', { n: refs }) : ''].filter(Boolean).join(' '),
      confirmLabel: t('struct.delete'), danger: true,
    });
    if (!ok) return;
    apply(() => S.deleteSentences(m, ids));
    sel = new Set();
    render();
  }

  /** 분리 위치 고르기(SRS-TXT-006): 단어를 탭하면 그 단어부터 새 문장이 된다. */
  async function splitDialog(id) {
    const s = S.liveSentences(m).find((x) => x.s.id === id)?.s;
    if (!s) return;
    const words = s.text.split(/\s+/);
    const cuts = new Set();
    const preview = h('ol', { class: 'split-preview', lang: 'en' });
    const wordBox = h('div', { class: 'split-words', lang: 'en', role: 'group', 'aria-label': t('struct.splitPick') });
    // 낱말 단추는 한 번만 만들고 누를 때는 그 단추 모양과 미리보기만 바꾼다. 다시 만들면 포커스·창 스크롤이 처음으로 돌아가
    // 누를 때마다 화면이 위로 올라갔다(v0.32.1).
    replaceChildren(wordBox, ...words.map((w, i) => h('button', {
      type: 'button', class: 'split-word', disabled: i === 0, 'aria-pressed': 'false',
      onClick: (e) => {
        cuts.has(i) ? cuts.delete(i) : cuts.add(i);
        const btn = /** @type {HTMLElement} */ (e.currentTarget);
        btn.classList.toggle('cut', cuts.has(i));
        btn.setAttribute('aria-pressed', String(cuts.has(i)));
        paint();
      },
    }, w)));
    const paint = () => {
      const at = [...cuts].sort((a, b) => a - b);
      const parts = [];
      let st = 0;
      for (const c of [...at, words.length]) { parts.push(words.slice(st, c).join(' ')); st = c; }
      replaceChildren(preview, ...parts.map((p) => h('li', null, p)));
    };
    paint();
    const ok = await confirmDialog({
      title: t('struct.splitTitle'),
      content: h('div', { style: 'display: flex; flex-direction: column; gap: 10px' }, h('p', { class: 'small muted', style: 'margin: 0' }, t('struct.splitHint')), wordBox, preview),
      confirmLabel: t('struct.split'),
      pinTop: true,
      onConfirm: () => { if (!cuts.size) { toast(t('struct.splitNone')); return false; } return true; },
    });
    if (!ok) return;
    apply(() => S.splitSentence(m, id, [...cuts]));
    sel = new Set();
    render();
  }

  // ---------- 문단·장·절 메뉴 ----------
  function paraMenu(it, pno) {
    const chapters = m.items.filter((x) => x.kind === 'chapter');
    openSheet({
      title: t('viewer.paragraph', { n: pno }),
      items: [
        { label: t('struct.addChapterBefore'), icon: icon('plus', 20), onSelect: () => chapterDialog({ beforeId: it.id }) },
        { label: t('struct.assign'), disabled: !chapters.length, onSelect: () => openSheet({
          title: t('struct.assign'),
          items: [{ label: t('struct.noChapter'), onSelect: () => apply(() => S.assignParagraph(m, it.id, null)) },
            ...chapters.map((c) => ({ label: `${'  '.repeat(c.level - 1)}${S.chapterLabel(c) || t('struct.untitled')}`, onSelect: () => apply(() => S.assignParagraph(m, it.id, c.id)) }))],
        }) },
        { label: t('struct.deletePara'), icon: icon('trash', 20), onSelect: () => deleteParagraph(it, pno) },
      ],
    });
  }

  /** 문단 삭제(SRS-TXT-012 ④): 문장은 휴지통으로. 빈 문단은 확인 없이 지운다. */
  async function deleteParagraph(it, pno) {
    const ids = it.sentences.map((s) => s.id);
    if (ids.length) {
      const refs = await countReferences(ids);
      const ok = await confirmDialog({
        title: t('struct.deleteParaTitle', { n: pno }),
        body: [t('struct.deleteParaBody', { n: ids.length, days: S.TRASH_DAYS }), refs ? t('struct.deleteRefs', { n: refs }) : ''].filter(Boolean).join(' '),
        confirmLabel: t('struct.delete'), danger: true,
      });
      if (!ok) return;
    }
    apply(() => S.deleteParagraph(m, it.id));
    sel = new Set([...sel].filter((id) => !ids.includes(id)));
    render();
    toast(t('struct.paraDeleted'));
  }

  /** 문장 더보기: 한 칸 이동, 앞 간격(이어 쓰기·줄바꿈·빈 줄), 들여쓰기. */
  function sentenceMore(id) {
    const x = S.liveSentences(m).find((y) => y.s.id === id);
    if (!x) return;
    const first = x.index === 0;
    const gap = x.s.gap || 0;
    const setGap = (g) => { apply(() => S.setGap(m, id, g)); sel = new Set(); render(); };
    const mark = (g) => (gap === g ? icon('check', 20) : h('span', { style: 'width: 20px; display: inline-block' }));
    openSheet({
      title: t('struct.more'),
      items: [
        { label: t('struct.up'), icon: icon('up', 20), onSelect: () => { apply(() => S.moveSentence(m, id, -1)); focusSentence(id); } },
        { label: t('struct.down'), icon: icon('down', 20), onSelect: () => { apply(() => S.moveSentence(m, id, 1)); focusSentence(id); } },
        { label: t('struct.gapNone'), icon: mark(0), disabled: first, onSelect: () => setGap(0) },
        { label: t('struct.gapLineBefore'), icon: mark(1), disabled: first, onSelect: () => setGap(1) },
        { label: t('struct.gapBlankBefore'), icon: mark(2), disabled: first, onSelect: () => setGap(2) },
        { label: t('struct.indent'), icon: x.s.indent ? icon('check', 20) : h('span', { style: 'width: 20px; display: inline-block' }),
          onSelect: () => { apply(() => S.setIndent(m, id, !x.s.indent)); sel = new Set(); render(); } },
        first
          ? { label: t('struct.joinPrev'), icon: icon('up', 20), disabled: m.items[m.items.indexOf(x.para) - 1]?.kind !== 'para',
            onSelect: () => { apply(() => S.joinParagraphWithPrevious(m, id)); sel = new Set(); render(); focusSentence(id); } }
          : { label: t('struct.newPara'), icon: icon('plus', 20), onSelect: () => { apply(() => S.splitParagraphAt(m, id)); sel = new Set(); render(); focusSentence(id); } },
        { label: t('struct.addTextAfter'), icon: icon('plus', 20), onSelect: () => addTextDialog(id) },
      ],
    });
  }

  /**
   * 장·절 추가·수정 대화상자(SRS-TXT-009).
   * @param {{ item?: any, at?: string, beforeId?: string|null }} o item = 수정, at = 이 문장 앞/뒤에 추가, beforeId = 이 항목 앞에 추가
   */
  async function chapterDialog(o) {
    const c = o.item;
    let level = c?.level ?? 1;
    if (!c) {
      const anchorId = o.at ? S.liveSentences(m).find((x) => x.s.id === o.at)?.para.id : o.beforeId;
      const k = m.items.findIndex((x) => x.id === anchorId);
      const prev = m.items.slice(0, k < 0 ? m.items.length : k).reverse().find((x) => x.kind === 'chapter');
      if (prev) level = prev.level;
    }
    let where = 'before';
    const title = h('input', { id: 'ch-title', class: 'input', maxlength: 200, value: c?.title ?? '' });
    const number = h('input', { id: 'ch-number', class: 'input', maxlength: 30, value: c?.number ?? '' });
    const seg = (label, opts, get, setv) => {
      const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
      const paint = () => replaceChildren(box, ...opts.map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(get() === v), onClick: () => { setv(v); paint(); } }, l)));
      paint();
      return h('div', { class: 'field' }, h('span', { class: 'label' }, label), box);
    };
    const ok = await confirmDialog({
      title: t(c ? 'struct.editChapter' : 'struct.addChapter'),
      content: h('div', { style: 'display: flex; flex-direction: column; gap: 12px' },
        o.at ? seg(t('struct.where'), [['before', t('struct.whereBefore')], ['after', t('struct.whereAfter')]], () => where, (v) => { where = v; }) : null,
        h('div', { class: 'field' }, h('label', { for: 'ch-number' }, t('struct.number'), h('span', { class: 'muted small' }, ` (${t('common.optional')})`)), number),
        h('div', { class: 'field' }, h('label', { for: 'ch-title' }, t('struct.chapterTitle')), title),
        seg(t('struct.levelLabel'), [1, 2, 3].map((n) => [n, t('struct.level', { n })]), () => level, (v) => { level = v; })),
      confirmLabel: t(c ? 'common.save' : 'struct.add'),
      onConfirm: () => { if (!title.value.trim() && !number.value.trim()) { title.focus(); return false; } return true; },
    });
    if (!ok) return;
    if (c) {
      apply(() => {
        S.updateChapter(m, c.id, { title: title.value, number: number.value });
        const cur = /** @type {any} */ (m.items.find((x) => x.id === c.id));
        while (cur.level !== level && S.shiftLevel(m, c.id, level > cur.level ? 1 : -1)) { /* 한 단계씩 */ }
      });
      if (c.level !== level && /** @type {any} */ (m.items.find((x) => x.id === c.id))?.level !== level) toast(t('struct.demoteLimit'));
      return;
    }
    let id = null;
    const val = { level, number: number.value, title: title.value };
    apply(() => { id = o.at ? S.insertChapterAt(m, val, o.at, /** @type {any} */ (where)) : S.addChapter(m, val, o.beforeId ?? null); });
    sel = new Set();
    selCh = null;
    render();
    toast(t('struct.chapterAdded'));
    if (id) list.querySelector(`.st-ch[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * 본문 추가(SRS-TXT-015): 등록 화면처럼 텍스트를 붙여 넣으면 문단·문장으로 나눠(장·절 자동 인식 선택) 원하는 위치에 넣는다.
   * @param {string} [afterId] 이 문장 뒤를 기본 위치로(문장 더보기에서 열었을 때)
   */
  async function addTextDialog(afterId) {
    let where = afterId ? 'after' : 'end';
    let detect = true;
    let parsed = null;
    const ta = h('textarea', { id: 'st-add-text', class: 'textarea', lang: 'en', spellcheck: 'false', rows: 8, maxlength: LIMITS.textMax + 1, 'aria-describedby': 'st-add-count' });
    const count = h('p', { id: 'st-add-count', class: 'small muted', style: 'margin: 0', 'aria-live': 'polite' });
    let timer = 0;
    const update = () => {
      clearTimeout(timer);
      const len = ta.value.length;
      if (len > LIMITS.textMax) { parsed = null; count.textContent = t('register.err.tooLong', { max: LIMITS.textMax.toLocaleString() }); count.style.color = 'var(--err-ink)'; return; }
      count.style.color = '';
      // 긴 붙여 넣기에서도 입력이 끊기지 않게 잠시 멈춘 뒤 나눈다.
      timer = setTimeout(() => {
        parsed = ta.value.trim() ? structureText(ta.value, { detect }) : null;
        const chapters = parsed ? parsed.paragraphs.filter((p) => p.block_type === 'heading').length : 0;
        count.textContent = parsed ? [t('register.preview', { paragraphs: parsed.paragraphCount, sentences: parsed.sentenceCount }), chapters ? t('struct.addTextChapters', { n: chapters }) : ''].filter(Boolean).join(' · ') : '';
      }, 200);
    };
    ta.addEventListener('input', update);
    // 문장부호 뒤 띄어쓰기는 입력을 마쳤을 때(포커스를 떠날 때·붙여 넣은 직후) 고친다. 입력 중에 고치면 커서가 튄다.
    const tidy = () => { const v = fixPunctSpacing(ta.value); if (v !== ta.value) { ta.value = v; update(); } };
    ta.addEventListener('blur', tidy);
    ta.addEventListener('paste', () => setTimeout(tidy, 0));
    const seg = (opts) => {
      const box = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': t('struct.where') });
      const paint = () => replaceChildren(box, ...opts.map(([v, l]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(where === v), onClick: () => { where = v; paint(); } }, l)));
      paint();
      return h('div', { class: 'field' }, h('span', { class: 'label' }, t('struct.where')), box);
    };
    const whereOpts = [
      ...(afterId ? [['after', t('struct.whereAfter')]] : []),
      ['start', t('struct.addTextStart')], ['end', t('struct.addTextEnd')],
    ];
    const content = h('div', { style: 'display: flex; flex-direction: column; gap: 12px' },
      h('p', { class: 'small muted', style: 'margin: 0' }, t('struct.addTextHint')),
      h('div', { class: 'field' }, h('label', { for: 'st-add-text' }, t('struct.addTextLabel')), ta, count),
      h('label', { class: 'toggle' }, t('struct.addTextDetect'),
        h('input', { type: 'checkbox', checked: true, onChange: (e) => { detect = e.target.checked; update(); } })),
      seg(whereOpts));
    queueMicrotask(() => ta.focus());
    const ok = await confirmDialog({
      title: t('struct.addText'),
      content,
      confirmLabel: t('struct.add'),
      onConfirm: () => {
        clearTimeout(timer);
        ta.value = fixPunctSpacing(ta.value);
        if (ta.value.length > LIMITS.textMax) return false;
        parsed = ta.value.trim() ? structureText(ta.value, { detect }) : null;
        if (!parsed?.sentenceCount) { toast(t('struct.addTextEmpty')); ta.focus(); return false; }
        return true;
      },
    });
    if (!ok || !parsed) return;
    const at = where === 'after' && afterId ? { after: afterId } : /** @type {'start'|'end'} */ (where === 'after' ? 'end' : where);
    let res = { items: [], sentences: [] };
    apply(() => { res = S.insertParagraphs(m, parsed.paragraphs, at); });
    sel = new Set();
    selCh = null;
    render();
    toast(t('struct.addTextDone', { paragraphs: parsed.paragraphCount, sentences: parsed.sentenceCount }));
    if (res.items[0]) list.querySelector(`[data-id="${res.items[0]}"]`)?.scrollIntoView({ block: 'start' });
  }

  // ---------- 휴지통(SRS-TXT-013) ----------
  function openTrash() {
    let untrack = () => {};
    const close = () => { if (!scrim.isConnected) return; untrack(); scrim.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const body = h('div', { class: 'trash-list' });
    const fmt = (iso) => new Date(iso).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });
    const paint = () => replaceChildren(body, ...(m.trash.length ? [...m.trash].reverse().map((x) => h('div', { class: 'trash-item' },
      h('p', { lang: 'en', style: 'margin: 0' }, x.text),
      h('div', { class: 'row' }, h('span', { class: 'small muted', style: 'flex: 1' }, t('struct.deletedAt', { date: fmt(x.deleted_at) })),
        h('button', { class: 'btn small-btn', onClick: () => { apply(() => S.restoreSentence(m, x.id)); sel = new Set([x.id]); render(); paint(); toast(t('struct.restored')); } }, t('struct.restore')),
        h('button', { class: 'btn small-btn danger-text', onClick: async () => {
          if (!(await confirmDialog({ title: t('struct.purgeTitle'), body: t('struct.purgeBody'), confirmLabel: t('struct.purge'), danger: true }))) return;
          apply(() => S.purgeSentence(m, x.id)); paint();
        } }, t('struct.purge'))))) : [h('p', { class: 'muted', style: 'margin: 0' }, t('struct.trashEmpty'))]));
    paint();
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('struct.trashTitle') },
      h('h2', null, t('struct.trashTitle')),
      h('p', { class: 'small muted sheet-sub' }, t('struct.trashHint', { days: S.TRASH_DAYS })),
      body,
      h('button', { class: 'sheet-item muted', onClick: close }, t('common.close')));
    const scrim = h('div', { class: 'sheet-scrim', onClick: (e) => { if (e.target === scrim) close(); } }, sheet);
    document.body.append(scrim);
    untrack = trackOverlay(close);
    document.addEventListener('keydown', onKey);
    sheet.querySelector('button')?.focus();
  }

  function jumpSuspect() {
    const live = S.liveSentences(m).filter((x) => S.isSuspect(x.s.text));
    if (!live.length) return;
    const cur = [...sel][0];
    const k = live.findIndex((x) => x.s.id === cur);
    const next = live[(k + 1) % live.length].s.id;
    sel = new Set([next]);
    render();
    const el = list.querySelector(`[data-id="${next}"]`);
    el?.scrollIntoView({ block: 'center' });
    focusSentence(next);
  }

  async function autoDetect() {
    if (!(await confirmDialog({ title: t('struct.detectTitle'), body: t('struct.detectBody'), confirmLabel: t('struct.detect') }))) return;
    let n = 0;
    apply(() => { n = S.redetect(m, (texts) => detectHeadings(texts, { useTitleHeuristic: true }).headings); });
    toast(t('struct.detected', { n }));
  }

  // ---------- 이탈·단축키 ----------
  setLeaveGuard(async () => {
    if (!saver.hasPending) return true;
    await saver.flush();
    return !saver.hasPending || confirmDialog({ title: t('editor.leaveTitle'), body: t('struct.leaveBody'), confirmLabel: t('editor.leave'), danger: true });
  });
  const onBeforeUnload = (e) => { if (saver.hasPending) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', onBeforeUnload);
  const onKey = (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === 's') { e.preventDefault(); saveNow(); }
    else if (k === 'z' && !e.shiftKey && !/** @type {HTMLElement} */ (e.target).closest?.('textarea, input')) { e.preventDefault(); doUndo(); }
  };
  document.addEventListener('keydown', onKey);

  page.append(
    h('p', { class: 'small muted', style: 'margin: 0' }, doc.title, ' · ', t('struct.hint')),
    h('div', { class: 'row', style: 'flex-wrap: wrap' },
      h('button', { class: 'btn small-btn', onClick: autoDetect }, t('struct.detect')),
      h('button', { class: 'btn small-btn', onClick: () => chapterDialog({ beforeId: m.items[0]?.id ?? null }) }, icon('plus', 16), t('struct.addChapter')),
      h('button', { class: 'btn small-btn', onClick: () => addTextDialog() }, icon('plus', 16), t('struct.addText')),
      suspectBtn, trashBtn),
    list);
  replaceChildren(main, appBar({ title: t('struct.title'), sub: statusEl, back: `#/doc/${documentId}`,
      actions: [undoBtn, h('button', { class: 'btn primary small-btn', 'aria-keyshortcuts': 'Control+S', onClick: saveNow }, t('common.save'))] }),
    page,
    bar,
  );
  render();
  if (S.purgeExpired(m)) saver.change(m);
  if (focusId) {
    list.querySelector(`[data-id="${focusId}"]`)?.scrollIntoView({ block: 'center' });
    focusSentence(focusId);
  }

  return () => {
    document.removeEventListener('keydown', onKey);
    removeEventListener('beforeunload', onBeforeUnload);
    saver.dispose();
  };
}
