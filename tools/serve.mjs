// 개발용 정적 서버. 사용: node tools/serve.mjs [port]
// localhost는 보안 컨텍스트이므로 서비스 워커·IndexedDB가 HTTPS 없이 동작한다.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.argv[2] || process.env.PORT || 5173);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

/** 요청 경로를 저장소 루트 안의 파일 경로로 바꾼다(루트 밖 접근 차단). */
function resolvePath(urlPath) {
  const p = normalize(join(ROOT, decodeURIComponent(urlPath.split('?')[0])));
  if (!p.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep) && p !== ROOT) return null;
  return p;
}

createServer(async (req, res) => {
  // 배포본의 version.json(tools/build-site.mjs가 만듦)을 개발 서버에서는 version.js로 바로 만든다.
  if (req.url.split('?')[0] === '/version.json') {
    const src = await readFile(join(ROOT, 'src/data/version.js'), 'utf8');
    res.writeHead(200, { 'Content-Type': TYPES['.json'], 'Cache-Control': 'no-store' })
      .end(JSON.stringify({ version: /APP_VERSION = '([^']+)'/.exec(src)?.[1] }));
    return;
  }
  let file = resolvePath(req.url === '/' ? '/index.html' : req.url);
  if (!file) { res.writeHead(403).end(); return; }
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache',
      // 배포본의 서비스 워커와 같은 교차 출처 격리(기기 내 음성 합성 멀티스레드)
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless',
      // 스모크 시험이 큰 모델 파일을 Hugging Face 대신 .cache/에서 받게 한다(교차 출처 fetch)
      ...(req.url.startsWith('/.cache/') ? { 'Access-Control-Allow-Origin': '*' } : {}) });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
  }
}).listen(PORT, () => console.log(`http://localhost:${PORT}/`));
