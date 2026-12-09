/**
 * 잠금 화면·알림 영역 재생 제어(SRS-AUD-014, Media Session API).
 * 현재 문장(제목 = 문장 앞부분, 아티스트 = 문서 제목, 앨범 = 반복 회차)과 재생/일시정지/이전·다음 문장 제어를 연결한다.
 * 기기 내 모델·캐시 음성은 <audio> 요소로 재생하므로 화면이 꺼져도 브라우저가 미디어 재생으로 이어 간다.
 * 브라우저 내장 TTS(Web Speech)는 미디어 재생이 아니어서 백그라운드 재생이 보장되지 않는다(화면에서 안내).
 */

/** 제목에 쓸 문장 앞부분 길이(자). */
export const MEDIA_TITLE_MAX = 80;

/** 문장 → 잠금 화면 제목(길면 줄임). */
export function mediaTitle(text, max = MEDIA_TITLE_MAX) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * 재생기에 Media Session을 연결한다. 지원하지 않는 브라우저에서는 아무것도 하지 않는다.
 * @param {{ album: string, onPlay: () => void, onPause: () => void, onPrev: () => void, onNext: () => void, onStop: () => void }} h
 * @param {any} [nav] 시험용 주입(기본: navigator)
 * @returns {{ update: (s: { state: 'idle'|'playing'|'paused', item: { text: string } | null, round?: number, rounds?: number, artist?: string }) => void, dispose: () => void }}
 */
export function bindMediaSession(h, nav = globalThis.navigator) {
  const ms = nav?.mediaSession;
  if (!ms) return { update() {}, dispose() {} };
  const MM = globalThis.MediaMetadata;
  const actions = { play: h.onPlay, pause: h.onPause, previoustrack: h.onPrev, nexttrack: h.onNext, stop: h.onStop };
  for (const [a, fn] of Object.entries(actions)) {
    try { ms.setActionHandler(a, () => fn()); } catch { /* 지원하지 않는 동작 */ }
  }
  return {
    update(s) {
      ms.playbackState = s.state === 'playing' ? 'playing' : s.state === 'paused' ? 'paused' : 'none';
      if (!s.item) { ms.metadata = null; return; }
      const album = s.rounds === 0 ? `${h.album} · ${s.round}/∞` : s.rounds > 1 ? `${h.album} · ${s.round}/${s.rounds}` : h.album;
      const meta = { title: mediaTitle(s.item.text), artist: s.artist || '', album };
      ms.metadata = MM ? new MM(meta) : meta;
    },
    dispose() {
      for (const a of Object.keys(actions)) { try { ms.setActionHandler(a, null); } catch { /* 무시 */ } }
      ms.metadata = null;
      ms.playbackState = 'none';
    },
  };
}
