// 잠금 화면 제어(SRS-AUD-014 ②): Media Session 메타데이터·재생 상태·제어 4종.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindMediaSession, mediaTitle } from '../src/audio/mediaSession.js';

test('TC-AUD-014 ②: 현재 문장 정보·재생 상태, 재생/일시정지/이전·다음 제어 연결', () => {
  const handlers = {};
  const ms = { setActionHandler: (a, fn) => { handlers[a] = fn; }, metadata: null, playbackState: 'none' };
  const calls = [];
  const m = bindMediaSession({ album: 'Gettysburg', onPlay: () => calls.push('play'), onPause: () => calls.push('pause'), onPrev: () => calls.push('prev'), onNext: () => calls.push('next'), onStop: () => calls.push('stop') }, { mediaSession: ms });
  for (const a of ['play', 'pause', 'previoustrack', 'nexttrack']) handlers[a]();
  assert.deepEqual(calls, ['play', 'pause', 'prev', 'next']);
  m.update({ state: 'playing', item: { text: 'Four score and seven years ago.' }, round: 2, rounds: 5, artist: 'Lincoln' });
  assert.equal(ms.playbackState, 'playing');
  assert.deepEqual({ ...ms.metadata }, { title: 'Four score and seven years ago.', artist: 'Lincoln', album: 'Gettysburg · 2/5' });
  m.update({ state: 'paused', item: { text: 'x' }, round: 3, rounds: 0 });
  assert.equal(ms.playbackState, 'paused');
  assert.equal(ms.metadata.album, 'Gettysburg · 3/∞');
  m.update({ state: 'idle', item: null });
  assert.equal(ms.playbackState, 'none');
  assert.equal(ms.metadata, null);
  m.dispose();
  assert.equal(handlers.play, null);
  // 미지원 브라우저: 아무 일도 하지 않는다.
  const none = bindMediaSession({ album: '', onPlay() {}, onPause() {}, onPrev() {}, onNext() {}, onStop() {} }, {});
  none.update({ state: 'playing', item: { text: 'a' } });
  assert.equal(mediaTitle('a'.repeat(100)).length, 80);
});
