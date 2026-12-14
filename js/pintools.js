(function () {
  const LS_KEY = 'docstudio_pinned_tools_v1';
  let pinnedIds = [];
  let ctxTargetTab = null;

  // Inject clean styling for Pinned section, subtle pin button & Right-Click Context Menu
  const style = document.createElement('style');
  style.textContent = `
    .bento-pin-btn {
      position: absolute;
      top: 9px;
      right: 9px;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      border: 1px solid rgba(148,163,184,0.28);
      background: rgba(15,23,42,0.82);
      color: #94a3b8;
      font-size: 0.74rem;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      opacity: 0.55;
      z-index: 6;
      transition: all 0.16s ease;
    }
    .bento-card:hover .bento-pin-btn,
    .bento-pin-btn.pinned { opacity: 1; }
    .bento-pin-btn:hover {
      border-color: #38bdf8;
      color: #ffffff;
      transform: scale(1.12);
    }
    .bento-pin-btn.pinned {
      background: linear-gradient(135deg, rgba(59,130,246,0.38), rgba(139,92,246,0.42));
      border-color: #38bdf8;
      color: #fde047;
      box-shadow: 0 0 12px rgba(56,189,248,0.4);
    }
    .bento-card:has(.bento-count-badge) .bento-pin-btn {
      top: 34px;
    }
    #pinnedToolsSec {
      display: none;
      margin-bottom: 26px;
      padding: 16px;
      border-radius: 14px;
      background: linear-gradient(135deg, rgba(37,99,235,0.09), rgba(139,92,246,0.09));
      border: 1px solid rgba(56,189,248,0.28);
    }
    #pinnedToolsSec.show { display: block; }
    .pin-sec-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
      gap: 10px;
    }
    .pin-sec-hint {
      font-size: 0.72rem;
      color: #94a3b8;
      font-weight: 600;
    }
    .pin-ctx-menu {
      position: fixed;
      z-index: 3500;
      min-width: 190px;
      padding: 6px;
      border-radius: 12px;
      background: rgba(15,23,42,0.96);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border: 1px solid rgba(139,92,246,0.45);
      box-shadow: 0 18px 46px rgba(0,0,0,0.72);
      display: none;
      flex-direction: column;
      gap: 3px;
    }
    .pin-ctx-menu.open { display: flex; }
    .pin-ctx-item {
      border: none;
      background: transparent;
      color: #e2e8f0;
      text-align: left;
      padding: 8px 11px;
      border-radius: 8px;
      font-size: 0.8rem;
      font-weight: 700;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .pin-ctx-item:hover {
      background: rgba(59,130,246,0.22);
      color: #ffffff;
    }
    .pin-ctx-item.danger { color: #fda4af; }
    .pin-ctx-item.danger:hover { background: rgba(244,63,94,0.22); }
    .pin-ctx-sep {
      height: 1px;
      background: rgba(148,163,184,0.18);
      margin: 3px 4px;
    }
  `;
  document.head.appendChild(style);

  function extractTabId(card) {
    if (!card) return '';
    if (card.dataset.pintab) return card.dataset.pintab;
    const oc = card.getAttribute('onclick') || '';
    const m = oc.match(/switchTab\(\s*['"]([^'"]+)['"]/);
    return m ? m[1] : '';
  }

  function loadLocalPins() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveLocalPins(arr) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(arr)); } catch {}
  }

  async function saveCloudPins(arr) {
    try {
      if (!localStorage.getItem('docstudio_token')) return;
      await fetch('/api/user/pins', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pins: arr })
      });
    } catch {}
  }

  async function syncUserPinsFromCloud() {
    try {
      if (!localStorage.getItem('docstudio_token')) return;
      const res = await fetch('/api/user/pins');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.pins)) {
        pinnedIds = data.pins.filter((x) => typeof x === 'string');
        saveLocalPins(pinnedIds);
        renderPinnedSection();
      }
    } catch {}
  }

  function ensurePinnedSection() {
    let sec = document.getElementById('pinnedToolsSec');
    if (sec) return sec;
    const homeTab = document.getElementById('homeTab');
    if (!homeTab) return null;

    sec = document.createElement('div');
    sec.id = 'pinnedToolsSec';
    sec.className = 'bento-section';
    sec.innerHTML = `
      <div class="pin-sec-head">
        <h2 class="bento-title" style="margin:0;">📌 Pinned Tools</h2>
        <span class="pin-sec-hint">Right-click or tap 📌 to Pin / Unpin</span>
      </div>
      <div class="bento-grid" id="pinnedToolsGrid"></div>
    `;
    homeTab.insertBefore(sec, homeTab.firstChild);
    return sec;
  }

  function ensureContextMenu() {
    let menu = document.getElementById('pinContextMenu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'pinContextMenu';
    menu.className = 'pin-ctx-menu';
    document.body.appendChild(menu);

    document.addEventListener('click', () => menu.classList.remove('open'));
    window.addEventListener('scroll', () => menu.classList.remove('open'), true);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') menu.classList.remove('open');
    });
    return menu;
  }

  function openContextMenu(tabId, x, y) {
    ctxTargetTab = tabId;
    const menu = ensureContextMenu();
    const isPinned = pinnedIds.includes(tabId);
    const idx = pinnedIds.indexOf(tabId);

    let html = `
      <button class="pin-ctx-item" data-act="open">🚀 Open Tool</button>
      <div class="pin-ctx-sep"></div>
      <button class="pin-ctx-item ${isPinned ? 'danger' : ''}" data-act="toggle">
        ${isPinned ? '📍 Unpin from Top' : '📌 Pin to Top'}
      </button>
    `;

    if (isPinned && pinnedIds.length > 1) {
      html += `<div class="pin-ctx-sep"></div>`;
      if (idx > 0) html += `<button class="pin-ctx-item" data-act="left">⬅ Move Left</button>`;
      if (idx < pinnedIds.length - 1) html += `<button class="pin-ctx-item" data-act="right">➡ Move Right</button>`;
    }

    menu.innerHTML = html;
    menu.querySelectorAll('.pin-ctx-item').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        menu.classList.remove('open');
        const act = btn.dataset.act;
        if (act === 'open') window.switchTab?.(ctxTargetTab);
        else if (act === 'toggle') togglePinTool(ctxTargetTab);
        else if (act === 'left') movePinnedTool(ctxTargetTab, -1);
        else if (act === 'right') movePinnedTool(ctxTargetTab, 1);
      });
    });

    menu.classList.add('open');
    const mw = menu.offsetWidth || 200;
    const mh = menu.offsetHeight || 140;
    const left = Math.min(window.innerWidth - mw - 10, Math.max(10, x));
    const top = Math.min(window.innerHeight - mh - 10, Math.max(10, y));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function togglePinTool(tabId) {
    if (!tabId) return;
    const idx = pinnedIds.indexOf(tabId);
    if (idx === -1) {
      pinnedIds.push(tabId);
      window.showToast?.('📌 Pinned to Top!');
    } else {
      pinnedIds.splice(idx, 1);
      window.showToast?.('Unpinned tool');
    }
    saveLocalPins(pinnedIds);
    saveCloudPins(pinnedIds);
    renderPinnedSection();
  }

  function movePinnedTool(tabId, delta) {
    const idx = pinnedIds.indexOf(tabId);
    const next = idx + delta;
    if (idx === -1 || next < 0 || next >= pinnedIds.length) return;
    [pinnedIds[idx], pinnedIds[next]] = [pinnedIds[next], pinnedIds[idx]];
    saveLocalPins(pinnedIds);
    saveCloudPins(pinnedIds);
    renderPinnedSection();
  }

  function attachCardPinButton(card, tabId, isPinned) {
    let btn = card.querySelector('.bento-pin-btn');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bento-pin-btn';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        togglePinTool(tabId);
      });
      card.appendChild(btn);
    }
    btn.classList.toggle('pinned', isPinned);
    btn.textContent = '📌';
    btn.title = isPinned ? 'Unpin tool (or Right-click)' : 'Pin to Top (or Right-click)';
  }

  function renderPinnedSection() {
    const sec = ensurePinnedSection();
    const grid = document.getElementById('pinnedToolsGrid');
    if (!sec || !grid) return;

    // Collect original source cards (exclude clones inside #pinnedToolsGrid)
    const sourceCards = {};
    document.querySelectorAll('#homeTab .bento-section:not(#pinnedToolsSec) .bento-card').forEach((card) => {
      const tabId = extractTabId(card);
      if (!tabId) return;
      card.dataset.pintab = tabId;
      sourceCards[tabId] = card;
      attachCardPinButton(card, tabId, pinnedIds.includes(tabId));
    });

    // Clean out any invalid pinned IDs
    pinnedIds = pinnedIds.filter((id) => Boolean(sourceCards[id]));

    if (!pinnedIds.length) {
      sec.classList.remove('show');
      grid.innerHTML = '';
      return;
    }

    sec.classList.add('show');
    grid.innerHTML = '';

    pinnedIds.forEach((tabId) => {
      const orig = sourceCards[tabId];
      if (!orig) return;
      const clone = orig.cloneNode(true);
      clone.dataset.pintab = tabId;

      // Avoid duplicate IDs inside cloned card (like #pageCountBadge)
      clone.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));

      // Re-wire pin button on cloned card
      const oldBtn = clone.querySelector('.bento-pin-btn');
      if (oldBtn) oldBtn.remove();
      attachCardPinButton(clone, tabId, true);

      grid.appendChild(clone);
    });
  }

  function bindGlobalPinEvents() {
    const homeTab = document.getElementById('homeTab');
    if (!homeTab) return;

    // PC Right-Click Context Menu on any Bento Tool Card
    homeTab.addEventListener('contextmenu', (e) => {
      const card = e.target.closest('.bento-card');
      if (!card) return;
      const tabId = extractTabId(card);
      if (!tabId) return;
      e.preventDefault();
      openContextMenu(tabId, e.clientX, e.clientY);
    });

    // Mobile Long-Press (480ms) on any Bento Tool Card
    let lpTimer = null;
    let lpStart = null;
    homeTab.addEventListener('touchstart', (e) => {
      if (e.target.closest('.bento-pin-btn')) return;
      const card = e.target.closest('.bento-card');
      if (!card || e.touches.length !== 1) return;
      const tabId = extractTabId(card);
      if (!tabId) return;
      const t = e.touches[0];
      lpStart = { x: t.clientX, y: t.clientY };
      clearTimeout(lpTimer);
      lpTimer = setTimeout(() => {
        openContextMenu(tabId, t.clientX, t.clientY);
      }, 480);
    }, { passive: true });

    homeTab.addEventListener('touchmove', (e) => {
      if (!lpTimer || !lpStart || !e.touches.length) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - lpStart.x, t.clientY - lpStart.y) > 12) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    }, { passive: true });

    homeTab.addEventListener('touchend', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
    homeTab.addEventListener('touchcancel', () => { clearTimeout(lpTimer); lpTimer = null; }, { passive: true });
  }

  function initPinTools() {
    pinnedIds = loadLocalPins();
    bindGlobalPinEvents();
    renderPinnedSection();
    setTimeout(syncUserPinsFromCloud, 450);
  }

  window.syncUserPinsFromCloud = syncUserPinsFromCloud;
  window.togglePinTool = togglePinTool;
  window.renderPinnedSection = renderPinnedSection;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initPinTools, 120));
  } else {
    setTimeout(initPinTools, 120);
  }
})();