/**
 * 바로 학습 시작: 완료한 암송 콘텐츠가 없는 패키지에 추천 코스(자동 생성 기본값, SRS-CNT-020)를 한 번에 만든다.
 * 편집 모드를 거치지 않고 학습을 시작하게 해 첫 학습까지의 단계를 줄인다(1탭).
 */
import { t } from '../../core/i18n.js';
import { loadPackageText, loadDocument, registerText } from '../../document/index.js';
import { planAuto, autoCompositions, createAutoContents, AUTO_LIMITS } from '../../learning/index.js';
import { newId } from '../../data/index.js';

/**
 * 패키지 문서 전체로 기본 한도의 암송 콘텐츠를 만든다.
 * @param {string} packageId
 * @returns {Promise<string[]>} 만든 콘텐츠 ID(문서 순). 문장이 없으면 빈 배열
 */
export async function quickStartContents(packageId) {
  const ctx = await loadPackageText(packageId);
  if (!ctx) return [];
  const data = await loadDocument(ctx.doc.id);
  if (!data) return [];
  const plan = planAuto(data.items, { bigMax: AUTO_LIMITS.bigMax, smallMax: AUTO_LIMITS.smallMax });
  if (!plan.length) return [];
  const comps = autoCompositions(plan, { packageId, fallbackName: ctx.pkg.name || ctx.doc.title, batch: newId(), rate: AUTO_LIMITS.rate, label: t });
  return createAutoContents(comps, ctx.order);
}

/** 체험용 샘플 글(퍼블릭 도메인: 링컨, 게티즈버그 연설, 1863). */
export const SAMPLE = {
  title: 'The Gettysburg Address',
  author: 'Abraham Lincoln',
  source: 'Public domain (1863)',
  text: `Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.

Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure. We are met on a great battle-field of that war. We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live. It is altogether fitting and proper that we should do this.

But, in a larger sense, we can not dedicate, we can not consecrate, we can not hallow this ground. The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract. The world will little note, nor long remember what we say here, but it can never forget what they did here.

It is for us the living, rather, to be dedicated here to the unfinished work which they who fought here have thus far so nobly advanced. It is rather for us to be here dedicated to the great task remaining before us, that from these honored dead we take increased devotion to that cause for which they gave the last full measure of devotion, that we here highly resolve that these dead shall not have died in vain, that this nation, under God, shall have a new birth of freedom, and that government of the people, by the people, for the people, shall not perish from the earth.`,
};

/**
 * 샘플 글을 등록하고 추천 코스를 만든다(첫 실행 체험).
 * @returns {Promise<{ packageId: string, contentIds: string[] }>}
 */
export async function startSample() {
  const r = await registerText({ text: SAMPLE.text, title: SAMPLE.title, author: SAMPLE.author, source: SAMPLE.source });
  return { packageId: r.packageId, contentIds: await quickStartContents(r.packageId) };
}
