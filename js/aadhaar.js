const CARD_WIDTH_MM = { small: 86, medium: 110, large: 135 };
const MAX_AADHAAR_SHEETS = 10;

const aadhaarZone = document.getElementById('aadhaarDropZone');
const aadhaarInput = document.getElementById('aadhaarFileInput');

function makeEmptySide() {
  return { rawImg: null, warpedCanvas: null, cleanCanvas: null, corners: null };
}
function makeEmptySheet() {
  return { front: makeEmptySide(), back: makeEmptySide() };
}

const aadhaarSheets = [makeEmptySheet()];
let activeSheetIdx = 0;

const liveCam = {
  stream: null,
  track: null,
  facingMode: 'environment',
  torchOn: false,
  targetSide: 'front',
  busy: false
};

function bindActiveSheetToState() {
  const sh = aadhaarSheets[activeSheetIdx];
  state.front = sh.front;
  state.back = sh.back;
}
bindActiveSheetToState();

// ---------------- INIT UI: 1-10 SHEET BAR + IN-APP CAMERA + MINI A4 PREVIEW GALLERY ----------------
(function initAadhaarUI() {
  const cb = document.getElementById('autoSetCheck');
  if (cb) {
    cb.checked = true;
    const lbl = cb.closest('label');
    if (lbl) {
      lbl.innerHTML = '';
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(' ⚡ AI Auto-Crop'));
    }
  }

  state.filter = 'original';
  document.querySelectorAll('#aadhaarTab [data-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === 'original');
  });

  // 1. 1-10 Aadhaar Switcher Bar
  const sheetBar = document.createElement('div');
  sheetBar.id = 'aadhaarSheetBar';
  sheetBar.style.cssText = 'margin-bottom:10px;padding:9px 10px;border-radius:10px;background:rgba(15,23,42,0.72);border:1px solid rgba(56,189,248,0.28);';
  sheetBar.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px;">
      <span style="font-size:0.74rem;font-weight:800;color:#bae6fd;" id="aadhaarSheetCountLbl">Aadhaar A4 Pages (1 / 10)</span>
      <button type="button" class="mini-btn" id="aadhaarAddSheetBtn" style="flex:0;padding:4px 9px;" onclick="addNewAadhaarSheet()">➕ Next Aadhaar</button>
    </div>
    <div id="aadhaarSheetPills" style="display:flex;flex-wrap:wrap;gap:5px;"></div>
  `;
  aadhaarZone.parentNode.insertBefore(sheetBar, aadhaarZone);

  // 2. Phone Camera Scan + Live PC Sync Controls
  const camBar = document.createElement('div');
  camBar.id = 'aadhaarCamControls';
  camBar.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-bottom:12px;';
  camBar.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;">
      <button type="button" class="btn-main btn-primary" id="aadhaarCamScanBtn" style="flex:1;padding:10px 12px;" onclick="startPhoneCameraScan()">📷 Live Camera Scan (Front → Back)</button>
    </div>
    <label class="inline-check" style="justify-content:space-between;padding:7px 10px;border-radius:9px;background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.35);color:#a7f3d0;">
      <span style="display:inline-flex;align-items:center;gap:6px;">
        <input type="checkbox" id="aadhaarLiveSyncCheck" checked />
        🔄 Turbo Live Sync to PC (Same Login ID)
      </span>
      <span id="aadhaarSyncBadge" style="font-size:0.7rem;color:#34d399;font-weight:800;">ON</span>
    </label>
    <div id="aadhaarCamNextPrompt" style="display:none;padding:10px 12px;border-radius:10px;background:linear-gradient(135deg,rgba(37,99,235,0.22),rgba(16,185,129,0.22));border:1px solid #38bdf8;text-align:center;">
      <div id="aadhaarCamNextText" style="font-size:0.82rem;font-weight:800;color:#fff;margin-bottom:8px;"></div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn-main btn-success" id="aadhaarCamNextBtn" style="flex:1;padding:9px;" onclick="triggerNextCameraStep()">➕ Scan Next Aadhaar</button>
        <button type="button" class="btn-main btn-dark" style="padding:9px 14px;" onclick="closeCameraPrompt()">Done</button>
      </div>
    </div>
  `;
  aadhaarZone.insertAdjacentElement('afterend', camBar);

  // 3. Miniature A4 Pages Preview Gallery directly BELOW the Big Main A4 Preview!
  const bigA4Box = document.querySelector('#aadhaarTab .studio-panel .a4-container');
  if (bigA4Box && !document.getElementById('aadhaarMiniGalleryWrap')) {
    const miniWrap = document.createElement('div');
    miniWrap.id = 'aadhaarMiniGalleryWrap';
    miniWrap.style.cssText = 'width:100%;margin-top:16px;padding-top:14px;border-top:1px solid rgba(59,130,246,0.24);display:none;';
    miniWrap.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
        <strong id="aadhaarMiniTitle" style="font-size:0.84rem;color:#bae6fd;">📄 All A4 Pages (1)</strong>
        <button type="button" class="mini-btn" style="flex:0;padding:5px 11px;background:rgba(16,185,129,0.2);border-color:rgba(16,185,129,0.5);color:#6ee7b7;" onclick="printAadhaar()">🖨️ Print All Pages</button>
      </div>
      <div id="aadhaarMiniGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(122px,1fr));gap:10px;"></div>
    `;
    bigA4Box.insertAdjacentElement('afterend', miniWrap);
  }

  // 4. Full-Screen In-App Live Camera Modal
  if (!document.getElementById('aadhaarLiveCamModal')) {
    const camModalHtml = `
      <div id="aadhaarLiveCamModal" style="display:none;position:fixed;inset:0;z-index:3400;background:#000;flex-direction:column;overflow:hidden;touch-action:none;">
        <div style="position:relative;flex:1;min-height:0;overflow:hidden;display:flex;align-items:center;justify-content:center;background:#000;">
          <video id="aadCamVideo" autoplay playsinline muted style="width:100%;height:100%;object-fit:cover;"></video>

          <div style="position:absolute;inset:0;pointer-events:none;display:flex;flex-direction:column;align-items:center;justify-content:center;">
            <div id="aadCamGuideBox" style="width:86%;max-width:440px;aspect-ratio:85.6 / 54;border:2.5px solid #38bdf8;border-radius:14px;box-shadow:0 0 0 9999px rgba(0,0,0,0.42), 0 0 24px rgba(56,189,248,0.45);position:relative;">
              <span style="position:absolute;bottom:-28px;left:50%;transform:translateX(-50%);white-space:nowrap;font-size:0.74rem;font-weight:700;color:#e2e8f0;background:rgba(0,0,0,0.65);padding:3px 10px;border-radius:999px;">Keep card inside box with slight margin</span>
            </div>
          </div>

          <div id="aadCamFlash" style="position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity 0.14s ease;"></div>

          <div style="position:absolute;top:0;left:0;right:0;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px;background:linear-gradient(180deg,rgba(0,0,0,0.78),transparent);">
            <span id="aadCamStepPill" style="padding:6px 13px;border-radius:999px;background:linear-gradient(135deg,#2563eb,#7c3aed);color:#fff;font-size:0.8rem;font-weight:800;letter-spacing:0.3px;">AADHAAR #1 • SCAN FRONT</span>
            <div style="display:flex;gap:8px;">
              <button type="button" id="aadCamTorchBtn" onclick="toggleLiveCamTorch()" style="display:none;border:1px solid rgba(255,255,255,0.3);background:rgba(15,23,42,0.75);color:#fff;border-radius:999px;padding:7px 11px;font-size:0.8rem;font-weight:700;cursor:pointer;">🔦</button>
              <button type="button" onclick="flipLiveCamFacing()" style="border:1px solid rgba(255,255,255,0.3);background:rgba(15,23,42,0.75);color:#fff;border-radius:999px;padding:7px 11px;font-size:0.8rem;font-weight:700;cursor:pointer;">🔄</button>
              <button type="button" onclick="closeLiveCamera()" style="border:1px solid rgba(244,63,94,0.6);background:rgba(244,63,94,0.28);color:#fff;border-radius:999px;padding:7px 13px;font-size:0.82rem;font-weight:800;cursor:pointer;">✕</button>
            </div>
          </div>
        </div>

        <div style="padding:18px 20px 26px;background:#070b14;border-top:1px solid rgba(148,163,184,0.2);display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <button type="button" onclick="toggleLiveCamSide()" id="aadCamSideSwitchBtn" style="min-width:86px;padding:9px 12px;border-radius:10px;border:1px solid rgba(148,163,184,0.3);background:#131b2e;color:#cbd5e1;font-size:0.76rem;font-weight:700;cursor:pointer;">Side: FRONT</button>

          <button type="button" id="aadCamShutterBtn" onclick="captureLiveCamFrame()" style="width:70px;height:70px;border-radius:50%;border:4px solid #38bdf8;background:#ffffff;box-shadow:0 0 24px rgba(56,189,248,0.55);cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:1.5rem;" aria-label="Capture Photo">📷</button>

          <button type="button" onclick="closeLiveCamera()" style="min-width:86px;padding:9px 12px;border-radius:10px;border:1px solid rgba(16,185,129,0.5);background:rgba(16,185,129,0.2);color:#6ee7b7;font-size:0.8rem;font-weight:800;cursor:pointer;">✓ Done</button>
        </div>
      </div>
    `;
    document.body.insertAdjacentHTML('beforeend', camModalHtml);
  }

  document.getElementById('aadhaarLiveSyncCheck')?.addEventListener('change', (e) => {
    const b = document.getElementById('aadhaarSyncBadge');
    if (b) {
      b.textContent = e.target.checked ? 'ON' : 'OFF';
      b.style.color = e.target.checked ? '#34d399' : '#94a3b8';
    }
  });

  renderAadhaarSheetBar();
})();

// ---------------- IN-APP LIVE CAMERA ENGINE ----------------
function updateLiveCamLabels() {
  const pill = document.getElementById('aadCamStepPill');
  const sideBtn = document.getElementById('aadCamSideSwitchBtn');
  const guide = document.getElementById('aadCamGuideBox');
  const isBack = liveCam.targetSide === 'back';

  if (pill) {
    pill.textContent = `AADHAAR #${activeSheetIdx + 1} • SCAN ${liveCam.targetSide.toUpperCase()}`;
    pill.style.background = isBack
      ? 'linear-gradient(135deg,#059669,#10b981)'
      : 'linear-gradient(135deg,#2563eb,#7c3aed)';
  }
  if (sideBtn) sideBtn.textContent = `Side: ${liveCam.targetSide.toUpperCase()}`;
  if (guide) guide.style.borderColor = isBack ? '#34d399' : '#38bdf8';
}

