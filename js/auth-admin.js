(function () {
  const TOKEN_KEY = "docstudio_token";
  const USER_CACHE_KEY = "docstudio_user";

  // Sirf ye 3 tabs BINA Login ke open honge (Home, Sarkari Jobs, Age Calculator)
  const PUBLIC_TABS = new Set(["homeTab", "vacancyTab", "ageTab"]);

  // Baaki SAARE tools Login/Register ke bina 100% LOCK rahenge
  const LOCKED_TABS = new Set([
    "cardPrintTab",
    "aadhaarTab",
    "passportTab",
    "pdfSplitTab",
    "ocrTab",
    "multiTab",
    "resizeTab"
  ]);

  const TAB_TITLES = {
    cardPrintTab: "Card Print (PDF)",
    aadhaarTab: "Aadhaar (A4)",
    passportTab: "Passport Photo Studio",
    pdfSplitTab: "PDF Split & Merge Studio",
    ocrTab: "Gemini Smart OCR",
    multiTab: "Multi-Page A4",
    resizeTab: "PDF / JPG Resize",
    vacancyTab: "Sarkari Jobs & Portals",
    ageTab: "Age Calculator",
    adminTab: "Admin Control Panel"
  };

  function getSavedToken() {
    let t = "";
    try { t = localStorage.getItem(TOKEN_KEY) || ""; } catch {}
    if (!t) {
      const m = document.cookie.match(/(?:^|;\s*)docstudio_token=([^;]+)/);
      if (m) t = decodeURIComponent(m[1]);
    }
    return t;
  }

  function saveSession(token, user) {
    if (token) {
      try { localStorage.setItem(TOKEN_KEY, token); } catch {}
      document.cookie = `docstudio_token=${encodeURIComponent(token)}; path=/; max-age=43200; SameSite=Lax`;
    }
    if (user) {
      try { localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user)); } catch {}
    }
  }

  function clearSession() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_CACHE_KEY);
    } catch {}
    document.cookie = "docstudio_token=; path=/; max-age=0; SameSite=Lax";
  }

  function getCachedUser() {
    try {
      const raw = localStorage.getItem(USER_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  let currentUser = getSavedToken() ? getCachedUser() : null;
  let requireLogin = true;
  let hasAdmin = true;
  let authMode = "login";
  let pendingTabAfterAuth = null;

  // Auto-attach Bearer token on all /api/ calls
  const _origFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (url.startsWith("/api/")) {
      const token = getSavedToken();
      if (token) {
        const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
        if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
        init = { ...init, headers };
      }
      const res = await _origFetch(input, init);
      if (res.status === 401 && !url.startsWith("/api/auth/")) {
        openAuthModal("register", "Is feature ko use karne ke liye pehle Register ya Login karein.");
      }
      return res;
    }
    return _origFetch(input, init);
  };

  function isTabBlocked(tabId) {
    if (tabId === "adminTab") return !(currentUser && currentUser.role === "admin");
    if (PUBLIC_TABS.has(tabId)) return false;
    return requireLogin && !currentUser;
  }

  // Update visual 🔒 Lock pills on Homepage Bento cards
  function syncCardLocks() {
    document.querySelectorAll("#homeTab .bento-card").forEach((card) => {
      const oc = card.getAttribute("onclick") || "";
      const m = oc.match(/switchTab\(\s*['"]([^'"]+)['"]/);
      const tabId = m ? m[1] : "";
      const locked = Boolean(tabId && LOCKED_TABS.has(tabId) && requireLogin && !currentUser);

      card.classList.toggle("is-locked", locked);
      let pill = card.querySelector(".bento-lock-pill");
      if (locked) {
        if (!pill) {
          pill = document.createElement("span");
          pill.className = "bento-lock-pill";
          pill.textContent = "🔒 Login";
          card.appendChild(pill);
        }
      } else if (pill) {
        pill.remove();
      }
    });
  }

  // Self-healing switchTab (Strictly locks all tools except Home, Sarkari Jobs, Age Calculator)
  const origSwitchTab = window.switchTab;
  window.switchTab = function (tabId, btn) {
    if (tabId === "adminTab" && !(currentUser && currentUser.role === "admin")) {
      pendingTabAfterAuth = "adminTab";
      openAuthModal("admin", "Admin Panel kholne ke liye Admin account se login karein.");
      return;
    }

    if (isTabBlocked(tabId)) {
      pendingTabAfterAuth = tabId;
      openAuthModal("register", "Is feature ko chalane ke liye pehle Register ya Login karein.");
      return;
    }

    // Call original switchTab safely (handles lazy module loaders inside core.js)
    try {
      if (typeof origSwitchTab === "function") origSwitchTab(tabId, btn);
    } catch {}

    // Enforce clean visibility & breadcrumb even if origSwitchTab failed without btn
    document.querySelectorAll(".tab-view").forEach((sec) => {
      sec.classList.toggle("active", sec.id === tabId);
    });
    const bc = document.getElementById("toolBreadcrumb");
    if (bc) bc.style.display = tabId === "homeTab" ? "none" : "flex";
    const titleEl = document.getElementById("activeToolTitle");
    if (titleEl && TAB_TITLES[tabId]) titleEl.textContent = TAB_TITLES[tabId];

    // Ensure Aadhaar preview canvas redraws cleanly when opened
    if (tabId === "aadhaarTab" && typeof window.renderA4 === "function") {
      setTimeout(() => window.renderA4(), 30);
    }
    if (tabId === "vacancyTab") loadVacancies();
    if (tabId === "adminTab") loadAdminOverview();
    window.scrollTo({ top: 0, behavior: "instant" });
  };

  // Capture-phase click guard BEFORE inline onclick fires (so locked cards NEVER flicker/open!)
  document.addEventListener("click", (e) => {
    const aiTrigger = e.target.closest("#aiFabBtn, #navAiBtn");
    if (aiTrigger && requireLogin && !currentUser) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openAuthModal("register", "Gemini AI Chat chalane ke liye pehle Register ya Login karein.");
      return;
    }

    const card = e.target.closest("#homeTab .bento-card");
    if (card) {
      const oc = card.getAttribute("onclick") || "";
      const m = oc.match(/switchTab\(\s*['"]([^'"]+)['"]/);
      const tabId = m ? m[1] : "";
      if (tabId && isTabBlocked(tabId)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pendingTabAfterAuth = tabId;
        openAuthModal("register", "Is tool ko use karne ke liye pehle Register ya Login karein.");
      }
    }
  }, true);

  // ---------------- TRACKING HELPER ----------------
  function trackFeatureUsage(feature, action, photos = 0, meta = "") {
    fetch("/api/track", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({ feature, action, photos, meta })
    }).catch(() => {});
  }
  window.trackFeatureUsage = trackFeatureUsage;

  function computePassportPhotoCount() {
    const mode = Number(document.querySelector("#ppModeGroup .pill-btn.active")?.dataset.ppmode || 1);
    const rows = Number(document.querySelector("#ppRowTemplates .pill-btn.active")?.dataset.rows || 1);
    const loadedTabs = Array.from(document.querySelectorAll("#ppPersonTabs .pill-btn"));
    const has = (i) => loadedTabs[i]?.classList.contains("has-file");
    if (!loadedTabs.some((_, i) => has(i))) return 0;

    if (mode === 2) return rows * ((has(0) ? 3 : 0) + (has(1) ? 3 : 0));
    if (mode === 3) return rows * ((has(0) ? 2 : 0) + (has(1) ? 2 : 0) + (has(2) ? 2 : 0));
    const multiLoaded = [1, 2, 3, 4].some((i) => has(i));
    if (!multiLoaded) return rows * 6;
    let total = 0;
    for (let r = 0; r < Math.min(rows, 5); r++) if (has(r)) total += 6;
    return total;
  }

  document.addEventListener("click", (e) => {
    const id = e.target?.id;
    if (id === "ppDownloadBtn" || id === "ppPrintBtn" || id === "ppAddMultiBtn") {
      const photos = computePassportPhotoCount();
      if (photos > 0) trackFeatureUsage("passport", id, photos, `${photos} photos`);
    } else if (id === "resizeDownloadBtn" && !e.target.disabled) {
      trackFeatureUsage("resize", "download", 0);
    }
  }, true);

  setTimeout(() => {
    ["downloadAadhaarPDF", "downloadAadhaarJPG", "printAadhaar"].forEach((fn) => {
      if (typeof window[fn] === "function") {
        const orig = window[fn];
        window[fn] = function (...a) { trackFeatureUsage("aadhaar", fn, 0); return orig.apply(this, a); };
      }
    });
    ["downloadCardPrintPDF", "downloadCardPrintJPG", "printCardPrintA4"].forEach((fn) => {
      if (typeof window[fn] === "function") {
        const orig = window[fn];
        window[fn] = function (...a) {
          const cnt = Number(document.querySelector("#cpCountGroup .pill-btn.active")?.dataset.cpcount || 1);
          trackFeatureUsage("cardprint", fn, 0, `${cnt} card(s)`);
          return orig.apply(this, a);
        };
      }
    });
    ["downloadMultiPDF", "downloadMultiJPGs", "printMultiPages"].forEach((fn) => {
      if (typeof window[fn] === "function") {
        const orig = window[fn];
        window[fn] = function (...a) { trackFeatureUsage("multi", fn, 0); return orig.apply(this, a); };
      }
    });
  }, 1500);

  // ---------------- NAVBAR AUTH & SEPARATE ADMIN LOGIN ----------------
  function syncAuthUI() {
    const authBtn = document.getElementById("navAuthBtn");
    const adminBtn = document.getElementById("navAdminBtn");
    if (authBtn) {
      authBtn.textContent = currentUser ? `👤 ${currentUser.name.split(" ")[0]} • Logout` : "👤 Login";
    }
    if (adminBtn) {
      if (currentUser && currentUser.role === "admin") {
        adminBtn.textContent = "🛡️ Admin Panel";
        adminBtn.classList.add("is-admin");
      } else {
        adminBtn.textContent = "🛡️ Admin Login";
        adminBtn.classList.remove("is-admin");
      }
    }
    syncCardLocks();
  }
  syncAuthUI();

  window.onNavAuthClick = () => {
    if (currentUser) {
      if (confirm(`Logout from ${currentUser.name}?`)) {
        clearSession();
        currentUser = null;
        syncAuthUI();
        window.switchTab("homeTab");
        window.showToast?.("Logged out");
      }
    } else {
      openAuthModal("login");
    }
  };

  window.onNavAdminClick = () => {
    if (currentUser && currentUser.role === "admin") {
      window.switchTab("adminTab");
    } else {
      pendingTabAfterAuth = "adminTab";
      openAuthModal("admin");
    }
  };

  // ---------------- iOS 3D COIN-FLIP MODAL ----------------
  function applyAuthModeUI(mode, customHint = "") {
    authMode = mode;
    const card = document.getElementById("authCard");
    const orb = document.getElementById("authOrb");
    const title = document.getElementById("authModalTitle");
    const sub = document.getElementById("authModalSub");
    const nameWrap = document.getElementById("authNameWrap");
    const hintEl = document.getElementById("authHintText");
    const submitBtn = document.getElementById("authSubmitBtn");

    if (!card) return;
    card.classList.toggle("admin-theme", mode === "admin");
    document.getElementById("authModeLoginBtn")?.classList.toggle("active", mode === "login");
    document.getElementById("authModeRegBtn")?.classList.toggle("active", mode === "register");
    document.getElementById("authModeAdminBtn")?.classList.toggle("active", mode === "admin");

    if (nameWrap) nameWrap.style.display = mode === "register" ? "block" : "none";

    if (mode === "admin") {
      orb.textContent = "🛡️";
      title.textContent = "Admin Login";
      sub.textContent = "Authorized Cyber Cafe Admin Only";
      submitBtn.textContent = "🛡️ Enter Admin Panel";
      hintEl.textContent = customHint || (hasAdmin
        ? "Apne Admin Email/Mobile aur Password se login karein."
        : "Abhi koi Admin nahi bana hai — pehle 'Register' tab par apna pehla account banayein (wo automatically Admin banega!).");
    } else if (mode === "register") {
      orb.textContent = "✨";
      title.textContent = "Create Account";
      sub.textContent = "1-Time Registration • 12 Hours Auto-Login";
      submitBtn.textContent = "✨ Register & Continue";
      hintEl.textContent = customHint || (hasAdmin
        ? "Ek baar register karo, phir 12 ghante tak bina dobara login kiye saare tools chalao!"
        : "Pehla account register hote hi automatically ADMIN ban jayega.");
    } else {
      orb.textContent = "👤";
      title.textContent = "Welcome Back";
      sub.textContent = "Sign in to DocStudio Pro";
      submitBtn.textContent = "🔓 Login Now";
      hintEl.textContent = customHint || "Apna registered Email ya 10-digit Mobile number daalein.";
    }
    const errEl = document.getElementById("authErrorMsg");
    if (errEl) errEl.textContent = "";
  }

  function openAuthModal(mode = "login", hint = "") {
    const modal = document.getElementById("authModal");
    const card = document.getElementById("authCard");
    if (!modal || !card) return;
    applyAuthModeUI(mode, hint);
    card.classList.remove("coin-flip", "coin-enter");
    void card.offsetWidth;
    card.classList.add("coin-enter");
    modal.classList.add("open");
  }
  window.openAuthModal = openAuthModal;

  window.closeAuthModal = () => {
    document.getElementById("authModal")?.classList.remove("open");
    pendingTabAfterAuth = null;
  };

  window.setAuthMode = (mode) => {
    if (mode === authMode) return;
    const card = document.getElementById("authCard");
    card.classList.remove("coin-enter", "coin-flip");
    void card.offsetWidth;
    card.classList.add("coin-flip");
    setTimeout(() => applyAuthModeUI(mode), 220);
  };

  window.toggleAuthPassEye = () => {
    const inp = document.getElementById("authPassInput");
    if (inp) inp.type = inp.type === "password" ? "text" : "password";
  };

  window.submitAuthForm = async () => {
    const name = document.getElementById("authNameInput").value.trim();
    const identifier = document.getElementById("authIdInput").value.trim();
    const password = document.getElementById("authPassInput").value.trim();
    const errEl = document.getElementById("authErrorMsg");
    const btn = document.getElementById("authSubmitBtn");
    errEl.textContent = "";

    if (authMode === "register" && !name) {
      errEl.textContent = "Apna Name zaroor daalein.";
      return;
    }
    if (!identifier || password.length < 4) {
      errEl.textContent = "Valid Email/Mobile aur kam se kam 4-character Password daalein.";
      return;
    }

    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    btn.disabled = true;
    const prevTxt = btn.textContent;
    btn.textContent = "⏳ Please wait...";

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          identifier,
          password,
          adminOnly: authMode === "admin"
        })
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        errEl.textContent = data.error || "Login/Register failed";
        return;
      }

      saveSession(data.token, data.user);
      currentUser = data.user;
      if (currentUser.role === "admin") hasAdmin = true;
      syncAuthUI();

      const nextTab = authMode === "admin" ? "adminTab" : pendingTabAfterAuth;
      window.closeAuthModal();
      window.showToast?.(`Welcome, ${currentUser.name}!`);
      if (nextTab) window.switchTab(nextTab);
    } catch {
      errEl.textContent = "Network error — check internet.";
    } finally {
      btn.disabled = false;
      btn.textContent = prevTxt;
    }
  };

  // ---------------- BOOTSTRAP ----------------
  async function bootstrapApp() {
    try {
      const res = await fetch("/api/public/bootstrap");
      const data = await res.json();
      requireLogin = data.requireLogin !== false;
      hasAdmin = Boolean(data.hasAdmin);

      if (data.user) {
        currentUser = data.user;
        saveSession(data.refreshedToken || getSavedToken(), data.user);
      } else if (data.tokenInvalid) {
        clearSession();
        currentUser = null;
      }

      const noticeEl = document.getElementById("siteNoticeBar");
      if (noticeEl) {
        if (data.notice) {
          noticeEl.textContent = "📢 " + data.notice;
          noticeEl.classList.add("show");
        } else {
          noticeEl.classList.remove("show");
        }
      }
      syncAuthUI();
    } catch {}
  }
  bootstrapApp();

  // ---------------- SARKARI VACANCIES & PORTALS ----------------
  async function loadVacancies() {
    const portalsBox = document.getElementById("vacPortalsGrid");
    const listBox = document.getElementById("vacListBox");
    if (!portalsBox || !listBox) return;
    listBox.innerHTML = `<div class="empty-state">Loading latest Sarkari vacancies...</div>`;

    try {
      const res = await fetch("/api/vacancies");
      const data = await res.json();

      portalsBox.innerHTML = (data.portals || []).map((p) => `
        <a class="portal-link-card" href="${p.url}" target="_blank" rel="noopener">
          <span class="portal-badge">${p.badge || "PORTAL"}</span>
          <strong style="font-size:0.84rem;">${p.title}</strong>
        </a>
      `).join("") || `<div class="empty-state">No portals</div>`;

      const pinnedHtml = (data.pinned || []).map((v) => `
        <div class="vacancy-item" style="border-color:rgba(250,204,21,0.45);">
          <div class="vacancy-info">
            <strong>📌 ${v.title}</strong>
            <span>Pinned by Admin ${v.badge ? "• " + v.badge : ""}</span>
          </div>
          <div class="vacancy-btns">
            <a class="mini-btn" style="text-decoration:none;" href="${v.url}" target="_blank" rel="noopener">Apply ↗</a>
            <button class="mini-btn" onclick="askAiAboutVacancy('${v.title.replace(/'/g, "")}')">🤖 AI Info</button>
          </div>
        </div>
      `).join("");

      const liveHtml = (data.live || []).map((v) => `
        <div class="vacancy-item">
          <div class="vacancy-info">
            <strong>${v.title}</strong>
            <span>${v.source} • ${v.date}</span>
          </div>
          <div class="vacancy-btns">
            <a class="mini-btn" style="text-decoration:none;" href="${v.url}" target="_blank" rel="noopener">Open ↗</a>
            <button class="mini-btn" onclick="askAiAboutVacancy('${v.title.replace(/'/g, "")}')">🤖 AI Info</button>
          </div>
        </div>
      `).join("");

      listBox.innerHTML = (pinnedHtml + liveHtml) || `<div class="empty-state">No vacancies found right now.</div>`;
    } catch {
      listBox.innerHTML = `<div class="empty-state">Unable to load live feed.</div>`;
    }
  }
  window.loadVacancies = loadVacancies;

  window.askAiAboutVacancy = (title) => {
    if (requireLogin && !currentUser) {
      openAuthModal("register", "AI Vacancy Info ke liye pehle Register ya Login karein.");
      return;
    }
    const fab = document.getElementById("aiFabBtn");
    const input = document.getElementById("aiTextInput");
    const send = document.getElementById("aiSendBtn");
    if (fab && input && send) {
      fab.click();
      input.value = `Is vacancy ke baare mein short details batao (Eligibility, Age Limit, Documents, Photo/Sign size): ${title}`;
      send.click();
    }
  };

  // ---------------- ADMIN PANEL ----------------
  async function loadAdminOverview() {
    if (!getSavedToken()) return;
    try {
      const res = await fetch("/api/admin/overview");
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Admin access required");
        window.switchTab("homeTab");
        return;
      }

      document.getElementById("admTotalUsers").textContent = data.users.length;
      document.getElementById("admTotalPhotos").textContent = data.totals.total_photos || 0;
      document.getElementById("admTotalActions").textContent = data.totals.total_actions || 0;
      document.getElementById("admTotalLinks").textContent = data.links.length;

      document.getElementById("admRequireLoginCheck").checked = Boolean(data.requireLogin);
      document.getElementById("admNoticeInput").value = data.notice || "";

      const byUser = {};
      (data.featureStats || []).forEach((st) => {
        if (!byUser[st.user_id]) byUser[st.user_id] = [];
        byUser[st.user_id].push(`${st.feature}:${st.uses}`);
      });

      const tbody = document.getElementById("admUsersBody");
      tbody.innerHTML = data.users.map((u) => `
        <tr>
          <td><strong>${u.name}</strong><br/><span style="color:#94a3b8; font-size:0.72rem;">${u.identifier}</span></td>
          <td><span class="badge-pill ${u.role}">${u.role.toUpperCase()}</span></td>
          <td><span class="badge-pill ${u.status}">${u.status}</span></td>
          <td><strong style="color:#34d399;">${u.photos_count || 0}</strong></td>
          <td style="font-size:0.74rem; color:#cbd5e1;">${(byUser[u.id] || ["—"]).join(", ")}</td>
          <td style="font-size:0.72rem; color:#94a3b8;">${(u.last_active || "").slice(0, 16).replace("T", " ")}</td>
          <td>
            <div style="display:flex; gap:5px; flex-wrap:wrap;">
              ${u.status === "active"
                ? `<button class="mini-btn danger" onclick="admUserAction(${u.id}, 'block')">Block</button>`
                : `<button class="mini-btn" onclick="admUserAction(${u.id}, 'unblock')">Unblock</button>`}
              ${u.role !== "admin" ? `<button class="mini-btn" onclick="admUserAction(${u.id}, 'make_admin')">Admin</button>` : ""}
              <button class="mini-btn danger" onclick="admUserAction(${u.id}, 'delete')">✕</button>
            </div>
          </td>
        </tr>
      `).join("");

      const recentBody = document.getElementById("admRecentBody");
      recentBody.innerHTML = (data.recent || []).map((r) => `
        <tr>
          <td>${r.user_label}</td>
          <td><strong>${r.feature}</strong></td>
          <td>${r.action} ${r.meta ? `(${r.meta})` : ""}</td>
          <td>${r.photos_added || 0}</td>
          <td style="font-size:0.72rem; color:#94a3b8;">${(r.created_at || "").slice(0, 16).replace("T", " ")}</td>
        </tr>
      `).join("");

      const linksBody = document.getElementById("admLinksList");
      linksBody.innerHTML = (data.links || []).map((l) => `
        <div class="vacancy-item" style="padding:8px 12px;">
          <div class="vacancy-info">
            <strong>${l.title} <span class="portal-badge">${l.category}</span></strong>
            <span>${l.url}</span>
          </div>
          <button class="mini-btn danger" style="flex:0; padding:4px 10px;" onclick="admDeleteLink(${l.id})">✕</button>
        </div>
      `).join("");
    } catch {}
  }
  window.loadAdminOverview = loadAdminOverview;

  window.admUserAction = async (userId, action) => {
    if (action === "delete" && !confirm("Delete this user?")) return;
    const res = await fetch("/api/admin/user-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, action })
    });
    const d = await res.json();
    if (!res.ok) alert(d.error || "Action failed");
    loadAdminOverview();
  };

  window.admSaveSettings = async () => {
    const requireLoginVal = document.getElementById("admRequireLoginCheck").checked;
    const noticeVal = document.getElementById("admNoticeInput").value;
    await fetch("/api/admin/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requireLogin: requireLoginVal, notice: noticeVal })
    });
    bootstrapApp();
    window.showToast?.("Settings saved!");
  };

  window.admAddLink = async () => {
    const title = document.getElementById("admLinkTitle").value.trim();
    const url = document.getElementById("admLinkUrl").value.trim();
    const category = document.getElementById("admLinkCat").value;
    const badge = document.getElementById("admLinkBadge").value.trim();
    const res = await fetch("/api/admin/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, url, category, badge })
    });
    const d = await res.json();
    if (!res.ok) return alert(d.error || "Error");
    document.getElementById("admLinkTitle").value = "";
    document.getElementById("admLinkUrl").value = "";
    document.getElementById("admLinkBadge").value = "";
    loadAdminOverview();
    window.showToast?.("Link added!");
  };

  window.admDeleteLink = async (id) => {
    await fetch(`/api/admin/links?id=${id}`, { method: "DELETE" });
    loadAdminOverview();
  };
})();
