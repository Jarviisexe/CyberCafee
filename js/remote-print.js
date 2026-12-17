(function () {
  const POLL_FALLBACK_MS = 1800;
  const POLL_WS_SAFETY_MS = 9000;
  const CONN_STORAGE_KEY = 'docstudio_remote_target_v1';
  const AUTOPRINT_KEY = 'docstudio_remote_autoprint_v1';
  const DEVICE_ID_KEY = 'docstudio_tab_device_id_v1';

  function getMyDeviceId() {
    try {
      let id = sessionStorage.getItem(DEVICE_ID_KEY);
      if (!id) {
        id = 'dev_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        sessionStorage.setItem(DEVICE_ID_KEY, id);
      }
      return id;
    } catch {
      return 'dev_' + Math.random().toString(36).slice(2, 10);
    }
  }

  const MY_DEVICE_ID = getMyDeviceId();

  function getSavedToken() {
    try {
      const t = localStorage.getItem('docstudio_token');
      if (t) return t;
    } catch {}
    const m = (document.cookie || '').match(/(?:^|;\s*)docstudio_token=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function getCachedIsAdmin() {
    try {
      const raw = localStorage.getItem('docstudio_user');
      const u = raw ? JSON.parse(raw) : null;
      return u?.role === 'admin';
    } catch {
      return false;
    }
  }

  const rm = {
    isAdmin: getCachedIsAdmin(),
    myCode: '',
    acceptRemote: true,
    autoPrint: false,
    users: [],
    connectedTarget: null,
    activeIncomingJob: null,
    isPolling: false,
    origTriggerPrint: null,
    ws: null,
    wsConnected: false,
    wsConnecting: false,
    wsRetryMs: 1000,
    wsPingTimer: null,
    wsSeq: 1,
    wsPendingAcks: new Map()
  };

  try {
    rm.autoPrint = localStorage.getItem(AUTOPRINT_KEY) === '1';
    if (rm.isAdmin) {
      const savedConn = localStorage.getItem(CONN_STORAGE_KEY);
      if (savedConn) rm.connectedTarget = JSON.parse(savedConn);
    } else {
      localStorage.removeItem(CONN_STORAGE_KEY);
    }
  } catch {}

  const style = document.createElement('style');
  style.textContent = `
    .nav-remote-btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 6px 13px; border-radius: 999px;
      border: 1px solid rgba(56,189,248,0.45);
      background: rgba(15,23,42,0.82); color: #bae6fd;
      font-size: 0.78rem; font-weight: 800; cursor: pointer;
      transition: all 0.18s ease;
    }
    .nav-remote-btn:hover { background: rgba(56,189,248,0.2); border-color: #38bdf8; color: #fff; }
    .nav-remote-btn.connected {
      background: linear-gradient(135deg, rgba(16,185,129,0.34), rgba(6,182,212,0.34));
      border-color: #34d399; color: #ecfdf5;
      box-shadow: 0 0 16px rgba(16,185,129,0.4);
    }
    .remote-live-bar {
      display: none; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
      margin-bottom: 14px; padding: 10px 16px; border-radius: 12px;
      background: linear-gradient(90deg, rgba(16,185,129,0.18), rgba(59,130,246,0.18));
      border: 1px solid rgba(52,211,153,0.48); color: #ecfdf5; font-size: 0.82rem; font-weight: 700;
    }
    .remote-live-bar.show { display: flex; }
    .remote-modal-card {
      width: 100%; max-width: 470px; border-radius: 22px; overflow: hidden;
      background: linear-gradient(145deg, rgba(20,30,54,0.96), rgba(11,16,30,0.97));
      border: 1px solid rgba(56,189,248,0.4); box-shadow: 0 28px 72px rgba(0,0,0,0.75);
      color: #f8fafc;
    }
    .remote-modal-body { padding: 18px 20px 20px; display: flex; flex-direction: column; gap: 14px; }
    .remote-code-box {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; border-radius: 13px;
      background: rgba(15,23,42,0.85); border: 1px solid rgba(56,189,248,0.35);
    }
    .remote-code-val {
      font-size: 1.45rem; font-weight: 900; letter-spacing: 4px; color: #38bdf8;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .remote-section {
      padding: 12px 14px; border-radius: 13px;
      background: rgba(15,23,42,0.65); border: 1px solid rgba(148,163,184,0.2);
      display: flex; flex-direction: column; gap: 9px;
    }
    .remote-section-title { font-size: 0.76rem; font-weight: 800; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.4px; }
    .remote-incoming-preview {
      width: 100%; max-height: 300px; object-fit: contain;
      background: #090e1d; border-radius: 10px; border: 1px solid rgba(148,163,184,0.28);
      padding: 6px;
    }
    .remote-tool-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
  `;
  document.head.appendChild(style);

  function playChime() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const beep = (freq, start, dur) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + dur);
      };
      const t = ctx.currentTime;
      beep(880, t, 0.14);
      beep(1174.66, t + 0.15, 0.22);
      setTimeout(() => ctx.close?.(), 600);
    } catch {}
  }

  function hasToken() {
    return Boolean(getSavedToken());
  }

  function setSyncPill(text, color) {
    const b = document.getElementById('aadhaarSyncBadge');
    if (b) { b.textContent = text; b.style.color = color; }
  }

  // ---------------- LIVE WEBSOCKET CONNECTION (0.04s REAL-TIME PUSH!) ----------------
  function connectWebSocket() {
    const token = getSavedToken();
    if (!token || !rm.acceptRemote) return;
    if (rm.ws && (rm.ws.readyState === WebSocket.OPEN || rm.ws.readyState === WebSocket.CONNECTING)) return;

    rm.wsConnecting = true;
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    const wsUrl = `${proto}${location.host}/api/remote/ws?token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(MY_DEVICE_ID)}`;

    try {
      const ws = new WebSocket(wsUrl);
      rm.ws = ws;

      ws.onopen = () => {
        rm.wsConnected = true;
        rm.wsConnecting = false;
        rm.wsRetryMs = 1000;
        setSyncPill('⚡ LIVE', '#34d399');
        clearInterval(rm.wsPingTimer);
        rm.wsPingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send('ping');
        }, 25000);
      };

      ws.onmessage = async (ev) => {
        if (ev.data === 'pong') return;
        let msg = null;
        try { msg = JSON.parse(ev.data); } catch { return; }

        if (msg.type === 'ack_sync') {
          const resolver = rm.wsPendingAcks.get(msg.seq);
          if (resolver) {
            rm.wsPendingAcks.delete(msg.seq);
            resolver(msg);
          }
          return;
        }

        if (msg.job_type === 'wake_poll') {
          pollInboxOnce();
          return;
        }

        if (msg.job_type === 'aadhaar_sync') {
          if (msg.from_device_id === MY_DEVICE_ID) return;
          let payload = null;
          try { payload = typeof msg.data === 'string' ? JSON.parse(msg.data) : msg.data; } catch {}
          if (payload?.dataUrl && typeof window.receiveSyncedAadhaarCard === 'function') {
            playChime();
            await window.receiveSyncedAadhaarCard(payload.sheetIdx || 0, payload.side || 'front', payload.dataUrl);
          }
          return;
        }

        if (msg.job_type === 'print' || msg.job_type === 'file') {
          if (msg.from_device_id === MY_DEVICE_ID) return;
          showIncomingJobModal(msg);
        }
      };

      ws.onclose = () => {
        rm.wsConnected = false;
        rm.wsConnecting = false;
        clearInterval(rm.wsPingTimer);
        if (hasToken() && rm.acceptRemote) {
          setTimeout(connectWebSocket, rm.wsRetryMs);
          rm.wsRetryMs = Math.min(8000, rm.wsRetryMs + 1000);
        }
      };

      ws.onerror = () => {
        rm.wsConnected = false;
        rm.wsConnecting = false;
      };
    } catch {
      rm.wsConnecting = false;
    }
  }

  function closeWebSocket() {
    clearInterval(rm.wsPingTimer);
    if (rm.ws) {
      try { rm.ws.close(); } catch {}
      rm.ws = null;
    }
    rm.wsConnected = false;
  }

  function injectRemoteUI() {
    if (document.getElementById('remoteDeskModal')) return;

    const nav = document.querySelector('.top-nav');
    if (nav && !document.getElementById('navRemoteBtn')) {
      const btn = document.createElement('button');
      btn.id = 'navRemoteBtn';
      btn.type = 'button';
      btn.className = 'nav-remote-btn';
      btn.textContent = '📡 Remote';
      btn.onclick = () => openRemoteModal();
      const authBtn = document.getElementById('navAuthBtn');
      if (authBtn) nav.insertBefore(btn, authBtn);
      else nav.appendChild(btn);
    }

    const container = document.querySelector('main.container');
    if (container && !document.getElementById('remoteLiveBar')) {
      const bar = document.createElement('div');
      bar.id = 'remoteLiveBar';
      bar.className = 'remote-live-bar';
      bar.innerHTML = `
        <span id="remoteLiveBarText">📡 Remote Print Active</span>
        <div style="display:flex; gap:7px; flex-wrap:wrap;">
          <button type="button" class="mini-btn" style="flex:0;padding:5px 11px;" onclick="document.getElementById('rmQuickFileInput').click()">📤 Send Raw Photo/PDF</button>
          <button type="button" class="mini-btn" style="flex:0;padding:5px 11px;" onclick="openRemoteModal()">⚙️ Options</button>
          <button type="button" class="mini-btn danger" style="flex:0;padding:5px 11px;" onclick="disconnectRemoteTarget()">✕ Disconnect</button>
        </div>
      `;
      container.insertBefore(bar, container.firstChild);
    }

    const modalsHtml = `
      <input type="file" id="rmQuickFileInput" accept=".pdf,application/pdf,image/*" hidden />

      <div class="modal-backdrop" id="remoteDeskModal" style="z-index:2600;" onclick="if(event.target===this) closeRemoteModal()">
        <div class="remote-modal-card">
          <div class="modal-header">
            <h3>📡 Remote Desk &amp; Remote Print</h3>
            <button class="btn-close" type="button" onclick="closeRemoteModal()">✕</button>
          </div>
          <div class="remote-modal-body">
            <div class="remote-section">
              <div class="remote-section-title">This Device (Receiver / Printer PC)</div>
              <div class="remote-code-box">
                <div>
                  <div style="font-size:0.7rem;color:#94a3b8;font-weight:700;">MY 6-DIGIT PAIR CODE</div>
                  <div class="remote-code-val" id="rmMyCodeVal">------</div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button type="button" class="mini-btn" style="flex:0;padding:6px 10px;" onclick="copyMyRemoteCode()">📋 Copy</button>
                  <button type="button" class="mini-btn" style="flex:0;padding:6px 10px;" onclick="regenerateRemoteCode()">🔄 New</button>
                </div>
              </div>
              <label class="checkbox-row" style="margin-top:4px;">
                <input type="checkbox" id="rmAcceptCheck" checked onchange="toggleAcceptRemote(this.checked)" />
                🟢 Allow receiving Admin Remote Prints &amp; My Phone Scans
              </label>
              <label class="checkbox-row" style="margin-top:2px;">
                <input type="checkbox" id="rmAutoPrintCheck" onchange="toggleAutoPrintMode(this.checked)" />
                ⚡ Auto-open Print Dialog immediately on arrival
              </label>
              <div id="rmWsStatusLine" style="font-size:0.74rem;color:#34d399;font-weight:700;">⚡ WebSocket Live Link</div>
            </div>

            <div class="remote-section" id="rmAdminConnectSection" style="display:none;">
              <div class="remote-section-title" style="color:#fde047;">🛡️ Admin Remote Print Control</div>
              <div class="input-row" style="margin-top:0;">
                <select id="rmAdminUserSelect" class="select-input"></select>
                <button type="button" class="btn-main btn-primary" style="padding:9px 14px;white-space:nowrap;" onclick="connectRemoteByAdminSelect()">Connect</button>
              </div>
              <div style="text-align:center;font-size:0.72rem;color:#64748b;margin:4px 0;">— OR enter User's 6-Digit Pair Code —</div>
              <div class="input-row" style="margin-top:0;">
                <input type="text" id="rmPairCodeInput" class="text-input" inputmode="numeric" maxlength="6" placeholder="Enter 6-digit code" onkeydown="if(event.key==='Enter') connectRemoteByCode()" />
                <button type="button" class="btn-main btn-success" style="padding:9px 14px;white-space:nowrap;" onclick="connectRemoteByCode()">🔗 Connect</button>
              </div>
              <div id="rmConnStatusBox" style="font-size:0.78rem;color:#94a3b8;font-weight:600;"></div>
            </div>

            <div class="remote-section" id="rmUserOnlyNotice" style="display:none;border-color:rgba(56,189,248,0.28);">
              <div style="font-size:0.79rem;color:#cbd5e1;line-height:1.45;">
                🔒 <b>User Print Mode:</b> Aap jo bhi print karoge wo sirf aapke apne system par niklega. Admin jab chahe is code se aapke printer par help/print bhej sakta hai.
              </div>
            </div>

            <div class="remote-section" id="rmConnectedActions" style="display:none;border-color:rgba(52,211,153,0.45);">
              <div class="remote-section-title" style="color:#34d399;">Active Admin Remote Session</div>
              <div style="font-size:0.82rem;color:#e2e8f0;line-height:1.45;">
                Ab aap jo bhi tool (<b>Passport, Aadhaar, Card Print, Multi-Page, PDF Editor</b>) use karke <b>🖨️ Print</b> dabaoge, wo seedha connected user ke PC par khulega!
              </div>
              <div class="action-bar" style="margin-top:4px;">
                <button type="button" class="btn-main btn-primary" onclick="document.getElementById('rmQuickFileInput').click()">📤 Send Photo / PDF</button>
                <button type="button" class="btn-main btn-danger" onclick="disconnectRemoteTarget()">Disconnect</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-backdrop" id="remoteIncomingModal" style="z-index:2800;">
        <div class="remote-modal-card" style="max-width:520px;border-color:#34d399;">
          <div class="modal-header" style="background:linear-gradient(90deg,rgba(16,185,129,0.28),rgba(59,130,246,0.25));">
            <h3 id="rmIncTitle">🔔 Incoming Remote Print Ready!</h3>
            <button class="btn-close" type="button" onclick="dismissIncomingJob()">✕</button>
          </div>
          <div class="remote-modal-body">
            <div id="rmIncMeta" style="font-size:0.82rem;color:#cbd5e1;font-weight:700;"></div>
            <img id="rmIncImg" class="remote-incoming-preview" style="display:none;" alt="Incoming Preview" />
            <div id="rmIncPdfBox" style="display:none;padding:24px;text-align:center;border-radius:10px;background:#090e1d;border:1px dashed rgba(56,189,248,0.4);font-weight:700;color:#bae6fd;"></div>

            <div id="rmIncPrintBtns" style="display:none;flex-direction:column;gap:8px;">
              <button type="button" class="btn-main btn-success full-width" style="padding:13px;font-size:0.96rem;" onclick="executeIncomingPrint()">🖨️ Print Now</button>
              <div class="action-bar" style="margin-top:0;">
                <button type="button" class="btn-main btn-primary" onclick="downloadIncomingJob()">⬇️ Save File</button>
                <button type="button" class="btn-main btn-dark" onclick="dismissIncomingJob()">Close</button>
              </div>
            </div>

            <div id="rmIncFileBtns" style="display:none;flex-direction:column;gap:8px;">
              <div class="remote-tool-grid">
                <button type="button" class="btn-main btn-primary" onclick="openIncomingInTool('aadhaar')">🪪 Aadhaar (A4)</button>
                <button type="button" class="btn-main btn-purple" onclick="openIncomingInTool('cardprint')">💳 Card Print</button>
                <button type="button" class="btn-main btn-success" onclick="openIncomingInTool('passport')">📸 Passport</button>
                <button type="button" class="btn-main btn-dark" onclick="openIncomingInTool('photoextract')">✂️ Photo Extract</button>
              </div>
              <div class="action-bar" style="margin-top:0;">
                <button type="button" class="btn-main btn-primary" onclick="downloadIncomingJob()">⬇️ Download File</button>
                <button type="button" class="btn-main btn-dark" onclick="dismissIncomingJob()">Close</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalsHtml);

    const fileInput = document.getElementById('rmQuickFileInput');
    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        if (e.target.files?.[0]) sendRawFileToConnected(e.target.files[0], fileInput);
      });
    }
    syncRemoteNavUI();
  }

  function syncRemoteNavUI() {
    rm.isAdmin = getCachedIsAdmin() || rm.isAdmin;
    if (!rm.isAdmin && rm.connectedTarget) {
      rm.connectedTarget = null;
      try { localStorage.removeItem(CONN_STORAGE_KEY); } catch {}
    }

    const btn = document.getElementById('navRemoteBtn');
    const bar = document.getElementById('remoteLiveBar');
    const barTxt = document.getElementById('remoteLiveBarText');
    const connBox = document.getElementById('rmConnStatusBox');
    const connActs = document.getElementById('rmConnectedActions');
    const adminSec = document.getElementById('rmAdminConnectSection');
    const userNotice = document.getElementById('rmUserOnlyNotice');
    const autoCb = document.getElementById('rmAutoPrintCheck');
    const accCb = document.getElementById('rmAcceptCheck');
    const wsLine = document.getElementById('rmWsStatusLine');

    if (autoCb) autoCb.checked = rm.autoPrint;
    if (accCb) accCb.checked = rm.acceptRemote;
    if (adminSec) adminSec.style.display = rm.isAdmin ? 'flex' : 'none';
    if (userNotice) userNotice.style.display = rm.isAdmin ? 'none' : 'flex';
    if (wsLine) {
      wsLine.textContent = rm.wsConnected ? '⚡ WebSocket Real-Time Push: CONNECTED (0.05s)' : '🔄 Sync Mode: Standard Fallback';
      wsLine.style.color = rm.wsConnected ? '#34d399' : '#fbbf24';
    }

    if (rm.isAdmin && rm.connectedTarget) {
      const shortName = (rm.connectedTarget.name || 'User').split(' ')[0];
      if (btn) { btn.classList.add('connected'); btn.textContent = `📡 → ${shortName}`; }
      if (bar) bar.classList.add('show');
      if (barTxt) {
        barTxt.textContent = `🛡️ Admin Remote ON → Connected to ${rm.connectedTarget.name} (${rm.connectedTarget.identifier}) • Pressing Print sends straight to their PC!`;
      }
      if (connBox) connBox.innerHTML = `<span style="color:#34d399;">✅ Connected to <b>${rm.connectedTarget.name}</b></span>`;
      if (connActs) connActs.style.display = 'flex';
    } else {
      if (btn) { btn.classList.remove('connected'); btn.textContent = '📡 Remote'; }
      if (bar) bar.classList.remove('show');
      if (connBox) connBox.textContent = 'Not connected — prints will run on your own PC.';
      if (connActs) connActs.style.display = 'none';
    }
  }

  async function loadRemoteStatus() {
    if (!hasToken()) {
      rm.isAdmin = false;
      rm.connectedTarget = null;
      closeWebSocket();
      syncRemoteNavUI();
      return;
    }
    try {
      const res = await fetch('/api/remote/status');
      if (!res.ok) return;
      const data = await res.json();
      rm.isAdmin = Boolean(data.isAdmin);
      rm.myCode = data.pairCode || '';
      rm.acceptRemote = data.acceptRemote !== false;
      rm.users = Array.isArray(data.users) ? data.users : [];

      if (!rm.isAdmin) {
        rm.connectedTarget = null;
        try { localStorage.removeItem(CONN_STORAGE_KEY); } catch {}
      }

      const codeEl = document.getElementById('rmMyCodeVal');
      if (codeEl) codeEl.textContent = rm.myCode || '------';

      const sel = document.getElementById('rmAdminUserSelect');
      if (sel && rm.isAdmin) {
        sel.innerHTML = `<option value="">-- Select User (Admin Direct) --</option>` +
          rm.users.map((u) => `<option value="${u.id}">${u.name} (${u.identifier}) ${u.accept_remote ? '🟢' : '⚪'}</option>`).join('');
      }
      if (rm.acceptRemote) connectWebSocket();
      syncRemoteNavUI();
    } catch {}
  }

  window.openRemoteModal = async () => {
    if (!hasToken()) {
      window.openAuthModal?.('login', 'Please login first to use Remote Desk & Remote Print.');
      return;
    }
    injectRemoteUI();
    document.getElementById('remoteDeskModal')?.classList.add('open');
    await loadRemoteStatus();
  };

  window.closeRemoteModal = () => {
    document.getElementById('remoteDeskModal')?.classList.remove('open');
  };

  window.copyMyRemoteCode = () => {
    if (!rm.myCode) return;
    navigator.clipboard?.writeText(rm.myCode);
    window.showToast?.(`📋 Pair Code ${rm.myCode} copied!`);
  };

  window.regenerateRemoteCode = async () => {
    const res = await fetch('/api/remote/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regenerate: true })
    });
    const d = await res.json().catch(() => ({}));
    if (res.ok && d.pairCode) {
      rm.myCode = d.pairCode;
      document.getElementById('rmMyCodeVal').textContent = rm.myCode;
      window.showToast?.('🔄 New 6-digit Pair Code generated!');
    }
  };

  window.toggleAcceptRemote = async (val) => {
    rm.acceptRemote = Boolean(val);
    if (rm.acceptRemote) connectWebSocket();
    else closeWebSocket();
    await fetch('/api/remote/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acceptRemote: rm.acceptRemote })
    }).catch(() => {});
    syncRemoteNavUI();
    window.showToast?.(rm.acceptRemote ? '🟢 Remote Receiver ON' : '⚪ Remote Receiver OFF');
  };

  window.toggleAutoPrintMode = (val) => {
    rm.autoPrint = Boolean(val);
    try { localStorage.setItem(AUTOPRINT_KEY, rm.autoPrint ? '1' : '0'); } catch {}
    window.showToast?.(rm.autoPrint ? '⚡ Auto-Print Dialog Enabled!' : 'Manual Print Popup Enabled');
  };

  async function resolveAndConnect(payload) {
    if (!rm.isAdmin) return alert('Only Admin can connect to another user.');
    try {
      const res = await fetch('/api/remote/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.ok) return alert(data.error || 'Could not connect.');
      rm.connectedTarget = data.target;
      try { localStorage.setItem(CONN_STORAGE_KEY, JSON.stringify(rm.connectedTarget)); } catch {}
      syncRemoteNavUI();
      window.showToast?.(`📡 Connected to ${rm.connectedTarget.name}!`);
      window.closeRemoteModal();
    } catch {
      alert('Network error connecting to user.');
    }
  }

  window.connectRemoteByAdminSelect = () => {
    const id = parseInt(document.getElementById('rmAdminUserSelect')?.value || '0', 10);
    if (!id) return alert('Select a user first.');
    resolveAndConnect({ targetUserId: id });
  };

  window.connectRemoteByCode = () => {
    const code = (document.getElementById('rmPairCodeInput')?.value || '').trim();
    if (code.length !== 6) return alert('Please enter a valid 6-digit Pair Code.');
    resolveAndConnect({ pairCode: code });
  };

  window.disconnectRemoteTarget = () => {
    rm.connectedTarget = null;
    try { localStorage.removeItem(CONN_STORAGE_KEY); } catch {}
    syncRemoteNavUI();
    window.showToast?.('Remote Print Disconnected');
  };

  // ---------------- INSTANT 0.04s PHONE -> PC WEBSOCKET SYNC ----------------
  function sendOverWebSocket(dataStr, toUserId) {
    return new Promise((resolve) => {
      if (!rm.ws || rm.ws.readyState !== WebSocket.OPEN) {
        return resolve({ ok: false, delivered: 0 });
      }
      const seq = rm.wsSeq++;
      const timer = setTimeout(() => {
        rm.wsPendingAcks.delete(seq);
        resolve({ ok: false, delivered: 0 });
      }, 900);

      rm.wsPendingAcks.set(seq, (ack) => {
        clearTimeout(timer);
        resolve({ ok: true, delivered: Number(ack.delivered || 0) });
      });

      try {
        rm.ws.send(JSON.stringify({
          type: 'aadhaar_sync',
          seq,
          toUserId,
          data: dataStr
        }));
      } catch {
        clearTimeout(timer);
        rm.wsPendingAcks.delete(seq);
        resolve({ ok: false, delivered: 0 });
      }
    });
  }

  window.syncAadhaarCardToMyPC = async function (sheetIdx, side, warpedCanvas) {
    if (!warpedCanvas) return;
    if (!hasToken()) {
      setSyncPill('Login Req', '#fbbf24');
      return;
    }

    const t0 = performance.now();
    setSyncPill('⚡ Syncing...', '#38bdf8');
    try {
      // Encode to fast ~38-55 KB 900px JPEG
      const sc = Math.min(1, 900 / Math.max(warpedCanvas.width, warpedCanvas.height));
      const tmp = document.createElement('canvas');
      tmp.width = Math.max(100, Math.round(warpedCanvas.width * sc));
      tmp.height = Math.max(60, Math.round(warpedCanvas.height * sc));
      const tctx = tmp.getContext('2d');
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, tmp.width, tmp.height);
      tctx.drawImage(warpedCanvas, 0, 0, tmp.width, tmp.height);
      const dataUrl = tmp.toDataURL('image/jpeg', 0.78);
      tmp.width = 0; tmp.height = 0;

      const payloadStr = JSON.stringify({ sheetIdx, side, dataUrl });
      const targetId = (rm.isAdmin && rm.connectedTarget) ? rm.connectedTarget.id : 'self';

      // Path 1: Instant WebSocket Direct Push (Same User ID when PC is open!)
      if (targetId === 'self') {
        const wsRes = await sendOverWebSocket(payloadStr, 'self');
        if (wsRes.ok && wsRes.delivered > 0) {
          const ms = Math.round(performance.now() - t0);
          setSyncPill(`⚡ ${ms}ms`, '#34d399');
          window.showToast?.(`⚡ #${sheetIdx + 1} ${side.toUpperCase()} live on PC (${ms}ms)!`);
          return;
        }
      }

      // Path 2: HTTP /api/remote/send (pushes into target's WebSocket if online, else D1 queue!)
      const res = await fetch('/api/remote/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toUserId: targetId,
          fromDeviceId: MY_DEVICE_ID,
          jobType: 'aadhaar_sync',
          title: `Aadhaar #${sheetIdx + 1} ${side.toUpperCase()}`,
          fileName: `aadhaar-${sheetIdx + 1}-${side}.jpg`,
          mimeType: 'application/json',
          data: payloadStr
        })
      });

      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.ok) {
        setSyncPill('❌ Err', '#f43f5e');
        return;
      }

      const ms = Math.round(performance.now() - t0);
      setSyncPill(d.instantWs ? `⚡ ${ms}ms` : '📥 Queued', '#34d399');
      window.showToast?.(
        d.instantWs
          ? `⚡ #${sheetIdx + 1} ${side.toUpperCase()} delivered (${ms}ms)!`
          : `📥 #${sheetIdx + 1} ${side.toUpperCase()} queued for PC`
      );
    } catch {
      setSyncPill('❌ Err', '#f43f5e');
    }
  };

  // ---------------- REMOTE PRINT & RAW FILES (ADMIN-ONLY) ----------------
  async function compressPageDataUrl(srcUrl) {
    if (srcUrl.startsWith('data:image/jpeg') && srcUrl.length < 480000) return srcUrl;
    const img = await loadImageFromSrc(srcUrl);
    const maxDim = 2100;
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * sc);
    c.height = Math.round(img.height * sc);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    const out = c.toDataURL('image/jpeg', 0.87);
    c.width = 0; c.height = 0;
    return out;
  }

  async function sendRemotePrintJob(dataUrlArray) {
    if (!rm.isAdmin || !rm.connectedTarget) return;
    const target = rm.connectedTarget;
    const toolLabel = document.getElementById('activeToolTitle')?.textContent || 'Document';

    window.setProgress?.(true, `📡 Sending ${dataUrlArray.length} page(s) to ${target.name}...`, 25);
    try {
      const pages = [];
      for (let i = 0; i < dataUrlArray.length; i++) {
        pages.push(await compressPageDataUrl(dataUrlArray[i]));
        window.setProgress?.(true, `📡 Preparing page ${i + 1}/${dataUrlArray.length}...`, 30 + Math.round(((i + 1) / dataUrlArray.length) * 35));
      }

      window.setProgress?.(true, `⚡ Delivering to ${target.name}'s PC...`, 80);
      const res = await fetch('/api/remote/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toUserId: target.id,
          fromDeviceId: MY_DEVICE_ID,
          jobType: 'print',
          title: `${toolLabel} (${pages.length} Page${pages.length > 1 ? 's' : ''})`,
          fileName: `Remote-Print-${Date.now()}.jpg`,
          mimeType: 'application/json',
          data: JSON.stringify({ pages })
        })
      });

      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.ok) return alert(d.error || 'Failed to send print.');
      window.showToast?.(`⚡ Print delivered to ${target.name}'s PC!`);
    } catch (err) {
      alert('Remote Print send failed: ' + (err.message || 'Network error'));
    } finally {
      window.setProgress?.(false);
    }
  }

  async function sendRawFileToConnected(file, inputEl) {
    if (!rm.isAdmin || !rm.connectedTarget || !file) { if (inputEl) inputEl.value = ''; return; }
    if (file.size > 5.5 * 1024 * 1024) {
      if (inputEl) inputEl.value = '';
      return alert('File too large for remote transfer (max 5.5 MB).');
    }

    const target = rm.connectedTarget;
    window.setProgress?.(true, `📤 Sending ${file.name} to ${target.name}...`, 40);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = (ev) => resolve(ev.target.result);
        r.onerror = () => reject(new Error('File read failed'));
        r.readAsDataURL(file);
      });

      const res = await fetch('/api/remote/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toUserId: target.id,
          fromDeviceId: MY_DEVICE_ID,
          jobType: 'file',
          title: `Raw File: ${file.name}`,
          fileName: file.name || 'shared-file',
          mimeType: file.type || 'application/octet-stream',
          data: dataUrl
        })
      });

      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.ok) return alert(d.error || 'Send failed');
      window.showToast?.(`📤 Sent "${file.name}" to ${target.name}!`);
      window.closeRemoteModal();
    } catch (err) {
      alert('Send failed: ' + (err.message || 'Error'));
    } finally {
      if (inputEl) inputEl.value = '';
      window.setProgress?.(false);
    }
  }

  function hookTriggerPrint() {
    if (typeof window.triggerPrint !== 'function' || window.triggerPrint._remoteHooked) return;
    rm.origTriggerPrint = window.triggerPrint;
    const wrapped = function (dataUrlArray) {
      if (rm.isAdmin && rm.connectedTarget && hasToken()) {
        sendRemotePrintJob(dataUrlArray);
        return;
      }
      return rm.origTriggerPrint(dataUrlArray);
    };
    wrapped._remoteHooked = true;
    window.triggerPrint = wrapped;
  }

  // ---------------- INCOMING JOB POPUP & FALLBACK POLLER ----------------
  async function ackJob(jobId) {
    if (!jobId) return;
    try {
      await fetch('/api/remote/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId })
      });
    } catch {}
  }

  function showIncomingJobModal(job) {
    rm.activeIncomingJob = job;
    injectRemoteUI();
    playChime();

    const modal = document.getElementById('remoteIncomingModal');
    const titleEl = document.getElementById('rmIncTitle');
    const metaEl = document.getElementById('rmIncMeta');
    const imgEl = document.getElementById('rmIncImg');
    const pdfBox = document.getElementById('rmIncPdfBox');
    const printBtns = document.getElementById('rmIncPrintBtns');
    const fileBtns = document.getElementById('rmIncFileBtns');

    if (job.job_type === 'print') {
      let pages = [];
      try { pages = JSON.parse(job.data)?.pages || []; } catch {}
      job._pages = pages;

      titleEl.textContent = '🖨️ Incoming Remote Print Ready!';
      metaEl.innerHTML = `From: <strong style="color:#38bdf8;">${job.from_name}</strong> • ${job.title}`;
      if (pages[0]) { imgEl.src = pages[0]; imgEl.style.display = 'block'; }
      else { imgEl.style.display = 'none'; }
      pdfBox.style.display = 'none';
      printBtns.style.display = 'flex';
      fileBtns.style.display = 'none';
      modal.classList.add('open');

      if (rm.autoPrint && pages.length) {
        setTimeout(() => window.executeIncomingPrint(), 120);
      }
    } else {
      titleEl.textContent = '📥 Incoming File Received!';
      metaEl.innerHTML = `From: <strong style="color:#38bdf8;">${job.from_name}</strong> • ${job.file_name}`;
      const isImg = (job.mime_type || '').startsWith('image/') || String(job.data || '').startsWith('data:image/');
      if (isImg) { imgEl.src = job.data; imgEl.style.display = 'block'; pdfBox.style.display = 'none'; }
      else {
        imgEl.style.display = 'none';
        pdfBox.style.display = 'block';
        pdfBox.textContent = `📄 ${job.file_name || 'Document.pdf'} — Ready to open in Tool or Download`;
      }
      printBtns.style.display = 'none';
      fileBtns.style.display = 'flex';
      modal.classList.add('open');
    }
  }

  window.executeIncomingPrint = () => {
    const job = rm.activeIncomingJob;
    if (!job || !job._pages?.length) return;
    document.getElementById('remoteIncomingModal')?.classList.remove('open');
    ackJob(job.id);
    const pages = job._pages;
    rm.activeIncomingJob = null;
    if (typeof rm.origTriggerPrint === 'function') rm.origTriggerPrint(pages);
    else window.print();
  };

  window.downloadIncomingJob = () => {
    const job = rm.activeIncomingJob;
    if (!job) return;
    const href = job.job_type === 'print' ? (job._pages?.[0] || '') : job.data;
    if (!href) return;
    const a = document.createElement('a');
    a.href = href;
    a.download = job.file_name || `remote-${Date.now()}.jpg`;
    a.click();
    ackJob(job.id);
    window.showToast?.('⬇️ File saved!');
  };

  async function dataUrlToFile(dataUrl, fileName, mimeType) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return new File([blob], fileName || 'remote-file', { type: mimeType || blob.type || 'image/jpeg' });
  }

  window.openIncomingInTool = async (which) => {
    const job = rm.activeIncomingJob;
    if (!job || !job.data) return;
    const file = await dataUrlToFile(job.data, job.file_name, job.mime_type);
    document.getElementById('remoteIncomingModal')?.classList.remove('open');
    ackJob(job.id);
    rm.activeIncomingJob = null;

    if (which === 'aadhaar') {
      window.switchTab?.('aadhaarTab');
      setTimeout(() => window.handleAadhaarFiles?.([file]), 180);
    } else if (which === 'cardprint') {
      window.switchTab?.('cardPrintTab');
      const t0 = Date.now();
      while (typeof window.handleCardPrintFile !== 'function' && Date.now() - t0 < 4000) {
        await new Promise((r) => setTimeout(r, 60));
      }
      window.handleCardPrintFile?.(file);
    } else if (which === 'passport') {
      window.switchTab?.('passportTab');
      const t0 = Date.now();
      while (typeof window.handlePassportPaste !== 'function' && Date.now() - t0 < 4000) {
        await new Promise((r) => setTimeout(r, 60));
      }
      window.handlePassportPaste?.(file);
    } else if (which === 'photoextract') {
      window.switchTab?.('photoExtractTab');
      setTimeout(() => window.handlePhotoExtractUpload?.(file), 180);
    }
  };

  window.dismissIncomingJob = () => {
    if (rm.activeIncomingJob) ackJob(rm.activeIncomingJob.id);
    rm.activeIncomingJob = null;
    document.getElementById('remoteIncomingModal')?.classList.remove('open');
  };

  let _nextPollTimer = null;
  function scheduleNextPoll(delayMs = null) {
    clearTimeout(_nextPollTimer);
    const delay = delayMs !== null ? delayMs : (rm.wsConnected ? POLL_WS_SAFETY_MS : POLL_FALLBACK_MS);
    _nextPollTimer = setTimeout(pollInboxOnce, delay);
  }

  async function pollInboxOnce() {
    if (rm.isPolling) return;
    if (!hasToken() || !rm.acceptRemote || rm.activeIncomingJob) {
      scheduleNextPoll();
      return;
    }

    rm.isPolling = true;
    try {
      const res = await fetch(`/api/remote/inbox?deviceId=${encodeURIComponent(MY_DEVICE_ID)}`);
      if (res.ok) {
        const data = await res.json();
        if (data?.job && data.job.id) {
          const job = data.job;
          if (job.job_type === 'aadhaar_sync') {
            let payload = null;
            try { payload = JSON.parse(job.data); } catch {}
            if (payload?.dataUrl && typeof window.receiveSyncedAadhaarCard === 'function') {
              playChime();
              await window.receiveSyncedAadhaarCard(payload.sheetIdx || 0, payload.side || 'front', payload.dataUrl);
            }
            rm.isPolling = false;
            scheduleNextPoll(80);
            return;
          }
          showIncomingJobModal(job);
        }
      }
    } catch {}
    finally {
      rm.isPolling = false;
    }
    scheduleNextPoll();
  }

  function startRemoteDesk() {
    injectRemoteUI();
    hookTriggerPrint();
    if (hasToken()) {
      loadRemoteStatus();
      connectWebSocket();
    }

    scheduleNextPoll(350);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        if (hasToken() && rm.acceptRemote) connectWebSocket();
        loadRemoteStatus();
        pollInboxOnce();
      }
    });

    window.addEventListener('click', (e) => {
      if (e.target.closest('#authSubmitBtn, #navAuthBtn')) {
        setTimeout(() => { loadRemoteStatus(); }, 700);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && rm.activeIncomingJob?.job_type === 'print') {
        if (document.getElementById('remoteIncomingModal')?.classList.contains('open')) {
          e.preventDefault();
          window.executeIncomingPrint();
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(startRemoteDesk, 150));
  } else {
    setTimeout(startRemoteDesk, 150);
  }
})();