function stopLiveCamStream() {
  if (liveCam.stream) {
    liveCam.stream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    liveCam.stream = null;
    liveCam.track = null;
    liveCam.torchOn = false;
  }
  const v = document.getElementById('aadCamVideo');
  if (v) v.srcObject = null;
}

async function openLiveCameraStream() {
  stopLiveCamStream();
  const modal = document.getElementById('aadhaarLiveCamModal');
  const video = document.getElementById('aadCamVideo');
  const torchBtn = document.getElementById('aadCamTorchBtn');
  if (!modal || !video) return;

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('Live camera not supported — select from Gallery');
    aadhaarInput.click();
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: liveCam.facingMode },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: false
    });

    liveCam.stream = stream;
    liveCam.track = stream.getVideoTracks()[0] || null;
    video.srcObject = stream;
    modal.style.display = 'flex';
    updateLiveCamLabels();
    await video.play().catch(() => {});

    if (torchBtn) {
      const caps = liveCam.track?.getCapabilities ? liveCam.track.getCapabilities() : {};
      torchBtn.style.display = caps.torch ? 'inline-flex' : 'none';
      torchBtn.style.background = 'rgba(15,23,42,0.75)';
    }
  } catch (err) {
    console.warn('Camera permission/error:', err);
    modal.style.display = 'none';
    showToast('Camera permission allow karo (browser address bar lock icon se)!');
  }
}

