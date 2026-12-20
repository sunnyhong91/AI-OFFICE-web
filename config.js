/* ─────────────────────────────────────────────────────────────
   AI 비서실 웹 대시보드 공개 설정
   - 여기에는 공개 값만 둡니다: Google OAuth 클라이언트 ID · 릴레이 API 주소
   - 비밀값(RELAY_SHARED_KEY, SESSION_SECRET 등)은 절대 넣지 마세요.
     비밀 키는 에이전트(피클AI·메타 뮤즈)와 Render 서버 환경변수에만 있습니다.
   ───────────────────────────────────────────────────────────── */
window.AI_OFFICE_CONFIG = {
  // Google Identity Services 웹 클라이언트 ID (예: "123456789012-abc123.apps.googleusercontent.com")
  GOOGLE_CLIENT_ID: "571783373648-dtboi6t8j4trnliju0j8m68s5ockn1h4.apps.googleusercontent.com",

  // ai-office-relay (Render) 주소 — 끝에 / 없이 (예: "https://ai-office-relay.onrender.com")
  API_BASE_URL: "https://ai-office-relay-6hsm.onrender.com",
};
