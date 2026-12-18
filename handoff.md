# 작업 인계(handoff)

> 다음 할 일만 적는다. 끝난 항목은 지운다(기록은 git log, 결정·구조·주의점은 CLAUDE.md).

## 다음 할 일 (앱 스토어 출시 준비 — 사용자 결정 대기 항목 먼저 확인)
1. 사용자 결정 대기: 앱 이름(후보 새김영어·입에붙다·Recito·따라새김), eSpeak NG(GPL-3.0) 대응(앱 소스를 GPL 호환 라이선스로 공개 / 사전 IPA 기반 발음 변환으로 교체), 수익화(1회 구매 Pro 등), 호스팅(개인 도메인 + Cloudflare Pages 등). 정해지면 이름은 CLAUDE.md "시작 화면" 항목대로 일괄 변경.
2. 약관 연락처: 지금은 GitHub 이슈(`legal.js` `CONTACT_URL`). 스토어 등록 전 사용자가 원하면 개발자 이메일로 바꾼다.
3. Play 콘솔용 공개 주소: 개인정보처리방침을 앱 없이 열리는 정적 페이지(`privacy.html`, ko.json 본문에서 `tools/build-site.mjs`가 생성)로도 낸다.
4. TWA 포장: Bubblewrap 설정(패키지명, 시작 화면 색·아이콘, 단색 아이콘, 공유 대상), `/.well-known/assetlinks.json`(도메인 루트 필요), 스토어 그래픽(512 아이콘·1024×500 대표 이미지·스크린샷).