window.startPhoneCameraScan = function () {
  closeCameraPrompt();
  if (!state.front.cleanCanvas) liveCam.targetSide = 'front';
  else if (!state.back.cleanCanvas) liveCam.targetSide = 'back';
  else if (aadhaarSheets.length < MAX_AADHAAR_SHEETS) {
    window.addNewAadhaarSheet();
    liveCam.targetSide = 'front';
  } else {
    liveCam.targetSide = 'front';
  }
  setNextTarget(liveCam.targetSide);
  openLiveCameraStream();
};

window.closeLiveCamera = function () {
  stopLiveCamStream();
  const modal = document.getElementById('aadhaarLiveCamModal');
  if (modal) modal.style.display = 'none';
};

window.toggleLiveCamSide = function () {
  liveCam.targetSide = liveCam.targetSide === 'front' ? 'back' : 'front';
  setNextTarget(liveCam.targetSide);
  updateLiveCamLabels();
};

window.flipLiveCamFacing = function () {
  liveCam.facingMode = liveCam.facingMode === 'environment' ? 'user' : 'environment';
  openLiveCameraStream();
};

window.toggleLiveCamTorch = async function () {
  if (!liveCam.track || !liveCam.track.applyConstraints) return;
  try {
    liveCam.torchOn = !liveCam.torchOn;
    await liveCam.track.applyConstraints({ advanced: [{ torch: liveCam.torchOn }] });
    const btn = document.getElementById('aadCamTorchBtn');
    if (btn) btn.style.background = liveCam.torchOn ? '#eab308' : 'rgba(15,23,42,0.75)';
  } catch {
    liveCam.torchOn = false;
  }
};

window.captureLiveCamFrame = async function () {
  if (liveCam.busy) return;
  const video = document.getElementById('aadCamVideo');
  if (!video || !video.videoWidth || !video.videoHeight) return;

  liveCam.busy = true;
  try {
    const flash = document.getElementById('aadCamFlash');
    if (flash) {
      flash.style.opacity = '0.7';
      setTimeout(() => { flash.style.opacity = '0'; }, 100);
    }

    const maxDim = 1350;
    const sc = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(video.videoWidth * sc);
    c.height = Math.round(video.videoHeight * sc);
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);

    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => { c.width = 0; c.height = 0; resolve(im); };
      im.onerror = reject;
      im.src = c.toDataURL('image/jpeg', 0.92);
    });

    const capturedSide = liveCam.targetSide;
    setNextTarget(capturedSide);

    _aadhaarQueue.push({ img, forcedSide: capturedSide });
    if (!_aadhaarBusy) drainAadhaarQueue();

    if (capturedSide === 'front') {
      liveCam.targetSide = 'back';
      updateLiveCamLabels();
      showToast(`✅ #${activeSheetIdx + 1} FRONT captured! Ab BACK click karo`);
    } else {
      window.closeLiveCamera();
      showCameraNextPrompt('next_sheet');
    }
  } catch (err) {
    console.error('Live capture error:', err);
    showToast('Capture error — try again');
  } finally {
    setTimeout(() => { liveCam.busy = false; }, 180);
  }
};

// ---------------- MULTI-AADHAAR SHEETS (1 TO 10) + MINI A4 PREVIEW GALLERY ----------------
function hasSheetAnyCard(sh) {
  return Boolean(sh.front.cleanCanvas || sh.back.cleanCanvas);
}

