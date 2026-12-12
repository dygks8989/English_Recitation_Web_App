/**
 * "암송 콘텐츠" 진입 대화상자(SRS-CNT-014): 학습 모드 / 편집 모드 선택.
 * 진입점: 문서 뷰어(선택 바·앱 바)와 라이브러리의 패키지 카드.
 */
import { t } from '../../core/i18n.js';
import { navigate } from '../../core/router.js';
import { listContents } from '../../learning/index.js';
import { openSheet, toast } from '../components/feedback.js';
import { icon } from '../components/icons.js';
import { quickStartContents } from '../components/quickStart.js';

/**
 * @param {{ pkg: any, title: string, selectionCount?: number }} p
 */
export async function openRecitationEntry(p) {
  const items = await listContents(p.pkg.id);
  const done = items.filter((x) => x.content.status === 'done');
  const recite = done.filter((x) => x.content.content_type === 'recitation').length;
  const quiz = done.length - recite;
  const drafts = items.filter((x) => x.content.status === 'draft' || x.draft).length;
  const canResume = done.some((x) => x.content.progress);
  const sel = p.selectionCount || 0;
  openSheet({
    title: t('entry.title'),
    sub: sel ? t('entry.subSelected', { title: p.title, count: sel }) : p.title,
    items: [
      {
        label: t(done.length ? 'entry.learn' : 'entry.quick'), icon: icon('play', 22), primary: true,
        desc: done.length
          ? t('entry.learnDesc', { recite, quiz }) + (canResume ? ' · ' + t('entry.resumable') : '')
          : t('entry.learnEmpty'),
        onSelect: async () => {
          if (done.length) { navigate(`/pkg/${p.pkg.id}/learn`); return; }
          // 완료 콘텐츠 0개: 추천 코스를 만들어 바로 첫 코스를 시작한다(편집 모드를 거치지 않음).
          try {
            const ids = await quickStartContents(p.pkg.id);
            if (!ids.length) { toast(t('entry.learnEmptyToast')); navigate(`/pkg/${p.pkg.id}/edit`); return; }
            toast(t('entry.quickDone', { count: ids.length }));
            navigate(`/study/${ids[0]}/restart`);
          } catch (err) { toast(err.key ? t(err.key, err.params) : t('error.save')); }
        },
      },
      {
        label: t('entry.edit'), icon: icon('edit', 22),
        desc: [sel ? t('entry.prefill', { count: sel }) : t('entry.editDesc'), drafts ? t('entry.drafts', { count: drafts }) : ''].filter(Boolean).join(' · '),
        onSelect: () => navigate(`/pkg/${p.pkg.id}/edit`),
      },
    ],
  });
}
