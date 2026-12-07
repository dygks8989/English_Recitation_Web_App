/**
 * 뷰어에서 고른 문장을 편집 모드로 넘기는 화면 간 임시 상태(SRS-CNT-014: 새 단계 대상 미리 채움).
 * 저장하지 않으며, 뷰어에서 선택을 바꾸거나 해제하면 갱신된다.
 */

/** @type {{ documentId: string, sentenceIds: string[] } | null} */
let pending = null;

/**
 * 뷰어 선택 문장을 기록한다(문서 순서).
 * @param {string} documentId
 * @param {string[]} sentenceIds
 */
export function setViewerSelection(documentId, sentenceIds) {
  pending = sentenceIds.length ? { documentId, sentenceIds: [...sentenceIds] } : null;
}

/**
 * 해당 문서의 뷰어 선택 문장(없으면 빈 배열).
 * @param {string} documentId
 */
export function getViewerSelection(documentId) {
  return pending && pending.documentId === documentId ? pending.sentenceIds : [];
}