function getReadySheets() {
  return aadhaarSheets.filter(hasSheetAnyCard);
}

function renderAadhaarSheetBar() {
  const pillsEl = document.getElementById('aadhaarSheetPills');
  const lblEl = document.getElementById('aadhaarSheetCountLbl');
  const addBtn = document.getElementById('aadhaarAddSheetBtn');
  if (!pillsEl) return;

  const readyCnt = getReadySheets().length;
  if (lblEl) {
    lblEl.textContent = `Aadhaar #${activeSheetIdx + 1} • (${readyCnt}/${aadhaarSheets.length} Ready • Max ${MAX_AADHAAR_SHEETS})`;
  }
  if (addBtn) addBtn.disabled = aadhaarSheets.length >= MAX_AADHAAR_SHEETS;

  pillsEl.innerHTML = aadhaarSheets.map((sh, i) => {
    const active = i === activeSheetIdx;
    const fOk = Boolean(sh.front.cleanCanvas);
    const bOk = Boolean(sh.back.cleanCanvas);
    const mark = fOk && bOk ? ' ✓' : (fOk || bOk ? ' •' : '');
    const style = active
      ? 'background:linear-gradient(135deg,#3b82f6,#8b5cf6);color:#fff;border-color:transparent;'
      : (fOk || bOk ? 'border-color:rgba(16,185,129,0.55);color:#6ee7b7;' : '');
    return `<button type="button" class="mini-btn" style="flex:0;padding:4px 10px;${style}" onclick="selectAadhaarSheet(${i})">#${i + 1}${mark}</button>`;
  }).join('');

  const printBtn = document.querySelector('#aadhaarTab .btn-success');
  if (printBtn) {
    printBtn.textContent = readyCnt > 1 ? `🖨️ Print All ${readyCnt} A4 Sheets` : '🖨️ Print A4 Sheet';
  }
}

// Renders ALL scanned A4 sheets below the main big A4 preview!
function renderMiniA4Gallery() {
  const wrap = document.getElementById('aadhaarMiniGalleryWrap');
  const grid = document.getElementById('aadhaarMiniGrid');
  const titleEl = document.getElementById('aadhaarMiniTitle');
  if (!wrap || !grid) return;

  const hasAny = aadhaarSheets.some(hasSheetAnyCard) || aadhaarSheets.length > 1;
  if (!hasAny) {
    wrap.style.display = 'none';
    grid.innerHTML = '';
    return;
  }

  wrap.style.display = 'block';
  const readyCnt = getReadySheets().length;
  if (titleEl) {
    titleEl.textContent = `📄 Scanned A4 Pages (${readyCnt} Ready / ${aadhaarSheets.length} Total)`;
  }

  grid.innerHTML = aadhaarSheets.map((sh, i) => {
    const isSel = i === activeSheetIdx;
    const fOk = Boolean(sh.front.cleanCanvas);
    const bOk = Boolean(sh.back.cleanCanvas);
    const badge = fOk && bOk ? 'F+B ✓' : (fOk ? 'Front' : (bOk ? 'Back' : 'Empty'));
    const borderCss = isSel
      ? 'border:2px solid #38bdf8;box-shadow:0 0 16px rgba(56,189,248,0.4);background:rgba(37,99,235,0.16);'
      : 'border:1px solid rgba(148,163,184,0.22);background:rgba(15,23,42,0.75);';

    return `
      <div onclick="selectAadhaarSheet(${i})" style="${borderCss}border-radius:10px;padding:7px;cursor:pointer;display:flex;flex-direction:column;gap:5px;transition:transform 0.15s;">
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:0.7rem;font-weight:800;color:${isSel ? '#38bdf8' : '#e2e8f0'};">
          <span>Page #${i + 1} (${badge})</span>
          ${aadhaarSheets.length > 1 ? `<button type="button" onclick="event.stopPropagation(); removeAadhaarSheet(${i})" style="border:none;background:rgba(244,63,94,0.2);color:#fda4af;border-radius:5px;padding:1px 6px;font-size:0.68rem;font-weight:800;cursor:pointer;">✕</button>` : ''}
        </div>
        <div style="width:100%;aspect-ratio:210/297;background:#fff;border-radius:4px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.45);">
          <canvas id="aadMiniCanvas_${i}" width="210" height="297" style="width:100%;height:100%;display:block;"></canvas>
        </div>
      </div>
    `;
  }).join('');

  for (let i = 0; i < aadhaarSheets.length; i++) {
    const mc = document.getElementById(`aadMiniCanvas_${i}`);
    if (mc) drawAadhaarA4ToCanvas(mc, aadhaarSheets[i], i, true);
  }
}

window.selectAadhaarSheet = function (idx) {
  if (idx < 0 || idx >= aadhaarSheets.length) return;
  activeSheetIdx = idx;
  bindActiveSheetToState();
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  setNextTarget(!state.front.cleanCanvas ? 'front' : (!state.back.cleanCanvas ? 'back' : 'front'));
  renderAadhaarSheetBar();
  renderA4();
};

