/**
 * 서비스 워커: 오프라인 기동(SRS-SYS-004).
 * - 같은 출처 파일: stale-while-revalidate. 첫 방문 때 불러온 모든 모듈이 캐시되고, 다음 방문 때 새 버전을 받아 둔다.
 * - Google Fonts: 캐시 우선.
 * - 외부 API(TTS·STT 등)는 캐시하지 않는다.
 * 캐시 구조를 바꿀 때만 CACHE 이름을 올린다(파일 수정만으로는 올릴 필요 없음).
 */
const CACHE = 'recitation-v1';
const SHELL = ['./', './index.html', './manifest.webmanifest', './styles/app.css', './src/main.js', './assets/icons/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin !== self.location.origin && !isFont) return;

  if (isFont) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy));
      return res;
    })));
    return;
  }

  // 화면 이동 요청은 앱 셸로 응답(해시 라우팅이라 경로는 항상 index.html).
  const key = req.mode === 'navigate' ? './index.html' : req;
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const hit = await c.match(key);
    const fresh = fetch(req).then((res) => {
      if (res.ok) c.put(key, res.clone());
      return res;
    }).catch(() => hit);
    return hit || fresh;
  }));
});
