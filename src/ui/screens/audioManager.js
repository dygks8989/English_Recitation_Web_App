/**
 * 음성 파일 관리(SRS-MP3-007, SRS-SEC-009 음성 캐시, SRS-TXT-011 ③): 설정 > 저장 · 백업 > 음성 파일 관리.
 * 문서별 묶음(개수·용량), 문장 WAV/MP3·범위 MP3 개별 선택 삭제, 문서 전체·전체·오래된 음성 삭제.
 * 지운 음성은 다음 재생·MP3 요청 때 다시 만든다.
 */
import { h, replaceChildren } from '../../core/dom.js';
import { renderTicket } from '../../core/router.js';
import { t } from '../../core/i18n.js';
import { listAudioInventory, deleteAudio, findModel } from '../../audio/index.js';
import { log } from '../../data/index.js';
import { appBar } from '../components/shell.js';
import { toast, confirmDialog } from '../components/feedback.js';

/** 용량 표시: 1MB 미만은 KB, 이상은 MB(소수 한 자리). @param {number} n 바이트 */
export const sizeText = (n) => (n < 1048576 ? t('audioMgr.kb', { n: Math.max(n ? 1 : 0, Math.round(n / 1024)) })
  : n < 1073741824 ? t('audioMgr.mb', { n: (n / 1048576).toFixed(1) }) : t('audioMgr.gb', { n: (n / 1073741824).toFixed(1) }));

/** 문장 텍스트 미리보기(최대 60자). */
const excerpt = (s) => (s.length > 60 ? s.slice(0, 59) + '…' : s);