window.removeAadhaarSheet = function (idx) {
  if (aadhaarSheets.length <= 1) return clearAllAadhaar();
  aadhaarSheets.splice(idx, 1);
  if (activeSheetIdx >= aadhaarSheets.length) activeSheetIdx = aadhaarSheets.length - 1;
  window.selectAadhaarSheet(activeSheetIdx);
};

window.addNewAadhaarSheet = function () {
  if (aadhaarSheets.length >= MAX_AADHAAR_SHEETS) {
    showToast(`Max ${MAX_AADHAAR_SHEETS} Aadhaars reached!`);
    return false;
  }
  aadhaarSheets.push(makeEmptySheet());
  window.selectAadhaarSheet(aadhaarSheets.length - 1);
  return true;
};

function showCameraNextPrompt(mode) {
  const box = document.getElementById('aadhaarCamNextPrompt');
  const txt = document.getElementById('aadhaarCamNextText');
  const btn = document.getElementById('aadhaarCamNextBtn');
  if (!box || !txt || !btn) return;

  if (mode === 'next_sheet') {
    if (aadhaarSheets.length < MAX_AADHAAR_SHEETS) {
      txt.textContent = `✅ Aadhaar #${activeSheetIdx + 1} Done! Agla Aadhaar scan karna hai?`;
      btn.style.display = 'flex';
      btn.textContent = `➕ Scan Next Aadhaar (#${aadhaarSheets.length + 1})`;
      box.style.display = 'block';
    } else {
      txt.textContent = `🎉 All ${MAX_AADHAAR_SHEETS} Aadhaars Ready!`;
      btn.style.display = 'none';
      box.style.display = 'block';
    }
  } else {
    box.style.display = 'none';
  }
}

window.triggerNextCameraStep = function () {
  closeCameraPrompt();
  if (window.addNewAadhaarSheet()) {
    liveCam.targetSide = 'front';
    setNextTarget('front');
    openLiveCameraStream();
  }
};

window.closeCameraPrompt = function () {
  const box = document.getElementById('aadhaarCamNextPrompt');
  if (box) box.style.display = 'none';
};

// ---------------- FILE READING & TURBO QUEUE ----------------
function isValidImageFile(f) {
  if (!f) return false;
  if (!f.type) return true;
  if (f.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
}

async function readImageFileFast(file, maxDim = 1350) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      const sc = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * sc));
      c.height = Math.max(1, Math.round(bmp.height * sc));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close?.();
      return await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => { c.width = 0; c.height = 0; resolve(img); };
        img.onerror = reject;
        img.src = c.toDataURL('image/jpeg', 0.92);
      });
    } catch {}
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        if (img.width > maxDim || img.height > maxDim) {
          const sc = maxDim / Math.max(img.width, img.height);
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * sc);
          c.height = Math.round(img.height * sc);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          const out = new Image();
          out.onload = () => { c.width = 0; c.height = 0; resolve(out); };
          out.onerror = () => resolve(img);
          out.src = c.toDataURL('image/jpeg', 0.92);
        } else {
          resolve(img);
        }
      };
      img.onerror = () => reject(new Error('Image decode failed'));
      img.src = ev.target.result;
    };
    reader.onerror = () => reject(new Error('File read failed'));
    reader.readAsDataURL(file);
  });
}

aadhaarZone.addEventListener('click', () => aadhaarInput.click());
aadhaarInput.addEventListener('change', (e) => {
  if (e.target.files?.length) {
    enqueueAadhaarFiles(Array.from(e.target.files), aadhaarInput);
  }
});
aadhaarZone.addEventListener('dragover', (e) => { e.preventDefault(); aadhaarZone.classList.add('dragover'); });
aadhaarZone.addEventListener('dragleave', () => aadhaarZone.classList.remove('dragover'));
aadhaarZone.addEventListener('drop', (e) => {
  e.preventDefault();
  aadhaarZone.classList.remove('dragover');
  if (e.dataTransfer.files?.length) enqueueAadhaarFiles(Array.from(e.dataTransfer.files), null);
});

function setNextTarget(side) {
  state.nextTarget = side;
  document.getElementById('frontSlotCard').classList.toggle('targeted', side === 'front');
  document.getElementById('backSlotCard').classList.toggle('targeted', side === 'back');
  document.getElementById('nextSlotBadge').innerText =
    `Aadhaar #${activeSheetIdx + 1} • Next: ${side.toUpperCase()}`;
}

function showImmediateSlotPreview(side, img, statusText = '⚡ AI Cropping...') {
  const box = document.getElementById(side + 'PreviewBox');
  const st = document.getElementById(side + 'Status');
  if (box && img?.src) box.innerHTML = `<img src="${img.src}" alt="${side}" />`;
  if (st) { st.innerText = statusText; st.style.color = '#38bdf8'; }
}

const _aadhaarQueue = [];
let _aadhaarBusy = false;

async function enqueueAadhaarFiles(files, inputEl = null) {
  const imgs = Array.from(files || []).filter(isValidImageFile).slice(0, 2);
  if (!imgs.length) {
    if (inputEl) inputEl.value = '';
    return;
  }

  try {
    for (const file of imgs) {
      const img = await readImageFileFast(file, 1350);
      _aadhaarQueue.push({ img, forcedSide: null });
    }
  } catch (err) {
    console.error('Read error:', err);
    showToast('Photo read error — try again');
  } finally {
    if (inputEl) inputEl.value = '';
  }

  if (_aadhaarBusy) return;
  drainAadhaarQueue();
}

