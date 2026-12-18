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

// ---------- 매일 학습 알림(SRS-STA-014) ----------
// 설치된 앱에서 Chrome이 주기적 동기화로 깨우면, 알림 켬 · 정한 시각 지남 · 오늘 학습 안 함 · 오늘 아직 안 알림일 때 한 번 알린다.
// 규칙은 src/learning/reminder.js reminderDue와 같다(서비스 워커는 classic이라 모듈을 가져오지 못해 여기 다시 쓴다).
const REMINDER_TAG = 'daily-reminder';
const DB_NAME = 'recitation';

const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** 앱 DB를 연다. 아직 없으면(앱을 한 번도 안 연 경우) 만들지 않고 null — 빈 DB를 만들면 앱의 스키마 생성이 꼬인다. */
function openAppDb() {
  return new Promise((resolve) => {
    const r = indexedDB.open(DB_NAME);
    r.onupgradeneeded = () => r.transaction.abort();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
}

async function remindIfDue() {
  const db = await openAppDb();
  if (!db) return;
  try {
    if (!db.objectStoreNames.contains('settings') || !db.objectStoreNames.contains('stat_daily')) return;
    const tx = db.transaction(['settings', 'stat_daily'], 'readonly');
    const st = tx.objectStore('settings');
    const [en, tm, last] = await Promise.all(['notify.daily', 'notify.time', 'notify.lastShown'].map((k) => req2p(st.get(k))));
    const now = new Date();
    const today = day(now);
    if (!en?.value || last?.value === today) return;
    const [hh, mm] = String(tm?.value || '20:00').split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() < hh * 60 + (mm || 0)) return;
    // 학습한 날: 세션·단어 학습·학습 시간 중 하나라도 있는 날(stats.js studyStreak와 같은 기준). 연속 일수는 문구용.
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 400);
    const rows = await req2p(tx.objectStore('stat_daily').index('day').getAll(IDBKeyRange.bound(day(from), today)));
    const studied = new Set(rows.filter((r) => (r.sessions || 0) > 0 || (r.word_sessions?.length || 0) > 0 || (r.seconds || 0) > 0).map((r) => r.day));
    if (studied.has(today)) return;
    let streak = 0;
    const cur = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    while (studied.has(day(cur))) { streak++; cur.setDate(cur.getDate() - 1); }
    // 문구는 앱과 같은 ko.json(캐시에 있으면 캐시, 없으면 네트워크).
    let ko = {};
    try { ko = await ((await caches.match('./src/i18n/ko.json')) || (await fetch('./src/i18n/ko.json'))).json(); } catch { /* 기본 문구 */ }
    const body = streak ? String(ko['notify.bodyStreak'] || '').replace('{n}', String(streak)) : ko['notify.body'];
    await self.registration.showNotification(ko['notify.title'] || 'Study reminder', {
      body: body || '', tag: REMINDER_TAG, icon: './assets/icons/icon-192.png', badge: './assets/icons/icon-monochrome-512.png', data: { url: './#/' },
    });
    const w = db.transaction('settings', 'readwrite');
    w.objectStore('settings').put({ key: 'notify.lastShown', value: today, updated_at: now.toISOString() });
    await new Promise((res) => { w.oncomplete = res; w.onerror = res; });
  } finally {
    db.close();
  }
}

self.addEventListener('periodicsync', (e) => {
  if (e.tag === REMINDER_TAG) e.waitUntil(remindIfDue().catch(() => {}));
});

// 알림을 누르면 열려 있는 앱 창으로 가고, 없으면 새로 연다.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    const win = list.find((c) => c.url.startsWith(self.registration.scope));
    return win ? win.focus() : self.clients.openWindow(url);
  }));
});
