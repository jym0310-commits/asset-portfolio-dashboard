# 자산 포트폴리오 대시보드

개인 자산(현금/부동산/코인/주식/보험)을 한눈에 관리하는 웹 대시보드.

## 스택
- 백엔드: Node.js (Express)
- DB: SQLite
- 프론트엔드: HTML/CSS/JS
- 국내+해외 주식 시세: 한국투자증권(KIS) Open API
- 코인 시세: Upbit API

## 폴더 구조
```
backend/    Node.js 서버, DB, 외부 API 연동, 스케줄러
frontend/   정적 대시보드 (HTML/CSS/JS)
```

## 실행 방법
```
cd backend
npm install
npm run dev
```
## 배포 방법
git add .
git commit -m "수정내용"
git push
## 2027-01 모바일·보안 업데이트
- 계정별 요청 헤더와 공유 읽기/수정 권한을 서버에서 검증합니다. 이전 앱을 사용 중이라면 온라인에서 새로고침하세요.
- 거래 및 보유수량 변경은 DB 트랜잭션으로 묶으며, 이전에 수동 보정된 원장과 확인되지 않은 과거 매도 환율은 임의로 덮어쓰지 않습니다.
- 신규 USD 거래는 확인된 거래일 환율을 입력할 수 있습니다. 환율이 미확인인 과거 거래는 추정치/미확인으로 표시합니다.
- 테스트: cd backend && npm test (인메모리 SQLite와 모의 OAuth만 사용, 운영 DB에 접속하지 않음).
- 소셜 로그인: 운영 환경 변수에 OAUTH_PUBLIC_ORIGIN(웹사이트 origin), PORTFOLIO_GOOGLE_CLIENT_ID, PORTFOLIO_GOOGLE_CLIENT_SECRET, PORTFOLIO_KAKAO_CLIENT_ID, PORTFOLIO_KAKAO_CLIENT_SECRET를 설정하세요. 각 제공자에 동일 origin의 /api/auth/oauth/google/callback 및 /api/auth/oauth/kakao/callback을 등록하며, 카카오 OIDC 활성화가 필요합니다. 앱 키/비밀값은 GitHub에 올리지 않습니다.
- 기존 이메일 로그인 후 로그인 연결 메뉴에서 현재 비밀번호로 재인증하여 한 번 연결합니다. 같은 이메일만으로 계정을 자동 결합하지 않습니다. 미설정 제공자는 표시되지 않습니다.

- 신규 회원은 회원가입 탭에서 약관 동의 후 Google/카카오 OIDC로 별도 계정을 생성할 수 있습니다. 기존 이메일 계정 자동병합 금지, 공유용 주소 및 마지막 로그인 수단 보호.
- 공유 미리보기: index/login OG 메타와 개인정보 없는 1200×630 브랜드 PNG.


### 순자산·결산·시세 업데이트
- 기존 자산·거래 데이터는 유지됩니다. 부채는 날짜별로 별도 기록하며 기존 음수 자산에 반영된 부채는 다시 차감하지 않습니다.
- 월별 결산은 정확한 기준일 기록이나 사용자가 확인한 금액을 사용합니다. 확인되지 않은 기여금·손익·환율·기타 금액은 미확인/미분류로 표시하며 마감 후 기존 기록을 바꾸지 않습니다.
- 주식과 코인은 시세 출처와 조회 시간, 갱신 실패 및 추정값을 표시합니다. 코인 평가금액과 거래 원장 실현손익 흐름은 별개입니다. 과거 미실현 손익을 임의 추정하지 않습니다.
