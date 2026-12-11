/**
 * 앱 버전(SRS-MNT 버전 관리). 배포할 때마다 올리고 CHANGELOG.md 맨 위 항목·package.json version과 맞춘다
 * (tests/version.test.js가 셋이 같은지 확인한다). 배포 묶음(tools/build-site.mjs)이 이 값으로 version.json을 만들고,
 * 앱은 시작할 때 서버의 version.json과 비교해 새 버전이면 캐시를 비우고 다시 불러온다(main.js).
 * 규칙: 기능 추가·변경 = 두 번째 자리, 버그 수정·문구 = 세 번째 자리.
 */
export const APP_VERSION = '0.17.0';
