/**
 * 뷰어에서 읽은 시간(SRS-STA-012): 독해도 학습이므로 패키지 학습 시간·일별 학습 시간에 넣는다.
 * 학습 이력에 method 'read' 레코드로 남긴다(content_id 없음, package_id·document_id). 복습 일정의 마지막 학습일에서는 뺀다
 * (packageReview.js). 이력 저장은 addHistory로 해서 일별 요약(stat_daily)을 같은 트랜잭션에서 갱신한다.
 */
import { newId } from '../data/index.js';
import { addHistory } from './store.js';

/** 이보다 짧게 머문 기록은 남기지 않는다(초). */
export const READ_MIN_SECONDS = 5;
/** 학습 방식 이름(통계 필터). */
export const READ_METHOD = 'read';

/**
 * 읽은 시간 이력 레코드.
 * @param {{ packageId: string, documentId: string, name: string, startedAt: string, endedAt: string, seconds: number }} p
 */
export function buildReadRecord(p) {
  return {
    id: newId(), content_id: null, package_id: p.packageId, document_id: p.documentId, method: READ_METHOD, step_id: null,
    content_name_snapshot: p.name, target_ids: [], score: null, started_at: p.startedAt, ended_at: p.endedAt,
    active_seconds: Math.round(p.seconds), result_json: {},
  };
}

/**
 * 읽은 시간을 기록한다(짧으면 건너뜀).
 * @param {Parameters<typeof buildReadRecord>[0]} p
 * @returns {Promise<boolean>} 기록했는지
 */
export async function recordReading(p) {
  if (!(p.seconds >= READ_MIN_SECONDS)) return false;
  await addHistory([buildReadRecord(p)]);
  return true;
}
