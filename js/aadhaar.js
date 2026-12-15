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

function bindActiveSheetToState() {
  const sh = aadhaarSheets[activeSheetIdx];
  state.front = sh.front;
  state.back = sh.back;
}
bindActiveSheetToState();

// ---------------- IN-APP LIVE CAMERA VIEWFINDER (NEVER KILLS ANDROID TAB!) ----------------
let _camStream = null;
let _camTorchOn = false;

function ensureLiveCamModal() {
  let modal = document.getElementById('aadhaarLiveCamModal');
  if (modal) return modal;

  modal = document.createElement('div');
  modal.id = 'aadhaarLiveCamModal';
  modal.style.cssText = [
    'position:fixed;inset:0;z-index:4000;background:#000;display:none;flex-direction:column;',
    'justify-content:space-between;overflow:hidden;touch-action:none;'
  ].join('');

  modal.innerHTML = `
    <div style="position:relative;z-index:4;display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:rgba(6,11,25,0.82);backdrop-filter:blur(8px);color:#fff;">
      <div>
        <strong id="camStepTitle" style="font-size:0.95rem;color:#38bdf8;">Aadhaar #1 — Capture FRONT</strong>
        <div id="camStepSub" style="font-size:0.72rem;color:#cbd5e1;">Card ko green box ke andar rakh kar click karo</div>
      </div>
      <div style="display:flex;gap:7px;">
        <button type="button" id="camTorchBtn" class="mini-btn" style="flex:0;padding:6px 10px;display:none;" onclick="toggleLiveCamTorch()">🔦</button>
        <button type="button" class="mini-btn danger" style="flex:0;padding:6px 12px;" onclick="closeLiveCamera()">✕ Close</button>
      </div>
    </div>

    <div style="position:relative;flex:1;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#000;">
      <video id="aadhaarCamVideo" autoplay playsinline muted style="width:100%;height:100%;object-fit:cover;"></video>
      <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;padding:18px;">
        <div style="width:92%;max-width:460px;aspect-ratio:85.6/54;border:2.5px solid #34d399;border-radius:14px;box-shadow:0 0 0 9999px rgba(0,0,0,0.48), 0 0 22px rgba(52,211,153,0.45);position:relative;">
          <span id="camFrameTag" style="position:absolute;top:-28px;left:50%;transform:translateX(-50%);background:#10b981;color:#042f2e;font-size:0.74rem;font-weight:900;padding:3px 12px;border-radius:999px;white-space:nowrap;">FRONT SIDE</span>
        </div>
      </div>
      <div id="camFlashFx" style="position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity 0.14s;"></div>
    </div>

    <div style="position:relative;z-index:4;padding:14px 16px 22px;background:rgba(6,11,25,0.92);display:flex;align-items:center;justify-content:space-between;gap:10px;">
      <button type="button" class="mini-btn" style="flex:0;padding:9px 12px;" onclick="switchCamTargetSide()">⇄ Front/Back</button>
      <button type="button" id="camShutterBtn" onclick="captureFromLiveCamera()" style="width:68px;height:68px;border-radius:50%;border:4px solid #38bdf8;background:#ffffff;cursor:pointer;box-shadow:0 0 22px rgba(56,189,248,0.55);font-size:1.4rem;">📸</button>
      <button type="button" id="camNextSheetBtn" class="mini-btn" style="flex:0;padding:9px 12px;border-color:#34d399;color:#6ee7b7;" onclick="camMoveToNextAadhaar()">➕ Next #2</button>
    </div>
  `;
  document.body.appendChild(modal);
  return modal;
}

function syncLiveCamLabels() {
  const side = state.nextTarget || 'front';
  const title = document.getElementById('camStepTitle');
  const tag = document.getElementById('camFrameTag');
  const nextBtn = document.getElementById('camNextSheetBtn');
  if (title) title.textContent = `Aadhaar #${activeSheetIdx + 1} — Capture ${side.toUpperCase()}`;
  if (tag) {
    tag.textContent = `AADHAAR #${activeSheetIdx + 1} • ${side.toUpperCase()}`;
    tag.style.background = side === 'front' ? '#10b981' : '#38bdf8';
  }
  if (nextBtn) {
    nextBtn.textContent = aadhaarSheets.length < MAX_AADHAAR_SHEETS
      ? `➕ Next #${activeSheetIdx + 2 <= MAX_AADHAAR_SHEETS ? aadhaarSheets.length + 1 : MAX_AADHAAR_SHEETS}`
      : '✓ Max 10';
    nextBtn.disabled = aadhaarSheets.length >= MAX_AADHAAR_SHEETS;
  }
}

