(function () {
  const TOKEN_KEY = "docstudio_token";
  let currentUser = null;
  let requireLogin = false;
  let authMode = "login";

  const EXTRA_TITLES = {
    ocrTab: "Gemini Smart OCR",
    pdfSplitTab: "PDF Split & Merge Studio",
    vacancyTab: "Sarkari Jobs & Portals",
    adminTab: "Admin Control Panel"
  };

  // Enhance window.switchTab with extra titles + optional login gate + view tracking
  const origSwitchTab = window.switchTab;
  window.switchTab = function (tabId, btn) {
    if (requireLogin && !currentUser && tabId !== "homeTab" && tabId !== "vacancyTab") {
      openAuthModal("login", "Is tool ko chalane ke liye pehle Login karein.");
      return;
    }
    if (origSwitchTab) origSwitchTab(tabId, btn);
    const titleEl = document.getElementById("activeToolTitle");
    if (titleEl && EXTRA_TITLES[tabId]) titleEl.textContent = EXTRA_TITLES[tabId];
    if (tabId === "vacancyTab") loadVacancies();
    if (tabId === "adminTab") loadAdminOverview();
  };

  // ---------------- TRACKING HELPER ----------------
  function trackFeatureUsage(feature, action, photos = 0, meta = "") {
    const token = localStorage.getItem(TOKEN_KEY);
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    fetch("/api/track", {
      method: "POST",
      headers,
      keepalive: true,
      body: JSON.stringify({ feature, action, photos, meta })
    }).catch(() => {});
  }
  window.trackFeatureUsage = trackFeatureUsage;

  // Hook into existing tool Export/Print buttons to track exact Passport photo counts & feature usage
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

  // Also hook global export functions for Aadhaar, CardPrint, Multi
  setTimeout(() => {
    ["downloadAadhaarPDF", "downloadAadhaarJPG", "printAadhaar"].forEach((fn) => {
      if (typeof window[fn] === "function") {
        const orig = window[fn];
        window[fn] = function (...a) {
          trackFeatureUsage("aadhaar", fn, 0);
          return orig.apply(this, a);
        };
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
        window[fn] = function (...a) {
          trackFeatureUsage("multi", fn, 0);
          return orig.apply(this, a);
        };
      }
    });
  }, 1500);

  // ---------------- AUTH UI ----------------
  function syncAuthUI() {
    const authBtn = document.getElementById("navAuthBtn");
    const adminBtn = document.getElementById("navAdminBtn");
    if (authBtn) {
      authBtn.textContent = currentUser ? `👤 ${currentUser.name.split(" ")[0]} (Logout)` : "👤 Login";
    }
    if (adminBtn) {
      adminBtn.classList.toggle("show", Boolean(currentUser && currentUser.role === "admin"));
    }
  }

  window.onNavAuthClick = () => {
    if (currentUser) {
      if (confirm(`Logout from ${currentUser.name}?`)) {
        localStorage.removeItem(TOKEN_KEY);
        currentUser = null;
        syncAuthUI();
        if (document.getElementById("adminTab")?.classList.contains("active")) {
          window.switchTab("homeTab");
        }
        window.showToast?.("Logged out");
      }
    } else {
      openAuthModal("login");
    }
  };

  function openAuthModal(mode = "login", hint = "") {
    authMode = mode;
    document.getElementById("authModal").classList.add("open");
    document.getElementById("authModeLoginBtn").classList.toggle("active", mode === "login");
    document.getElementById("authModeRegBtn").classList.toggle("active", mode === "register");
    document.getElementById("authNameWrap").style.display = mode === "register" ? "block" : "none";
    document.getElementById("authSubmitBtn").textContent = mode === "register" ? "Create Account" : "Login";
    document.getElementById("authErrorMsg").textContent = hint || "";
  }
  window.openAuthModal = openAuthModal;
  window.closeAuthModal = () => document.getElementById("authModal").classList.remove("open");
  window.setAuthMode = (m) => openAuthModal(m);

  window.submitAuthForm = async () => {
    const name = document.getElementById("authNameInput").value.trim();
    const identifier = document.getElementById("authIdInput").value.trim();
    const password = document.getElementById("authPassInput").value;
    const errEl = document.getElementById("authErrorMsg");
    errEl.textContent = "";

    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, identifier, password })
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        errEl.textContent = data.error || "Failed";
        return;
      }
      localStorage.setItem(TOKEN_KEY, data.token);
      currentUser = data.user;
      syncAuthUI();
      window.closeAuthModal();
      window.showToast?.(`Welcome, ${currentUser.name}!`);
    } catch {
      errEl.textContent = "Network error";
    }
  };

  // ---------------- BOOTSTRAP (User + Notice + Portals) ----------------
  async function bootstrapApp() {
    try {
      const headers = {};
      const token = localStorage.getItem(TOKEN_KEY);
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch("/api/public/bootstrap", { headers });
      const data = await res.json();
      currentUser = data.user || null;
      requireLogin = Boolean(data.requireLogin);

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
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) return;
    try {
      const res = await fetch("/api/admin/overview", {
        headers: { Authorization: `Bearer ${token}` }
      });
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

      // Map per-user feature breakdown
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
    const token = localStorage.getItem(TOKEN_KEY);
    const res = await fetch("/api/admin/user-action", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ userId, action })
    });
    const d = await res.json();
    if (!res.ok) alert(d.error || "Action failed");
    loadAdminOverview();
  };

  window.admSaveSettings = async () => {
    const token = localStorage.getItem(TOKEN_KEY);
    const requireLoginVal = document.getElementById("admRequireLoginCheck").checked;
    const noticeVal = document.getElementById("admNoticeInput").value;
    await fetch("/api/admin/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ requireLogin: requireLoginVal, notice: noticeVal })
    });
    bootstrapApp();
    window.showToast?.("Settings saved!");
  };

  window.admAddLink = async () => {
    const token = localStorage.getItem(TOKEN_KEY);
    const title = document.getElementById("admLinkTitle").value.trim();
    const url = document.getElementById("admLinkUrl").value.trim();
    const category = document.getElementById("admLinkCat").value;
    const badge = document.getElementById("admLinkBadge").value.trim();
    const res = await fetch("/api/admin/links", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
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
    const token = localStorage.getItem(TOKEN_KEY);
    await fetch(`/api/admin/links?id=${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` }
    });
    loadAdminOverview();
  };
})();