async function drainAadhaarQueue() {
  if (_aadhaarBusy) return;
  _aadhaarBusy = true;

  try {
    while (_aadhaarQueue.length > 0) {
      const { img, forcedSide } = _aadhaarQueue.shift();
      const sheetIdxNow = activeSheetIdx;
      const target = forcedSide || state.nextTarget || 'front';
      setNextTarget(target === 'front' ? 'back' : 'front');
      state[target].rawImg = img;

      const aiAutoCrop = document.getElementById('autoSetCheck')?.checked !== false;
      showImmediateSlotPreview(target, img, aiAutoCrop ? '⚡ AI Cropping...' : 'Adjust Crop');

      if (!aiAutoCrop) {
        setProgress(false);
        openCropModal({ mode: 'aadhaar', side: target }, img, false, getDefaultCorners(img, 0.01));
        continue;
      }

      const camOpen = document.getElementById('aadhaarLiveCamModal')?.style.display === 'flex';
      const t0 = performance.now();
      const det = typeof window.docAlignerDetect === 'function'
        ? await window.docAlignerDetect(img, !camOpen)
        : { corners: getDefaultCorners(img, 0.01), source: 'full' };

      const warped = await warpPerspectiveAsync(img, det.corners);
      aadhaarSheets[sheetIdxNow][target].corners = det.corners;
      aadhaarSheets[sheetIdxNow][target].warpedCanvas = warped;

      // TURBO SYNC: Fire upload to PC IN PARALLEL right now (zero wait for local filter!)
      const syncOn = document.getElementById('aadhaarLiveSyncCheck')?.checked;
      if (syncOn && typeof window.syncAadhaarCardToMyPC === 'function' && warped) {
        window.syncAadhaarCardToMyPC(sheetIdxNow, target, warped);
      }

      await processAadhaarSide(target, sheetIdxNow);
      renderAadhaarSheetBar();
      renderA4();

      if (!camOpen) {
        const ms = Math.round(performance.now() - t0);
        if (det.source === 'docaligner') {
          showToast(`⚡ #${sheetIdxNow + 1} ${target.toUpperCase()} cropped (${ms}ms)`);
        } else if (det.errorMsg) {
          showToast(det.errorMsg);
        } else {
          showToast(`#${sheetIdxNow + 1} ${target.toUpperCase()} added`);
        }
      }
    }
  } catch (err) {
    console.error('Aadhaar processing error:', err);
    showToast('Processing error — please try again');
  } finally {
    _aadhaarBusy = false;
    setProgress(false);
  }
}

window.handleAadhaarFiles = (files) => enqueueAadhaarFiles(files, null);

// ---------------- INSTANT LIVE RECEIVER FROM PHONE (PC!) ----------------
window.receiveSyncedAadhaarCard = async function (sheetIdx, side, dataUrl) {
  const idx = Math.max(0, Math.min(MAX_AADHAAR_SHEETS - 1, Number(sheetIdx) || 0));
  while (aadhaarSheets.length <= idx) {
    aadhaarSheets.push(makeEmptySheet());
  }

  if (state.activeTab === 'homeTab' && typeof window.switchTab === 'function') {
    window.switchTab('aadhaarTab');
  }

  activeSheetIdx = idx;
  bindActiveSheetToState();

  const targetSide = side === 'back' ? 'back' : 'front';
  const img = await loadImageFromSrc(dataUrl);
  const warped = document.createElement('canvas');
  warped.width = img.width;
  warped.height = img.height;
  warped.getContext('2d').drawImage(img, 0, 0);

  state[targetSide].rawImg = img;
  state[targetSide].corners = getDefaultCorners(img, 0);
  state[targetSide].warpedCanvas = warped;

  await processAadhaarSide(targetSide, idx);
  setNextTarget(targetSide === 'front' ? 'back' : 'front');
  renderAadhaarSheetBar();
  renderA4();
  showToast(`📱 Aadhaar #${idx + 1} ${targetSide.toUpperCase()} live on PC!`);
};

// ---------------- SLOT ACTIONS ----------------
function swapAadhaarSides() {
  const sh = aadhaarSheets[activeSheetIdx];
  [sh.front, sh.back] = [sh.back, sh.front];
  bindActiveSheetToState();
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  renderAadhaarSheetBar();
  renderA4();
}

function clearAadhaarSide(side) {
  aadhaarSheets[activeSheetIdx][side] = makeEmptySide();
  bindActiveSheetToState();
  updateAadhaarSlotUI(side);
  setNextTarget(side);
  renderAadhaarSheetBar();
  renderA4();
}

function clearAllAadhaar() {
  if (aadhaarSheets.length > 1 && !confirm(`Clear all ${aadhaarSheets.length} Aadhaar sheets?`)) return;
  aadhaarSheets.length = 0;
  aadhaarSheets.push(makeEmptySheet());
  activeSheetIdx = 0;
  bindActiveSheetToState();
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  setNextTarget('front');
  closeCameraPrompt();
  renderAadhaarSheetBar();
  renderA4();
}

