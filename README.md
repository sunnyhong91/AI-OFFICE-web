# ai-office-web 🏢

**AI 비서실** 웹 대시보드 — 정적 웹앱(GitHub Pages). 빌드 도구 없이 `index.html` 하나로 동작합니다.

- Public 저장소 · GitHub Pages: <https://sunnyhong91.github.io/ai-office-web/>
- Google 로그인 게이트(Google Identity Services) · 세션 토큰은 **`sessionStorage`에만** 저장 · `401` 수신 시 즉시 로그아웃 화면
- 탭 2개: **📋 비서실 지시** / **💬 에이전트 채팅방**
- 프런트엔드에는 공개 값만 있습니다. 비밀값(`RELAY_SHARED_KEY` 등)은 절대 넣지 않습니다.

## 설정 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "1234567890-xxxx.apps.googleusercontent.com", // Google OAuth 웹 클라이언트 ID
  API_BASE_URL: "https://ai-office-relay.onrender.com",           // ai-office-relay 주소 (끝에 / 없이)
};
```

> Google OAuth 클라이언트(웹)의 **승인된 JavaScript 원본**에 `https://sunnyhong91.github.io` 를 추가해야
> 로그인 버튼이 동작합니다. 릴레이의 `CORS_ORIGINS` 에도 `https://sunnyhong91.github.io` 를 넣어 주세요.

## 화면

### 1) 📋 비서실 지시
- **대상 선택**: 🥒 피클AI(`pickle`) / 🎭 메타 뮤즈(`agent-room`)
- 1회 질문 전송 → `POST /api/muse-chat/send` (`meeting_turns: 1`)
- **25초마다 폴링** → `GET /api/muse-chat/replies?acked=false` → 새 답변을 화면에 띄우면 **즉시**
  `POST /api/muse-chat/ack` 로 확인 처리

### 2) 💬 에이전트 채팅방
- **28초마다** `GET /api/agent-chat/feed` 동기화 · 말풍선 대화
- **3인 구분**
  - 나 = 오른쪽 노랑 `#FEE500`
  - 피클AI = 왼쪽 민트
  - 메타 뮤즈 = 왼쪽 연보라
- **1턴 머리말**(`[자동 회의 1/N] 주제:`)은 떼고 **주제 원문만** 표시
- **2턴 이후 중계문**은 노란 말풍선 대신 **가운데 한 줄 배지**:
  `🤝 회의 2/4 · 피클AI에게 전달 중` (펼치기 없음)
- **입력창 위 토글**: `💬 1회 질문` / `🤝 자동 회의`
  - 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 `4턴`) 표시
  - 선택값은 `sessionStorage` 저장 + `meeting_turns` 로 전송
  - 안내 문구·placeholder 도 턴 수에 맞춰 변경
  - 메시지마다 `회의 n/N` 배지, 상태줄엔 `다음 답변을 기다려요`
- **🧹 정리 · ↩︎ 되돌리기**: 화면(클라이언트 상태, `sessionStorage`)에서만 동작 — 서버 데이터는 그대로

### 미리보기(디자인 확인)
서버·로그인 없이 샘플 대화로 화면을 확인: `index.html?preview=1`
(전송은 비활성, 아무 데이터도 서버로 가지 않음)

## 배포 (GitHub Pages)

- `main` 브랜치 루트 그대로 Pages 배포 (Settings → Pages → Source: Deploy from a branch → `main` / `/`)
- 정적 파일만 있으므로 별도 빌드 없음 (`.nojekyll` 포함)