window.startPhoneCameraScan = async function () {
  if (!state.front.cleanCanvas) setNextTarget('front');
  else if (!state.back.cleanCanvas) setNextTarget('back');
  else if (aadhaarSheets.length < MAX_AADHAAR_SHEETS) {
    window.addNewAadhaarSheet();
    setNextTarget('front');
  } else {
    setNextTarget('front');
  }

  // Try built-in Live Camera Viewfinder first (ZERO tab reload / ZERO Android app kill!)
  if (navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
    const modal = ensureLiveCamModal();
    const video = document.getElementById('aadhaarCamVideo');
    const torchBtn = document.getElementById('camTorchBtn');
    try {
      _camStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      });
      video.srcObject = _camStream;
      await video.play();
      _camTorchOn = false;

      // Show torch button if phone supports rear flash
      const track = _camStream.getVideoTracks()[0];
      const caps = track?.getCapabilities ? track.getCapabilities() : {};
      if (torchBtn) torchBtn.style.display = caps.torch ? 'inline-block' : 'none';

      syncLiveCamLabels();
      modal.style.display = 'flex';
      return;
    } catch (err) {
      console.warn('Live camera unavailable, falling back to file input:', err);
      closeLiveCamera();
    }
  }

  // Fallback only if browser denied/lacks getUserMedia
  document.getElementById('aadhaarCamInput')?.click();
};

window.toggleLiveCamTorch = async function () {
  if (!_camStream) return;
  const track = _camStream.getVideoTracks()[0];
  if (!track || !track.applyConstraints) return;
  try {
    _camTorchOn = !_camTorchOn;
    await track.applyConstraints({ advanced: [{ torch: _camTorchOn }] });
    const btn = document.getElementById('camTorchBtn');
    if (btn) btn.style.background = _camTorchOn ? '#f59e0b' : '';
  } catch {}
};

window.switchCamTargetSide = function () {
  setNextTarget(state.nextTarget === 'front' ? 'back' : 'front');
  syncLiveCamLabels();
};

window.camMoveToNextAadhaar = function () {
  if (window.addNewAadhaarSheet()) {
    setNextTarget('front');
    syncLiveCamLabels();
    showToast(`Ready for Aadhaar #${activeSheetIdx + 1} FRONT!`);
  }
};

window.closeLiveCamera = function () {
  if (_camStream) {
    _camStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
    _camStream = null;
  }
  _camTorchOn = false;
  const modal = document.getElementById('aadhaarLiveCamModal');
  const video = document.getElementById('aadhaarCamVideo');
  if (video) video.srcObject = null;
  if (modal) modal.style.display = 'none';
};

window.captureFromLiveCamera = async function () {
  const video = document.getElementById('aadhaarCamVideo');
  if (!video || !video.videoWidth || !video.videoHeight) return;

  // Quick camera shutter flash feedback
  const fx = document.getElementById('camFlashFx');
  if (fx) {
    fx.style.opacity = '0.75';
    setTimeout(() => { fx.style.opacity = '0'; }, 130);
  }

  const vw = video.videoWidth, vh = video.videoHeight;
  const maxDim = 1500;
  const sc = Math.min(1, maxDim / Math.max(vw, vh));
  const c = document.createElement('canvas');
  c.width = Math.round(vw * sc);
  c.height = Math.round(vh * sc);
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);

  const dataUrl = c.toDataURL('image/jpeg', 0.94);
  c.width = 0; c.height = 0;

  const img = await loadImageFromSrc(dataUrl);
  const capturedSide = state.nextTarget || 'front';
  const capturedSheet = activeSheetIdx;

  // Queue captured frame cleanly for DocAligner + PC Live Sync (camera stays open!)
  _aadhaarQueue.push({ img, targetSide: capturedSide, targetSheet: capturedSheet, fromLiveCam: true });

  // Advance camera guide smoothly: FRONT -> BACK -> Ready for Next Aadhaar
  if (capturedSide === 'front') {
    setNextTarget('back');
    syncLiveCamLabels();
    showToast(`📸 #${capturedSheet + 1} FRONT captured! Ab BACK click karo`);
  } else {
    showToast(`📸 #${capturedSheet + 1} BACK captured! Tap ➕ Next ya ✕ Close`);
    syncLiveCamLabels();
  }

  if (!_aadhaarBusy) drainAadhaarQueue();
};