/** @param {HTMLElement} main */
export async function renderAudioManager(main) {
  const current = renderTicket();
  const rerender = () => renderAudioManager(main);
  const groups = await listAudioInventory();
  const total = groups.reduce((a, g) => ({ count: a.count + g.count, size: a.size + g.size, staleCount: a.staleCount + g.staleCount, staleSize: a.staleSize + g.staleSize }),
    { count: 0, size: 0, staleCount: 0, staleSize: 0 });
  const picked = new Set();
  const itemById = new Map(groups.flatMap((g) => g.items.map((it) => [it.id, it])));

  const groupTitle = (g) => (g.documentId ? g.title ?? t('audioMgr.deletedDoc') : t('audioMgr.noDoc'));
  const itemLabel = (it) => {
    const where = it.kind === 'range' && it.seq != null ? t('audioMgr.range', { a: it.seq, b: it.seqTo })
      : it.seq != null ? t('audioMgr.sentence', { n: it.seq }) : it.sentenceId ? t('audioMgr.goneSentence') : t('audioMgr.other');
    return `${where} · ${t(`audioMgr.kind.${it.kind}`)} · ${findModel(it.voice)?.name || it.voice}`;
  };

  /** 확인 후 삭제한다. */
  async function remove(ids, title, body) {
    if (!ids.length) return;
    const ok = await confirmDialog({ title, body, confirmLabel: t('audioMgr.delete'), danger: true });
    if (!ok) return;
    const r = await deleteAudio(ids);
    log('INFO', 'op', 'audio deleted', { count: r.count, bytes: r.size });
    toast(t('audioMgr.deleted', { n: r.count, size: sizeText(r.size) }));
    rerender();
  }
  const sumSize = (ids) => ids.reduce((s, id) => s + (itemById.get(id)?.size || 0), 0);

  // 선택 삭제 막대
  const selText = h('span', { style: 'flex: 1', role: 'status' });
  const selBar = h('div', { class: 'selbar vocab-selbar', hidden: true }, selText,
    h('button', { class: 'btn ghost', style: 'min-height: 40px', onClick: () => { picked.clear(); for (const b of main.querySelectorAll('.audio-item input')) b.checked = false; paintSel(); } }, t('audioMgr.clearSel')),
    h('button', { class: 'btn danger', style: 'min-height: 40px', onClick: () => {
      const ids = [...picked];
      remove(ids, t('audioMgr.delSelTitle', { n: ids.length }), t('audioMgr.delBody', { n: ids.length, size: sizeText(sumSize(ids)) }));
    } }, t('audioMgr.deleteSel')));
  function paintSel() {
    selBar.hidden = !picked.size;
    selText.textContent = t('audioMgr.selected', { n: picked.size, size: sizeText(sumSize([...picked])) });
  }

  const summary = h('section', { class: 'card stack', style: 'gap: 12px' },
    h('div', { class: 'row', style: 'gap: 8px; align-items: baseline' },
      h('strong', { style: 'flex: 1', id: 'audio-total' }, t('audioMgr.total', { n: total.count, size: sizeText(total.size) })),
      h('button', { class: 'btn danger', style: 'min-height: 40px', disabled: !total.count,
        onClick: () => remove(groups.flatMap((g) => g.items.map((it) => it.id)), t('audioMgr.delAllTitle'), t('audioMgr.delBody', { n: total.count, size: sizeText(total.size) })) }, t('audioMgr.deleteAll'))),
    total.staleCount ? h('div', { class: 'row', style: 'gap: 8px' },
      h('span', { class: 'small', style: 'flex: 1', id: 'audio-stale' }, t('audioMgr.stale', { n: total.staleCount, size: sizeText(total.staleSize) })),
      h('button', { class: 'btn', style: 'min-height: 40px',
        onClick: () => remove(groups.flatMap((g) => g.items.filter((it) => it.stale).map((it) => it.id)), t('audioMgr.delStaleTitle'), t('audioMgr.delStaleBody', { n: total.staleCount, size: sizeText(total.staleSize) })) }, t('audioMgr.deleteStale'))) : null,
    h('p', { class: 'small muted', style: 'margin: 0' }, t('audioMgr.hint')));

  const list = groups.map((g) => h('section', { class: 'card audio-group', 'data-doc': g.documentId || '' },
    h('div', { class: 'row', style: 'gap: 8px' },
      h('div', { style: 'flex: 1; min-width: 0' },
        h('h2', { style: 'margin: 0; font-size: 15px' }, groupTitle(g)),
        h('span', { class: 'small muted' }, t('audioMgr.groupMeta', { n: g.count, size: sizeText(g.size) }),
          g.staleCount ? h('span', { class: 'chip warn small-chip' }, t('audioMgr.staleChip', { n: g.staleCount })) : null)),
      h('button', { class: 'btn', style: 'min-height: 40px',
        onClick: () => remove(g.items.map((it) => it.id), t('audioMgr.delDocTitle', { title: groupTitle(g) }), t('audioMgr.delBody', { n: g.count, size: sizeText(g.size) })) }, t('audioMgr.deleteDoc'))),
    h('details', null, h('summary', { class: 'small' }, t('audioMgr.showItems', { n: g.count })),
      h('ul', { class: 'audio-items' }, g.items.map((it) => h('li', null,
        h('label', { class: 'audio-item' },
          h('input', { type: 'checkbox', value: it.id, onChange: (e) => { if (e.currentTarget.checked) picked.add(it.id); else picked.delete(it.id); paintSel(); } }),
          h('span', { style: 'flex: 1; min-width: 0' },
            h('span', { class: 'small' }, itemLabel(it), it.stale ? h('span', { class: 'chip warn small-chip' }, t('audioMgr.staleOne')) : null),
            it.text ? h('span', { class: 'small muted audio-text', lang: 'en' }, excerpt(it.text)) : null),
          h('span', { class: 'small muted' }, sizeText(it.size)))))))));

  if (!current()) return; // 그리는 동안 다른 화면으로 이동함
  replaceChildren(main, appBar({ title: t('audioMgr.title'), back: '#/settings' }),
    h('div', { class: 'page' }, summary,
      list.length ? list : h('div', { class: 'empty' }, h('h2', null, t('audioMgr.empty')), h('p', { class: 'muted', style: 'margin: 0' }, t('audioMgr.emptyBody')))),
    selBar,
  );
}
