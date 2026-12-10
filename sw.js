/**
 * 서비스 워커: 오프라인 기동(SRS-SYS-004).
 * - 같은 출처 파일: stale-while-revalidate. 첫 방문 때 불러온 모든 모듈이 캐시되고, 다음 방문 때 새 버전을 받아 둔다.
 * - Google Fonts: 캐시 우선.
 * - 외부 API(TTS·STT 등)는 캐시하지 않는다.
 * - 교차 출처 격리: 같은 출처 응답에 COOP same-origin·COEP credentialless를 붙인다(정적 호스팅은 헤더를 못 바꾸므로).
 *   격리되면 기기 내 음성 합성(onnxruntime-web)이 여러 스레드로 돈다(SharedArrayBuffer). 서비스 워커가 페이지를
 *   제어하기 시작한 다음 실행부터 적용되고, 그 전에는 단일 스레드로 동작한다.
 * - 공유 수신(SRS-DOC-002, Web Share Target): POST ./share-target의 파일·텍스트를 share-inbox 캐시에 넣고
 *   등록 화면(#/register/shared)으로 보낸다. 화면이 캐시에서 꺼내 처리한 뒤 지운다.
 * 캐시 구조를 바꿀 때만 CACHE 이름을 올린다(파일 수정만으로는 올릴 필요 없음).
 */
const CACHE = 'recitation-v1';
const SHARE_CACHE = 'share-inbox';
const SHELL = ['./', './index.html', './manifest.webmanifest', './styles/app.css', './src/main.js', './assets/icons/icon.svg',
  './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs']; // PDF 등록도 오프라인에서 되도록 미리 받는다(cmaps·글꼴은 쓸 때 캐시).

/** 같은 출처 응답에 격리 헤더를 붙인 사본(불투명·리디렉트 응답은 그대로). */
function isolate(res) {
  if (!res || res.type === 'opaque' || res.type === 'opaqueredirect' || res.status === 0) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** 공유받은 파일·텍스트를 share-inbox에 넣는다. */
async function receiveShare(req) {
  const form = await req.formData();
  const cache = await caches.open(SHARE_CACHE);
  for (const old of await cache.keys()) await cache.delete(old);
  let n = 0;
  const key = () => new Request(`./share-inbox/${Date.now()}-${n++}`);
  for (const f of form.getAll('files')) {
    if (typeof f === 'string') continue;
    await cache.put(key(), new Response(f, { headers: { 'content-type': f.type || 'application/octet-stream', 'x-kind': 'file', 'x-name': encodeURIComponent(f.name) } }));
  }
  const text = ['title', 'text', 'url'].map((k) => form.get(k)).filter((v) => typeof v === 'string' && v.trim()).join('\n\n');
  if (text) await cache.put(key(), new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-kind': 'text' } }));
  return Response.redirect('./#/register/shared', 303);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method === 'POST' && new URL(req.url).pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req).catch(() => Response.redirect('./#/register/file', 303)));
    return;
  }
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin !== self.location.origin && !isFont) return;
  if (url.pathname.endsWith('/version.json')) return; // 배포 버전 확인은 항상 네트워크로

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
    // 호스팅의 HTTP 캐시(GitHub Pages 10분)를 건너뛰고 서버에 다시 확인한다(바뀌지 않았으면 304라 가볍다).
    // 화면 이동 요청은 init을 줄 수 없어 그대로 보낸다.
    const fresh = (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' })).then((res) => {
      if (res.ok) c.put(key, res.clone());
      return res;
    }).catch(() => hit);
    return isolate(await (hit || fresh));
  }));
});