// ---------------- INIT UI ----------------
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

  // Fallback file input (only used if getUserMedia is unavailable)
  const camInput = document.createElement('input');
  camInput.type = 'file';
  camInput.id = 'aadhaarCamInput';
  camInput.accept = 'image/*';
  camInput.setAttribute('capture', 'environment');
  camInput.hidden = true;
  aadhaarZone.parentNode.insertBefore(camInput, aadhaarZone);
  camInput.addEventListener('change', (e) => {
    if (e.target.files?.length) enqueueAadhaarFiles(Array.from(e.target.files), camInput);
  });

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

  const camBar = document.createElement('div');
  camBar.id = 'aadhaarCamControls';
  camBar.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-bottom:12px;';
  camBar.innerHTML = `
    <button type="button" class="btn-main btn-primary full-width" style="padding:10px 12px;" onclick="startPhoneCameraScan()">📷 Live Camera Scan (Front → Back)</button>
    <label class="inline-check" style="justify-content:space-between;padding:7px 10px;border-radius:9px;background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.35);color:#a7f3d0;">
      <span style="display:inline-flex;align-items:center;gap:6px;">
        <input type="checkbox" id="aadhaarLiveSyncCheck" checked />
        🔄 Live Sync to My PC (Same Login ID)
      </span>
      <span id="aadhaarSyncBadge" style="font-size:0.7rem;color:#34d399;font-weight:800;">ON</span>
    </label>
  `;
  aadhaarZone.insertAdjacentElement('afterend', camBar);

  document.getElementById('aadhaarLiveSyncCheck')?.addEventListener('change', (e) => {
    const b = document.getElementById('aadhaarSyncBadge');
    if (b) {
      b.textContent = e.target.checked ? 'ON' : 'OFF';
      b.style.color = e.target.checked ? '#34d399' : '#94a3b8';
    }
  });

  renderAadhaarSheetBar();
})();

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

window.addNewAadhaarSheet = function () {
  if (aadhaarSheets.length >= MAX_AADHAAR_SHEETS) {
    showToast(`Max ${MAX_AADHAAR_SHEETS} Aadhaars reached!`);
    return false;
  }
  aadhaarSheets.push(makeEmptySheet());
  window.selectAadhaarSheet(aadhaarSheets.length - 1);
  return true;
};

