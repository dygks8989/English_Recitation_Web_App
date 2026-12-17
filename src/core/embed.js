/**
 * 화면 안 뷰어(요약정리의 "읽기" 창, v0.36.0). 요약정리 화면이 같은 앱을 `?embed=1#/doc/<문서 ID>`로 iframe에 띄운다.
 * 화면 안에서는 탭 바·뒤로 가기·안내·업데이트 확인·미리 준비처럼 앱 전체에 한 번만 할 일을 하지 않고,
 * 다른 화면으로 가는 이동과 "요약에 넣기"는 바깥 화면(호스트)에 메시지로 넘긴다.
 */

/** 화면 안 뷰어로 열렸는지(같은 출처 부모 창 안 + embed 표시). */
export const IS_EMBED = typeof window !== 'undefined' && window.parent !== window
  && new URLSearchParams(location.search).has('embed');

/** 메시지 구분자(같은 출처의 다른 메시지와 섞이지 않게). */
export const EMBED_MSG = 'recitation-embed';

/**
 * 바깥 화면에 알린다.
 * @param {{ type: 'sum-insert', text: string } | { type: 'navigate', hash: string }} msg
 */
export function sendToHost(msg) {
  if (IS_EMBED) window.parent.postMessage({ ...msg, app: EMBED_MSG }, location.origin);
}
