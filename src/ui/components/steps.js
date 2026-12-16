/**
 * 단계 표시 문자열 도우미(편집·학습 화면 공용).
 */
import { t } from '../../core/i18n.js';
import { formatRanges, getStepType } from '../../learning/index.js';

/** 단계 이름(이름을 지정하지 않으면 유형명, SRS-CNT-006). */
export const stepName = (step) => step.name?.trim() || t(`step.${step.step_type}`);

/** 원문자 번호가 붙은 유형명. 예: "③ 보며 따라 읽기" */
export const typeLabel = (typeId) => `${'①②③④⑤⑥⑦⑧⑨'[getStepType(typeId).no - 1]} ${t(`step.${typeId}`)}`;

/**
 * 대상 문장 표기. 예: "문장 1–3, 5"
 * @param {string[]} ids
 * @param {Map<string, number>} order 문장 ID → 문서 순번
 */
export function targetLabel(ids, order) {
  if (!ids.length) return t('editor.noTarget');
  const known = ids.map((id) => order.get(id)).filter((i) => i !== undefined);
  const missing = ids.length - known.length;
  return t('step.target', { ranges: formatRanges(known) }) + (missing ? ' · ' + t('step.missing', { count: missing }) : '');
}

/**
 * 편집 목록용 요약. 예: "문장 1–3 · 반복 2회 · 대기 ×1.5 · 녹음"
 * @param {any} step
 * @param {Map<string, number>} order
 */
export function stepSummary(step, order) {
  const s = step.settings;
  const type = getStepType(step.step_type);
  const parts = [targetLabel(step.sentence_ids, order)];
  if (s.repeat !== 1) parts.push(s.repeat === 0 ? t('step.repeatInf') : t('step.repeatN', { n: s.repeat }));
  if (type.wait) parts.push(t('step.waitN', { n: s.waitFactor.toFixed(1) }));
  if (!s.showText && type.showText) parts.push(t('step.hidden'));
  if (s.showText && !type.showText) parts.push(t('step.shown'));
  if (s.record && type.fields.includes('record')) parts.push(t('step.record'));
  if (s.unit === 'bundle' && step.sentence_ids.length > 1) parts.push(t('step.bundle'));
  if (type.fields.includes('unitRepeat') && (s.unitRepeat > 1 || s.listenFirst)) parts.push(t('step.unitRepeat', { n: s.unitRepeat + (type.wait && s.listenFirst ? 1 : 0) }) + (s.hideLast ? t('step.lastHidden') : ''));
  if (s.translate && type.fields.includes('translate')) parts.push(t('step.translate'));
  if (s.chunks && type.fields.includes('chunks')) parts.push(t('step.chunks'));
  if (s.preview && type.fields.includes('preview')) parts.push(t('step.preview'));
  if (type.evaluate) parts.push(t('step.pass', { n: s.passRate }));
  if (type.evaluate && s.hints.autoPlay) parts.push(t('step.autoPlay'));
  if (type.evaluate && s.allowSkip) parts.push(t('step.skip'));
  return parts.join(' · ');
}
