/**
 * 배포용 정적 파일 모음(S8 배포): 앱 실행에 필요한 파일만 _site/로 복사한다(빌드·변환 없음).
 * 포함: index.html, sw.js, manifest.webmanifest, styles/, src/, vendor/, assets/.
 * 제외: tests/, docs/, tools/, .cache/, handoff.md 등 개발 파일.
 * 확인: 필수 파일 존재, 파일당 100MB 미만(GitHub Pages 제한), 상대 경로만 사용(하위 경로 배포 대비).
 * 사용: node tools/build-site.mjs [출력 폴더=_site]
 */
import { cpSync, rmSync, mkdirSync, writeFileSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2] || '_site';
const FILES = ['index.html', 'sw.js', 'manifest.webmanifest'];
const DIRS = ['styles', 'src', 'vendor', 'assets'];
const MAX_FILE = 100 * 1024 * 1024;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const f of FILES) cpSync(f, join(OUT, f));
for (const d of DIRS) cpSync(d, join(OUT, d), { recursive: true });
writeFileSync(join(OUT, '.nojekyll'), ''); // 밑줄로 시작하는 파일도 그대로 제공
// 배포 버전: 앱이 시작할 때 이 파일(캐시 거치지 않음)과 자기 버전을 비교해 새 버전이면 다시 불러온다.
const APP_VERSION = /APP_VERSION = '([^']+)'/.exec(readFileSync('src/data/version.js', 'utf8'))?.[1];
if (!APP_VERSION) throw new Error('APP_VERSION을 찾지 못함');
writeFileSync(join(OUT, 'version.json'), JSON.stringify({ version: APP_VERSION }) + '\n');

let count = 0, bytes = 0;
const problems = [];
const walk = (dir) => {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) { walk(p); continue; }
    count++;
    bytes += st.size;
    if (st.size >= MAX_FILE) problems.push(`100MB 이상: ${p}`);
    // 앱 코드가 사이트 루트 절대 경로를 쓰면 하위 경로(/<저장소>/) 배포에서 깨진다.
    if (/\.(m?js|html|css|webmanifest)$/.test(n) && !p.includes(`${OUT}/vendor/`)) {
      const text = readFileSync(p, 'utf8');
      if (/(?:import\s*\(|from\s+|fetch\(|href=|src=)\s*['"]\/(?!\/)/.test(text)) problems.push(`루트 절대 경로: ${p}`);
    }
  }
};
walk(OUT);
for (const f of FILES) if (!statSync(join(OUT, f), { throwIfNoEntry: false })) problems.push(`누락: ${f}`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${OUT}: 파일 ${count}개, ${(bytes / 1024 / 1024).toFixed(1)}MB`);