function rotateAadhaar(side) {
  if (!state[side].rawImg) return;
  const img = state[side].rawImg;
  const off = document.createElement('canvas');
  off.width = img.height; off.height = img.width;
  const octx = off.getContext('2d');
  octx.translate(off.width / 2, off.height / 2);
  octx.rotate(Math.PI / 2);
  octx.drawImage(img, -img.width / 2, -img.height / 2);

  off.toBlob(async (blob) => {
    off.width = 0; off.height = 0;
    const rot = await blobToImage(blob);
    state[side].rawImg = rot;
    if (state[side].corners) {
      state[side].corners = orderQuad(state[side].corners.map(p => ({ x: img.height - p.y, y: p.x })));
    } else {
      state[side].corners = getDefaultCorners(rot, 0.01);
    }
    state[side].warpedCanvas = await warpPerspectiveAsync(rot, state[side].corners);
    await processAadhaarSide(side, activeSheetIdx);
    renderA4();
  }, 'image/jpeg', 0.93);
}

function updateAadhaarSlotUI(side) {
  const box = document.getElementById(side + 'PreviewBox');
  const st = document.getElementById(side + 'Status');
  if (state[side].cleanCanvas) {
    box.innerHTML = `<img src="${state[side].cleanCanvas.toDataURL('image/jpeg', 0.80)}" alt="${side}" />`;
    st.innerText = 'Ready';
    st.style.color = '#10b981';
  } else {
    box.innerHTML = 'No Image';
    st.innerText = 'Empty';
    st.style.color = '#64748b';
  }
}

function openRecropAadhaar(side) {
  if (!state[side].rawImg) {
    setNextTarget(side);
    aadhaarInput.click();
    return;
  }
  openCropModal({ mode: 'aadhaar', side }, state[side].rawImg, false, state[side].corners || getDefaultCorners(state[side].rawImg, 0.01));
}

function setAadhaarFilter(mode, btn) {
  state.filter = mode;
  document.querySelectorAll('[data-filter]').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  reprocessAllAadhaar();
}

let _contrastTimer = null;
function onContrastSlide() {
  document.getElementById('contrastVal').innerText = document.getElementById('contrastSlider').value + '%';
  clearTimeout(_contrastTimer);
  _contrastTimer = setTimeout(reprocessAllAadhaar, 75);
}

async function reprocessAllAadhaar() {
  const contrast = Number(document.getElementById('contrastSlider').value) / 100;
  for (const sh of aadhaarSheets) {
    if (sh.front.warpedCanvas) {
      sh.front.cleanCanvas = state.filter === 'original' ? sh.front.warpedCanvas : await applyScanFilterAsync(sh.front.warpedCanvas, state.filter, contrast);
    }
    if (sh.back.warpedCanvas) {
      sh.back.cleanCanvas = state.filter === 'original' ? sh.back.warpedCanvas : await applyScanFilterAsync(sh.back.warpedCanvas, state.filter, contrast);
    }
  }
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  renderA4();
}

async function processAadhaarSide(side, idx = activeSheetIdx) {
  const sh = aadhaarSheets[idx] || aadhaarSheets[activeSheetIdx];
  const warped = sh[side].warpedCanvas;
  if (!warped) return;
  if (state.filter === 'original') {
    sh[side].cleanCanvas = warped;
  } else {
    const contrast = Number(document.getElementById('contrastSlider').value) / 100;
    sh[side].cleanCanvas = await applyScanFilterAsync(warped, state.filter, contrast);
  }
  if (idx === activeSheetIdx) updateAadhaarSlotUI(side);
  renderAadhaarSheetBar();
}
window.processAadhaarSide = processAadhaarSide;

function setSize(sizeKey, btn) {
  state.size = sizeKey;
  document.querySelectorAll('[data-size]').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  renderA4();
}

let _a4Raf = false;
function scheduleA4Render() {
  if (_a4Raf) return;
  _a4Raf = true;
  requestAnimationFrame(() => { _a4Raf = false; renderA4(); });
}

function getCardDimsMm(canvas, targetWidthMm) {
  if (!canvas) return { w: targetWidthMm, h: targetWidthMm * 0.63 };
  let wMm = targetWidthMm;
  let hMm = wMm * (canvas.height / canvas.width);
  if (hMm > 118) { hMm = 118; wMm = hMm * (canvas.width / canvas.height); }
  return { w: wMm, h: hMm };
}