// ---------------- FILE READING & QUEUE ----------------
function isValidImageFile(f) {
  if (!f) return false;
  if (!f.type) return true;
  if (f.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
}

async function readImageFileFast(file, maxDim = 1500) {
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
        img.src = c.toDataURL('image/jpeg', 0.94);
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
          out.src = c.toDataURL('image/jpeg', 0.94);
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
  if (e.target.files?.length) enqueueAadhaarFiles(Array.from(e.target.files), aadhaarInput);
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
      const img = await readImageFileFast(file, 1500);
      _aadhaarQueue.push({ img, targetSide: null, targetSheet: null, fromLiveCam: false });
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
      const item = _aadhaarQueue.shift();
      const { img, fromLiveCam } = item;

      const sheetIdx = item.targetSheet !== null ? item.targetSheet : activeSheetIdx;
      const sh = aadhaarSheets[sheetIdx] || aadhaarSheets[activeSheetIdx];
      const target = item.targetSide || state.nextTarget || 'front';

      if (!fromLiveCam) {
        setNextTarget(target === 'front' ? 'back' : 'front');
      }
      sh[target].rawImg = img;

      const aiAutoCrop = document.getElementById('autoSetCheck')?.checked !== false;
      if (sheetIdx === activeSheetIdx) {
        showImmediateSlotPreview(target, img, aiAutoCrop ? '⚡ AI Cropping...' : 'Adjust Crop');
      }

      if (!aiAutoCrop && !fromLiveCam) {
        setProgress(false);
        openCropModal({ mode: 'aadhaar', side: target }, img, false, getDefaultCorners(img, 0.01));
        continue;
      }

      const det = typeof window.docAlignerDetect === 'function'
        ? await window.docAlignerDetect(img, !fromLiveCam)
        : { corners: getDefaultCorners(img, 0.01), source: 'full' };

      sh[target].corners = det.corners;
      sh[target].warpedCanvas = await warpPerspectiveAsync(img, det.corners);
      const contrast = Number(document.getElementById('contrastSlider').value) / 100;
      sh[target].cleanCanvas = await applyScanFilterAsync(sh[target].warpedCanvas, state.filter, contrast);

      if (sheetIdx === activeSheetIdx) {
        updateAadhaarSlotUI(target);
        renderA4();
      }
      renderAadhaarSheetBar();

      const syncOn = document.getElementById('aadhaarLiveSyncCheck')?.checked;
      if (syncOn && typeof window.syncAadhaarCardToMyPC === 'function' && sh[target].warpedCanvas) {
        window.syncAadhaarCardToMyPC(sheetIdx, target, sh[target].warpedCanvas);
      }

      if (!fromLiveCam) {
        showToast(
          det.source === 'docaligner'
            ? `⚡ #${sheetIdx + 1} ${target.toUpperCase()} cropped${syncOn ? ' • Syncing PC!' : ''}`
            : (det.errorMsg || `#${sheetIdx + 1} ${target.toUpperCase()} added`)
        );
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

  await processAadhaarSide(targetSide);
  setNextTarget(targetSide === 'front' ? 'back' : 'front');
  renderAadhaarSheetBar();
  renderA4();
  showToast(`📱 Aadhaar #${idx + 1} ${targetSide.toUpperCase()} synced live from Phone!`);
};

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
    await processAadhaarSide(side);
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
    if (sh.front.warpedCanvas) sh.front.cleanCanvas = await applyScanFilterAsync(sh.front.warpedCanvas, state.filter, contrast);
    if (sh.back.warpedCanvas) sh.back.cleanCanvas = await applyScanFilterAsync(sh.back.warpedCanvas, state.filter, contrast);
  }
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  renderA4();
}

async function processAadhaarSide(side) {
  const warped = state[side].warpedCanvas;
  if (!warped) return;
  const contrast = Number(document.getElementById('contrastSlider').value) / 100;
  state[side].cleanCanvas = await applyScanFilterAsync(warped, state.filter, contrast);
  updateAadhaarSlotUI(side);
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

function drawAadhaarA4ToCanvas(canvas, sheetObj = aadhaarSheets[activeSheetIdx]) {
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
        ctx.lineWidth = Math.max(1, 0.35 * pxPerMm);
        ctx.strokeRect(cardX, y, cardW, cardH);
      }
    } else if (canvas.id === 'a4PreviewCanvas') {
      ctx.save();
      ctx.strokeStyle = '#cbd5e1';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.strokeRect(cardX, y, cardW, cardH);
      ctx.fillStyle = '#94a3b8';
      ctx.font = `bold ${Math.round(5 * pxPerMm)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cardX + cardW / 2, y + cardH / 2);
      ctx.restore();
    }
  };

  drawCard(sheetObj.front.cleanCanvas, fDims, frontY, `AADHAAR #${activeSheetIdx + 1} FRONT`);
  drawCard(sheetObj.back.cleanCanvas, bDims, backY, `AADHAAR #${activeSheetIdx + 1} BACK`);
}

function renderA4() {
  drawAadhaarA4ToCanvas(document.getElementById('a4PreviewCanvas'), aadhaarSheets[activeSheetIdx]);
}
window.renderA4 = renderA4;

function createAadhaarPrintCanvas(sheetObj = aadhaarSheets[activeSheetIdx]) {
  const hi = document.createElement('canvas');
  hi.width = 1654; hi.height = 2339;
  drawAadhaarA4ToCanvas(hi, sheetObj);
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
