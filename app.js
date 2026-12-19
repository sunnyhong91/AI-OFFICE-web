/* ─────────────────────────────────────────────────────────────
   AI 비서실 — 웹 대시보드 (정적 웹앱 · GitHub Pages)
   - Google 로그인 게이트(Google Identity Services)
   - 세션 토큰은 sessionStorage 에만 저장 · 401 수신 시 즉시 로그아웃 화면
   - 탭 1 "비서실 지시": 대상 선택 → 1회 질문 → 25초 폴링 → 화면에 띄우면 즉시 ack
   - 탭 2 "에이전트 채팅방": 28초마다 /api/agent-chat/feed 동기화, 말풍선 대화,
     "정리 · 되돌리기" 는 화면(클라이언트 상태)에서만 동작
   - 디자인 미리보기: index.html?preview=1  (샘플 데이터, 서버 호출 없음)
   ───────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  const CFG = window.AI_OFFICE_CONFIG || {};
  const API_BASE = String(CFG.API_BASE_URL || '').trim().replace(/\/+$/, '');
  const GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '').trim();
  const PREVIEW = new URLSearchParams(location.search).get('preview') === '1';

  // sessionStorage 키 — 세션 토큰은 여기에만 저장한다( localStorage/쿠키 사용 안 함 )
  const SESSION_KEY = 'aiOffice.sessionToken';
  const EMAIL_KEY = 'aiOffice.userEmail';
  const NAME_KEY = 'aiOffice.userName';
  // UI 상태(탭 내 유지)
  const MODE_KEY = 'aiOffice.chatMode';          // "single" | "meeting"
  const TURNS_KEY = 'aiOffice.meetingTurns';     // "4" | "6" | "8"
  const TARGET_KEY = 'aiOffice.officeTarget';    // "pickle" | "agent-room"
  const CLEARED_KEY = 'aiOffice.clearedAtId';    // 정리 기준 항목 id (화면에서만)

  const POLL_REPLIES_MS = 25000; // 비서실 지시: 25초
  const POLL_FEED_MS = 28000;    // 에이전트 채팅방: 28초
  const ALLOWED_TURNS = [4, 6, 8];

  const PEOPLE = {
    me: { name: '나', emoji: '🙋‍♀️', cls: 'me' },
    pickle: { name: '피클AI', emoji: '🥒', cls: 'pickle' },
    muse: { name: '메타 뮤즈', emoji: '🎭', cls: 'muse' },
  };

  const state = {
    view: 'login',        // "login" | "main"
    tab: 'office',        // "office" | "room"
    officeTarget: 'pickle',
    chatMode: 'single',   // "single" | "meeting"
    meetingTurns: 4,
    officeItems: [],      // [{id, message, source, status, reply, created_at, replied_at, acked}]
    feed: [],
    clearedAtId: null,
    lastSyncAt: null,
    timers: { replies: null, feed: null },
    pollBusy: false,
    sendBusy: false,
    chatRenderedOnce: false,
  };

  // ───────────────────────── 유틸 ─────────────────────────

  const $ = (id) => document.getElementById(id);

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else node.setAttribute(key, value);
      }
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function formatTime(value) {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' });
  }

  let toastTimer = null;
  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 2600);
  }

  // ───────────────────────── API ─────────────────────────

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status || 0;
    }
  }

  async function api(path, options) {
    if (PREVIEW) throw new ApiError('미리보기 모드에서는 서버에 연결하지 않아요.', 0);
    if (!API_BASE) throw new ApiError('config.js에 API_BASE_URL이 설정되어 있지 않아요.', 0);
    const opts = options || {};
    const headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = sessionStorage.getItem(SESSION_KEY);
    if (token) headers.Authorization = 'Bearer ' + token;

    let response;
    try {
      response = await fetch(API_BASE + path, Object.assign({}, opts, { headers }));
    } catch (err) {
      throw new ApiError('서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.', 0);
    }
    if (response.status === 401) {
      forceLogout('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new ApiError('세션이 만료됐어요.', 401);
    }
    let data = null;
    try { data = await response.json(); } catch (err) { data = null; }
    if (!response.ok) {
      let detail = (data && data.detail) || response.statusText || '요청에 실패했어요.';
      if (detail && typeof detail === 'object') detail = detail.message || JSON.stringify(detail);
      throw new ApiError(String(detail), response.status);
    }
    return data;
  }

  // ───────────────────────── 로그인 게이트 ─────────────────────────

  function showLoginError(message) {
    const node = $('loginError');
    if (message) {
      node.textContent = message;
      node.hidden = false;
    } else {
      node.textContent = '';
      node.hidden = true;
    }
  }

  function showLogin(message) {
    state.view = 'login';
    stopPolling();
    $('mainView').hidden = true;
    $('loginView').hidden = false;
    showLoginError(message || '');
    setupGoogleSignIn();
  }

  function forceLogout(message) {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    sessionStorage.removeItem(NAME_KEY);
    state.feed = [];
    state.officeItems = [];
    state.clearedAtId = null;
    if (state.view !== 'login') showLogin(message);
  }

  let gsiLoading = null;
  function loadGsiScript() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve();
    }
    if (!gsiLoading) {
      gsiLoading = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.onload = () => resolve();
        script.onerror = () => { gsiLoading = null; reject(new Error('gsi load failed')); };
        document.head.appendChild(script);
      });
    }
    return gsiLoading;
  }

  async function setupGoogleSignIn() {
    const box = $('googleButton');
    box.replaceChildren();
    if (PREVIEW) return;
    if (!GOOGLE_CLIENT_ID || !API_BASE) {
      showLoginError('config.js의 GOOGLE_CLIENT_ID 와 API_BASE_URL 을 먼저 설정해 주세요.');
      return;
    }
    try {
      await loadGsiScript();
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: onGoogleCredential,
        auto_select: false,
        cancel_on_tap_outside: true,
      });
      window.google.accounts.id.renderButton(box, {
        theme: 'outline',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        logo_alignment: 'left',
      });
    } catch (err) {
      showLoginError('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.');
    }
  }

  async function onGoogleCredential(credentialResponse) {
    const idToken = credentialResponse && credentialResponse.credential;
    if (!idToken) return;
    showLoginError('');
    try {
      const response = await fetch(API_BASE + '/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_token: idToken }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 403) {
          showLoginError('허용되지 않은 계정이에요. 등록된 Google 계정으로 로그인해 주세요.');
        } else {
          const detail = data && data.detail ? String(data.detail) : '로그인에 실패했어요.';
          showLoginError(detail);
        }
        return;
      }
      // 세션 토큰은 sessionStorage 에만 저장한다.
      sessionStorage.setItem(SESSION_KEY, data.token);
      sessionStorage.setItem(EMAIL_KEY, data.email || '');
      sessionStorage.setItem(NAME_KEY, data.name || '');
      showMain();
    } catch (err) {
      showLoginError('서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  function logout() {
    sessionStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    sessionStorage.removeItem(NAME_KEY);
    state.feed = [];
    state.officeItems = [];
    state.clearedAtId = null;
    showLogin();
  }

  // ───────────────────────── 메인 화면 ─────────────────────────

  function showMain() {
    state.view = 'main';
    $('loginView').hidden = true;
    $('mainView').hidden = false;
    const email = PREVIEW ? 'preview@demo' : (sessionStorage.getItem(EMAIL_KEY) || '');
    $('userChip').textContent = PREVIEW ? '👀 미리보기' : (email || '로그인됨');
    $('userChip').title = email;
    applyTargetUI();
    applyModeUI();
    switchTab(state.tab);
    if (PREVIEW) {
      loadPreviewData();
      return;
    }
    renderOffice();
    renderChat();
    startPolling();
    pollReplies();
    syncFeed();
  }

  function switchTab(tab) {
    state.tab = tab === 'room' ? 'room' : 'office';
    const isOffice = state.tab === 'office';
    $('tabOffice').setAttribute('aria-selected', String(isOffice));
    $('tabRoom').setAttribute('aria-selected', String(!isOffice));
    $('panelOffice').hidden = !isOffice;
    $('panelRoom').hidden = isOffice;
    if (!isOffice) {
      if (PREVIEW) { renderChat(); updateRoomStatus(); } else { syncFeed(); }
    } else if (!PREVIEW) {
      pollReplies();
    }
  }

  function startPolling() {
    stopPolling();
    if (PREVIEW) return;
    state.timers.replies = setInterval(() => { pollReplies(); }, POLL_REPLIES_MS);
    state.timers.feed = setInterval(() => { syncFeed(); }, POLL_FEED_MS);
  }

  function stopPolling() {
    if (state.timers.replies) clearInterval(state.timers.replies);
    if (state.timers.feed) clearInterval(state.timers.feed);
    state.timers.replies = null;
    state.timers.feed = null;
  }

  // ───────────────────────── 탭 1: 비서실 지시 ─────────────────────────

  function applyTargetUI() {
    $('targetPickle').setAttribute('aria-checked', String(state.officeTarget === 'pickle'));
    $('targetMuse').setAttribute('aria-checked', String(state.officeTarget === 'agent-room'));
  }

  function setOfficeTarget(target) {
    state.officeTarget = target === 'agent-room' ? 'agent-room' : 'pickle';
    sessionStorage.setItem(TARGET_KEY, state.officeTarget);
    applyTargetUI();
  }

  function upsertOfficeItem(item) {
    if (!item || !item.id) return;
    const index = state.officeItems.findIndex((it) => it.id === item.id);
    if (index >= 0) {
      state.officeItems[index] = Object.assign({}, state.officeItems[index], item);
    } else {
      state.officeItems.push(Object.assign({}, item));
    }
    state.officeItems.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  }

  function renderOffice() {
    const list = $('officeList');
    list.replaceChildren();
    if (!state.officeItems.length) {
      list.append(el('div', {
        class: 'office-empty',
        text: '아직 보낸 지시가 없어요.\n대상을 고르고 1회 질문을 남겨 보세요! 📋',
      }));
      return;
    }
    for (const item of state.officeItems) {
      const targetKey = item.source === 'agent-room' ? 'muse' : 'pickle';
      const head = el('div', { class: 'office-card-head' },
        el('span', { class: `tag ${targetKey}`, text: `${PEOPLE[targetKey].emoji} ${PEOPLE[targetKey].name}` }),
        el('span', { text: formatTime(item.created_at) }),
        item.status === 'done'
          ? el('span', { class: 'tag done', text: '✅ 답변 도착' })
          : el('span', { class: 'tag', text: '⏳ 답변 대기 중' }),
        item.acked ? el('span', { class: 'tag acked', text: '확인됨' }) : null
      );
      const message = el('p', { class: 'office-message', text: item.message || '' });
      const body = (item.status === 'done' && item.reply)
        ? el('p', { class: `office-reply ${targetKey}`, text: item.reply })
        : el('div', { class: 'office-waiting', text: '아직 답변이 없어요. 25초마다 새 답변을 확인할게요…' });
      list.append(el('article', { class: 'office-card' }, head, message, body));
    }
  }

  async function sendOffice() {
    const input = $('officeInput');
    const text = input.value.trim();
    if (!text) {
      toast('보낼 지시 내용을 입력해 주세요.');
      input.focus();
      return;
    }
    if (PREVIEW) {
      toast('미리보기 모드에서는 전송할 수 없어요. (실제 대시보드에서 동작해요)');
      return;
    }
    if (state.sendBusy) return;
    state.sendBusy = true;
    $('officeSend').disabled = true;
    try {
      const data = await api('/api/muse-chat/send', {
        method: 'POST',
        body: JSON.stringify({ message: text, target: state.officeTarget, meeting_turns: 1 }),
      });
      if (data && data.item) upsertOfficeItem(data.item);
      input.value = '';
      renderOffice();
      toast('지시를 보냈어요. 답변이 오면 25초 안에 화면에 띄울게요.');
      pollReplies();
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    } finally {
      state.sendBusy = false;
      $('officeSend').disabled = false;
    }
  }

  /**
   * 25초 폴링: 아직 ack 하지 않은 답변을 가져와 화면에 띄우고, 띄우는 즉시 /api/muse-chat/ack 호출.
   */
  async function pollReplies() {
    if (PREVIEW || state.view !== 'main' || state.pollBusy) return;
    state.pollBusy = true;
    try {
      const data = await api('/api/muse-chat/replies?acked=false&limit=50');
      const items = (data && data.items) || [];
      if (items.length) {
        const idsToAck = [];
        let shown = false;
        for (const item of items) {
          if (item.meeting_id) {
            // 자동 회의 턴의 답변은 '에이전트 채팅방' 피드에서 보여 준다 — 여기서는 확인(ack)만 한다
            if (!item.acked) idsToAck.push(item.id);
            continue;
          }
          upsertOfficeItem(item);
          shown = true;
          if (!item.acked) idsToAck.push(item.id);
        }
        if (shown) renderOffice(); // 화면에 띄운다
        if (idsToAck.length) await ackItems(idsToAck); // 띄우자마자 ack
      }
      $('officePollStatus').textContent =
        `마지막 확인 ${formatTime(new Date())} · 25초마다 새 답변 확인`;
    } catch (err) {
      if (err.status !== 401) {
        $('officePollStatus').textContent = '답변 확인에 실패했어요 — 다음 주기에 다시 시도할게요';
      }
    } finally {
      state.pollBusy = false;
    }
  }

  async function ackItems(ids) {
    try {
      const data = await api('/api/muse-chat/ack', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      let touched = false;
      for (const item of (data && data.items) || []) {
        if (item.meeting_id) continue; // 회의 턴은 채팅방 피드에서 표시
        if (state.officeItems.some((it) => it.id === item.id)) {
          upsertOfficeItem(item);
          touched = true;
        }
      }
      if (touched) renderOffice();
    } catch (err) {
      /* ack 실패는 다음 폴링(acked=false)에서 다시 시도된다 */
    }
  }

  // ───────────────────────── 탭 2: 에이전트 채팅방 ─────────────────────────

  async function syncFeed() {
    if (PREVIEW || state.view !== 'main') return;
    try {
      const data = await api('/api/agent-chat/feed?limit=200');
      state.feed = (data && data.items) || [];
      state.lastSyncAt = new Date();
      renderChat();
      updateRoomStatus();
    } catch (err) {
      if (err.status !== 401) {
        $('roomStatusText').textContent = '피드를 불러오지 못했어요 — 다음 동기화를 기다릴게요';
      }
    }
  }

  function updateRoomStatus() {
    const hasPending = state.feed.some((it) => it.status === 'pending');
    const dot = $('roomStatusDot');
    const text = $('roomStatusText');
    dot.className = 'status-dot' + (hasPending ? ' waiting' : (state.feed.length ? ' idle' : ''));
    if (hasPending) {
      text.textContent = '다음 답변을 기다려요';
    } else if (state.feed.length) {
      text.textContent = '모든 답변이 도착했어요';
    } else {
      text.textContent = '아직 대화가 없어요';
    }
    text.title = state.lastSyncAt ? `마지막 동기화 ${formatTime(state.lastSyncAt)}` : '';
  }

  const MEETING_HEADER_RE = /^\s*\[자동\s*회의\s*\d+\s*\/\s*\d+\]\s*주제\s*[:：]\s*/;

  function stripMeetingHeader(text) {
    const raw = String(text || '');
    const stripped = raw.replace(MEETING_HEADER_RE, '').trim();
    return stripped || raw.trim();
  }

  /** item.message 를 말한 쪽 */
  function speakerKey(item) {
    if (item.origin === 'pickle') return 'pickle';
    if (item.origin === 'agent-room') return 'muse';
    if (item.origin === 'web') return 'me';
    if (item.source === 'web') return 'me';
    if (item.source === 'pickle') return 'muse';
    return 'me';
  }

  /** item.reply 를 쓴 쪽 = source 가 가리키는 답할 쪽 */
  function responderKey(item) {
    return item.source === 'agent-room' ? 'muse' : 'pickle';
  }

  function bubbleNode(whoKey, text, badgeText) {
    const person = PEOPLE[whoKey];
    const nameRow = el('div', { class: `name-row ${person.cls}` },
      el('span', { text: person.name }),
      badgeText ? el('span', { class: 'badge-meeting', text: badgeText }) : null
    );
    return el('div', { class: `bubble-row ${person.cls}` },
      el('div', { class: `avatar ${person.cls}`, 'aria-hidden': 'true', text: person.emoji }),
      el('div', { class: 'bubble-col' },
        nameRow,
        el('div', { class: `bubble ${person.cls}`, text: String(text || '') })
      )
    );
  }

  function relayBadgeNode(text) {
    return el('div', { class: 'relay-badge-row' },
      el('span', { class: 'relay-badge', text })
    );
  }

  function buildItemNodes(item) {
    const nodes = [];
    const isMeeting = !!(item.meeting_id && Number(item.max_turns) >= 2 && Number(item.turn_index) >= 1);
    const n = Number(item.turn_index);
    const max = Number(item.max_turns);

    if (isMeeting && n === 1) {
      // 1턴: 머리말([자동 회의 n/m] 주제:)을 떼고 주제 원문만 표시
      nodes.push(bubbleNode(speakerKey(item), stripMeetingHeader(item.message), `회의 1/${max}`));
      if (item.status === 'done' && item.reply) {
        nodes.push(bubbleNode(responderKey(item), item.reply, `회의 1/${max}`));
      }
      return nodes;
    }

    if (isMeeting) {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지 (펼치기 없음)
      const recipient = item.source === 'pickle'
        ? '피클AI'
        : (item.source === 'agent-room' ? '메타 뮤즈' : '피클AI');
      nodes.push(relayBadgeNode(`🤝 회의 ${n}/${max} · ${recipient}에게 전달 중`));
      if (item.status === 'done' && item.reply) {
        nodes.push(bubbleNode(responderKey(item), item.reply, `회의 ${n}/${max}`));
      }
      return nodes;
    }

    // 1회 질문 / 시그널
    nodes.push(bubbleNode(speakerKey(item), item.message));
    if (item.status === 'done' && item.reply) {
      nodes.push(bubbleNode(responderKey(item), item.reply));
    }
    return nodes;
  }

  function renderChat() {
    const log = $('chatLog');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    log.replaceChildren();

    const items = state.feed;
    let clearedIndex = -1;
    if (state.clearedAtId) {
      clearedIndex = items.findIndex((it) => it.id === state.clearedAtId);
      if (clearedIndex === -1) {
        // 서버에서 사라진 항목이면 정리 표시 해제
        state.clearedAtId = null;
        sessionStorage.removeItem(CLEARED_KEY);
      }
    }
    const visibleStart = clearedIndex >= 0 ? clearedIndex + 1 : 0;

    if (clearedIndex >= 0) {
      log.append(el('div', { class: 'cleared-divider' },
        el('span', { text: `🧹 ${clearedIndex + 1}개 메시지 정리됨 · 되돌리기로 다시 볼 수 있어요` })
      ));
    }

    if (!items.length) {
      log.append(el('div', {
        class: 'chat-empty',
        text: '아직 대화가 없어요.\n아래 입력창에 첫 질문을 남겨 보세요 🌱',
      }));
    }

    for (let i = visibleStart; i < items.length; i++) {
      for (const node of buildItemNodes(items[i])) log.append(node);
    }

    // 정리할 게 화면에 남아 있을 때만 "정리" 버튼
    $('clearBtn').hidden = items.length <= visibleStart;
    $('undoBtn').hidden = state.clearedAtId === null;

    if (!state.chatRenderedOnce || nearBottom) {
      log.scrollTop = log.scrollHeight;
    }
    state.chatRenderedOnce = true;
  }

  /** 정리: 지금 화면에 있는 대화를 화면에서만 접는다(서버 데이터 그대로). */
  function clearChatView() {
    const last = state.feed[state.feed.length - 1];
    if (!last) {
      toast('정리할 대화가 없어요.');
      return;
    }
    state.clearedAtId = last.id;
    sessionStorage.setItem(CLEARED_KEY, last.id);
    state.chatRenderedOnce = true; // 맨 아래(빈 화면)로
    renderChat();
    toast('화면에서만 정리했어요. 되돌리기로 다시 볼 수 있어요.');
  }

  /** 되돌리기: 정리하기 전 대화를 다시 표시. */
  function undoClearChatView() {
    state.clearedAtId = null;
    sessionStorage.removeItem(CLEARED_KEY);
    renderChat();
  }

  function applyModeUI() {
    const meeting = state.chatMode === 'meeting';
    $('modeSingle').setAttribute('aria-checked', String(!meeting));
    $('modeMeeting').setAttribute('aria-checked', String(meeting));
    $('turnPills').hidden = !meeting;
    for (const pill of document.querySelectorAll('.pill')) {
      pill.setAttribute('aria-checked', String(Number(pill.dataset.turns) === state.meetingTurns));
    }
    const turns = state.meetingTurns;
    if (meeting) {
      $('chatInput').placeholder = `${turns}턴 자동 회의 주제를 입력하세요`;
      $('composerHint').textContent =
        `🤝 자동 회의 — 메타 뮤즈와 피클AI가 ${turns}턴 동안 번갈아 회의해요. 주제를 보내면 바로 시작돼요.`;
    } else {
      $('chatInput').placeholder = '질문을 입력하세요 (1회 질문)';
      $('composerHint').textContent = '💬 1회 질문 — 보내면 피클AI가 한 번 답해요.';
    }
  }

  function setChatMode(mode) {
    state.chatMode = mode === 'meeting' ? 'meeting' : 'single';
    sessionStorage.setItem(MODE_KEY, state.chatMode);
    applyModeUI();
  }

  function setMeetingTurns(turns) {
    const value = Number(turns);
    state.meetingTurns = ALLOWED_TURNS.includes(value) ? value : 4;
    sessionStorage.setItem(TURNS_KEY, String(state.meetingTurns));
    applyModeUI();
  }

  async function sendChat() {
    const input = $('chatInput');
    const text = input.value.trim();
    if (!text) {
      toast('보낼 메시지를 입력해 주세요.');
      input.focus();
      return;
    }
    if (PREVIEW) {
      toast('미리보기 모드에서는 전송할 수 없어요. (실제 대시보드에서 동작해요)');
      return;
    }
    if (state.sendBusy) return;
    state.sendBusy = true;
    $('chatSend').disabled = true;
    const meeting = state.chatMode === 'meeting';
    const turns = meeting ? state.meetingTurns : 1;
    try {
      await api('/api/muse-chat/send', {
        method: 'POST',
        body: JSON.stringify({ message: text, target: 'pickle', meeting_turns: turns }),
      });
      input.value = '';
      await syncFeed();
      toast(meeting ? `🤝 자동 회의(${turns}턴)를 시작했어요` : '질문을 보냈어요. 답변을 기다릴게요');
    } catch (err) {
      if (err.status !== 401) toast(err.message);
    } finally {
      state.sendBusy = false;
      $('chatSend').disabled = false;
    }
  }

  // ───────────────────────── 미리보기(샘플) 데이터 ─────────────────────────

  function loadPreviewData() {
    const now = Date.now();
    const minutesAgo = (m) => new Date(now - m * 60000).toISOString();
    const topic = '연말 블로그 수익화 전략';

    state.feed = [
      {
        id: 'itm_preview1',
        message: '이번 주 체험단 마감 일정 정리해 줘',
        source: 'pickle', status: 'done',
        reply: '이번 주는 화요일·목요일 마감 2건이 있어요. 원고는 수요일 밤까지 올리면 여유 있어요! 📝',
        created_at: minutesAgo(26), replied_at: minutesAgo(25), acked: true,
        meeting_id: null, topic: null, turn_index: null, max_turns: null, turns_left: null, origin: 'web',
      },
      {
        id: 'itm_preview2',
        message: `[자동 회의 1/4] 주제: ${topic}`,
        source: 'agent-room', status: 'done',
        reply: '1턴 · 12월 방문자 추이를 먼저 보고, 협찬 단가와 원고 단가를 함께 점검해 보는 게 좋겠어요.',
        created_at: minutesAgo(14), replied_at: minutesAgo(13), acked: true,
        meeting_id: 'mtg_preview01', topic, turn_index: 1, max_turns: 4, turns_left: 3, origin: 'web',
      },
      {
        id: 'itm_preview3',
        message: `[자동 회의 2/4] 주제: ${topic}\n\n직전 답변 (메타 뮤즈):\n> 1턴 · 12월 방문자 추이를 먼저 보고…`,
        source: 'pickle', status: 'done',
        reply: '2턴 · 이번 달 일 방문자는 평균 2.1만 명이에요. 정보성 글의 체류 시간이 길어서 제휴 링크 위치를 조정해 보는 걸 추천해요.',
        created_at: minutesAgo(10), replied_at: minutesAgo(9), acked: true,
        meeting_id: 'mtg_preview01', topic, turn_index: 2, max_turns: 4, turns_left: 2, origin: 'agent-room',
      },
      {
        id: 'itm_preview4',
        message: `[자동 회의 3/4] 주제: ${topic}\n\n직전 답변 (피클AI):\n> 2턴 · 이번 달 일 방문자는 평균 2.1만 명이에요…`,
        source: 'agent-room', status: 'pending', reply: null,
        created_at: minutesAgo(2), replied_at: null, acked: false,
        meeting_id: 'mtg_preview01', topic, turn_index: 3, max_turns: 4, turns_left: 1, origin: 'pickle',
      },
    ];

    state.officeItems = [
      {
        id: 'itm_preview1',
        message: '이번 주 체험단 마감 일정 정리해 줘',
        source: 'pickle', status: 'done', reply: state.feed[0].reply,
        created_at: state.feed[0].created_at, replied_at: state.feed[0].replied_at, acked: true,
      },
      {
        id: 'itm_preview_muse',
        message: '이번 주 회의 안건 3개만 뽑아 줘',
        source: 'agent-room', status: 'pending', reply: null,
        created_at: minutesAgo(1), replied_at: null, acked: false,
      },
    ];
    state.lastSyncAt = new Date();
    $('officePollStatus').textContent = `미리보기 데이터 · 마지막 확인 ${formatTime(new Date())}`;
    renderOffice();
    renderChat();
    updateRoomStatus();
  }

  // ───────────────────────── 상태 복원 · 이벤트 ─────────────────────────

  function loadPrefs() {
    state.chatMode = sessionStorage.getItem(MODE_KEY) === 'meeting' ? 'meeting' : 'single';
    const savedTurns = Number(sessionStorage.getItem(TURNS_KEY));
    state.meetingTurns = ALLOWED_TURNS.includes(savedTurns) ? savedTurns : 4;
    state.officeTarget = sessionStorage.getItem(TARGET_KEY) === 'agent-room' ? 'agent-room' : 'pickle';
    state.clearedAtId = sessionStorage.getItem(CLEARED_KEY) || null;
  }

  function bindEvents() {
    $('logoutBtn').addEventListener('click', logout);

    $('tabOffice').addEventListener('click', () => switchTab('office'));
    $('tabRoom').addEventListener('click', () => switchTab('room'));

    $('targetPickle').addEventListener('click', () => setOfficeTarget('pickle'));
    $('targetMuse').addEventListener('click', () => setOfficeTarget('agent-room'));
    $('officeSend').addEventListener('click', sendOffice);
    $('officeInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendOffice();
      }
    });

    $('modeSingle').addEventListener('click', () => setChatMode('single'));
    $('modeMeeting').addEventListener('click', () => setChatMode('meeting'));
    for (const pill of document.querySelectorAll('.pill')) {
      pill.addEventListener('click', () => setMeetingTurns(pill.dataset.turns));
    }

    $('chatSend').addEventListener('click', sendChat);
    $('chatInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendChat();
      }
    });

    $('clearBtn').addEventListener('click', clearChatView);
    $('undoBtn').addEventListener('click', undoClearChatView);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.view === 'main' && !PREVIEW) {
        pollReplies();
        syncFeed();
      }
    });
  }

  function init() {
    loadPrefs();
    bindEvents();
    if (PREVIEW) {
      showMain();
      return;
    }
    if (sessionStorage.getItem(SESSION_KEY)) {
      showMain();
    } else {
      showLogin();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