function drawAadhaarA4ToCanvas(canvas, sheetObj = aadhaarSheets[activeSheetIdx], sheetIndex = activeSheetIdx, showPlaceholders = true) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const pxPerMm = W / 210;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const targetW = CARD_WIDTH_MM[state.size];
  const fDims = getCardDimsMm(sheetObj.front.cleanCanvas, targetW);
  const bDims = getCardDimsMm(sheetObj.back.cleanCanvas, targetW);

  let topMarginMm = Number(document.getElementById('topMarginSlider').value);
  let gapMm = Number(document.getElementById('gapSlider').value);
  const showBorder = document.getElementById('borderCheck').checked;

  const totalH = topMarginMm + fDims.h + gapMm + bDims.h;
  if (totalH > 285) {
    const overflow = totalH - 285;
    topMarginMm = Math.max(8, topMarginMm - overflow * 0.6);
    gapMm = Math.max(6, gapMm - overflow * 0.4);
  }

  const frontY = topMarginMm * pxPerMm;
  const backY = (topMarginMm + fDims.h + gapMm) * pxPerMm;

  const drawCard = (c, dims, y, label) => {
    const cardW = dims.w * pxPerMm;
    const cardH = dims.h * pxPerMm;
    const cardX = (W - cardW) / 2;

    if (c) {
      ctx.drawImage(c, cardX, y, cardW, cardH);
      if (showBorder) {
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = Math.max(0.8, 0.35 * pxPerMm);
        ctx.strokeRect(cardX, y, cardW, cardH);
      }
    } else if (showPlaceholders) {
      ctx.save();
      ctx.strokeStyle = '#cbd5e1';
      ctx.setLineDash([Math.max(3, 8 * (W / 840)), Math.max(2, 6 * (W / 840))]);
      ctx.lineWidth = Math.max(1, 2 * (W / 840));
      ctx.strokeRect(cardX, y, cardW, cardH);
      ctx.fillStyle = '#94a3b8';
      ctx.font = `bold ${Math.max(8, Math.round(5 * pxPerMm))}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cardX + cardW / 2, y + cardH / 2);
      ctx.restore();
    }
  };

  drawCard(sheetObj.front.cleanCanvas, fDims, frontY, `#${sheetIndex + 1} FRONT`);
  drawCard(sheetObj.back.cleanCanvas, bDims, backY, `#${sheetIndex + 1} BACK`);
}

function renderA4() {
  const bigCanvas = document.getElementById('a4PreviewCanvas');
  if (bigCanvas) {
    drawAadhaarA4ToCanvas(bigCanvas, aadhaarSheets[activeSheetIdx], activeSheetIdx, true);
  }
  renderMiniA4Gallery();
}
window.renderA4 = renderA4;

function createAadhaarPrintCanvas(sheetObj = aadhaarSheets[activeSheetIdx]) {
  const hi = document.createElement('canvas');
  hi.width = 1654; hi.height = 2339;
  drawAadhaarA4ToCanvas(hi, sheetObj, activeSheetIdx, false);
  return hi;
}

function checkAadhaarReady() {
  if (!getReadySheets().length) {
    alert('Please upload or scan at least one Front or Back image first.');
    return false;
  }
  return true;
}

function printAadhaar() {
  if (!checkAadhaarReady()) return;
  const ready = getReadySheets();
  const pages = ready.map((sh) => {
    const c = createAadhaarPrintCanvas(sh);
    const data = c.toDataURL('image/jpeg', 0.94);
    c.width = 0; c.height = 0;
    return data;
  });
  triggerPrint(pages);
}

async function downloadAadhaarJPG() {
  if (!checkAadhaarReady()) return;
  const ready = getReadySheets();
  if (ready.length === 1) {
    const c = createAadhaarPrintCanvas(ready[0]);
    c.toBlob((blob) => {
      c.width = 0; c.height = 0;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.download = `Aadhaar-A4-${Date.now()}.jpg`;
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }, 'image/jpeg', 0.94);
    return;
  }

  try {
    const JSZipLib = await ensureJSZip();
    const zip = new JSZipLib();
    setProgress(true, `Packing ${ready.length} Aadhaar JPGs...`, 40);
    for (let i = 0; i < ready.length; i++) {
      const c = createAadhaarPrintCanvas(ready[i]);
      const b = await canvasToBlob(c, 'image/jpeg', 0.94);
      c.width = 0; c.height = 0;
      zip.file(`Aadhaar-${i + 1}.jpg`, b);
    }
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    setProgress(false);
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Aadhaar-${ready.length}-Pages.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch {
    setProgress(false);
    alert('ZIP engine failed to load.');
  }
}

async function downloadAadhaarPDF() {
  if (!checkAadhaarReady()) return;
  const ready = getReadySheets();
  try {
    const jsPDF = await ensureJsPDF();
    setProgress(false);
    if (!jsPDF) { alert('PDF engine failed to load.'); return; }
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    ready.forEach((sh, idx) => {
      if (idx > 0) doc.addPage('a4', 'portrait');
      const c = createAadhaarPrintCanvas(sh);
      doc.addImage(c.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 210, 297);
      c.width = 0; c.height = 0;
    });
    doc.save(`Aadhaar-A4-${ready.length}pages-${Date.now()}.pdf`);
  } catch {
    setProgress(false);
    alert('Could not load PDF engine. Use Print -> Save as PDF.');
  }
}

async function addAadhaarToMultiPage() {
  if (!checkAadhaarReady()) return;
  const ready = getReadySheets();
  for (let i = 0; i < ready.length; i++) {
    const c = createAadhaarPrintCanvas(ready[i]);
    await addSheetCanvasToMultiPage(c, `Aadhaar #${i + 1}`);
    c.width = 0; c.height = 0;
  }
}

renderA4();
