const CARD_WIDTH_MM = { small: 86, medium: 110, large: 135 };
const MAX_AADHAAR_SHEETS = 10;

const aadhaarZone = document.getElementById('aadhaarDropZone');
const aadhaarInput = document.getElementById('aadhaarFileInput');

// 1 to 10 independent Aadhaar A4 sheets (each has its own FRONT & BACK!)
function makeEmptySide() {
  return { rawImg: null, warpedCanvas: null, cleanCanvas: null, corners: null };
}
function makeEmptySheet() {
  return { front: makeEmptySide(), back: makeEmptySide() };
}

const aadhaarSheets = [makeEmptySheet()];
let activeSheetIdx = 0;
let cameraFlowActive = false;

// Point core.js state.front & state.back directly to active sheet (100% Crop Modal compatible!)
function bindActiveSheetToState() {
  const sh = aadhaarSheets[activeSheetIdx];
  state.front = sh.front;
  state.back = sh.back;
}
bindActiveSheetToState();

// ---------------- INIT UI: 1-10 SHEET BAR + CAMERA SCAN + LIVE SYNC TO PC ----------------
(function initAadhaarUI() {
  // 1. Clean AI Auto-Crop checkbox & Default Filter = Original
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

  // 2. Hidden Phone Back-Camera Input
  const camInput = document.createElement('input');
  camInput.type = 'file';
  camInput.id = 'aadhaarCamInput';
  camInput.accept = 'image/*';
  camInput.setAttribute('capture', 'environment');
  camInput.hidden = true;
  aadhaarZone.parentNode.insertBefore(camInput, aadhaarZone);

  camInput.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      enqueueAadhaarFiles(Array.from(e.target.files), camInput, true);
    }
  });

  // 3. Multi-Aadhaar Switcher Bar (1 to 10 Separate A4 Sheets!)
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

  // 4. Phone Camera Scan + Auto-Sync to My PC Controls
  const camBar = document.createElement('div');
  camBar.id = 'aadhaarCamControls';
  camBar.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-bottom:12px;';
  camBar.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;">
      <button type="button" class="btn-main btn-primary" id="aadhaarCamScanBtn" style="flex:1;padding:10px 12px;" onclick="startPhoneCameraScan()">📷 Camera Scan (Front → Back)</button>
    </div>
    <label class="inline-check" style="justify-content:space-between;padding:7px 10px;border-radius:9px;background:rgba(16,185,129,0.12);border:1px solid rgba(52,211,153,0.35);color:#a7f3d0;">
      <span style="display:inline-flex;align-items:center;gap:6px;">
        <input type="checkbox" id="aadhaarLiveSyncCheck" checked />
        🔄 Live Sync to My PC (Same Login ID)
      </span>
      <span id="aadhaarSyncBadge" style="font-size:0.7rem;color:#34d399;font-weight:800;">ON</span>
    </label>
    <div id="aadhaarCamNextPrompt" style="display:none;padding:10px 12px;border-radius:10px;background:linear-gradient(135deg,rgba(37,99,235,0.22),rgba(16,185,129,0.22));border:1px solid #38bdf8;text-align:center;">
      <div id="aadhaarCamNextText" style="font-size:0.82rem;font-weight:800;color:#fff;margin-bottom:8px;"></div>
      <div style="display:flex;gap:8px;">
        <button type="button" class="btn-main btn-success" id="aadhaarCamNextBtn" style="flex:1;padding:9px;" onclick="triggerNextCameraStep()">📷 Capture BACK</button>
        <button type="button" class="btn-main btn-dark" style="padding:9px 14px;" onclick="closeCameraPrompt()">Done</button>
      </div>
    </div>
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

  // Update Print button label when multiple Aadhaars are loaded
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

// ---------------- PHONE CAMERA GUIDED SCAN (FRONT -> BACK -> NEXT AADHAAR) ----------------
let _nextCamAction = 'front';

window.startPhoneCameraScan = function () {
  cameraFlowActive = true;
  if (!state.front.cleanCanvas) setNextTarget('front');
  else if (!state.back.cleanCanvas) setNextTarget('back');
  else if (aadhaarSheets.length < MAX_AADHAAR_SHEETS) {
    window.addNewAadhaarSheet();
    setNextTarget('front');
  } else {
    setNextTarget('front');
  }
  document.getElementById('aadhaarCamInput')?.click();
};

function showCameraNextPrompt(mode) {
  const box = document.getElementById('aadhaarCamNextPrompt');
  const txt = document.getElementById('aadhaarCamNextText');
  const btn = document.getElementById('aadhaarCamNextBtn');
  if (!box || !txt || !btn) return;

  _nextCamAction = mode;
  if (mode === 'back') {
    txt.textContent = `✅ Aadhaar #${activeSheetIdx + 1} FRONT Set! Ab card palat ke BACK click karo:`;
    btn.textContent = `📷 Capture BACK (#${activeSheetIdx + 1})`;
    box.style.display = 'block';
  } else if (mode === 'next_sheet') {
    if (aadhaarSheets.length < MAX_AADHAAR_SHEETS) {
      txt.textContent = `✅ Aadhaar #${activeSheetIdx + 1} Complete! Agla Aadhaar scan karna hai?`;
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
  document.getElementById('aadhaarCamNextPrompt').style.display = 'none';
  if (_nextCamAction === 'back') {
    setNextTarget('back');
    document.getElementById('aadhaarCamInput')?.click();
  } else if (_nextCamAction === 'next_sheet') {
    if (window.addNewAadhaarSheet()) {
      setNextTarget('front');
      document.getElementById('aadhaarCamInput')?.click();
    }
  }
};

window.closeCameraPrompt = function () {
  cameraFlowActive = false;
  const box = document.getElementById('aadhaarCamNextPrompt');
  if (box) box.style.display = 'none';
};

// ---------------- FILE READING & SMART QUEUE ----------------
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
  if (e.target.files?.length) {
    enqueueAadhaarFiles(Array.from(e.target.files), aadhaarInput, false);
  }
});
aadhaarZone.addEventListener('dragover', (e) => { e.preventDefault(); aadhaarZone.classList.add('dragover'); });
aadhaarZone.addEventListener('dragleave', () => aadhaarZone.classList.remove('dragover'));
aadhaarZone.addEventListener('drop', (e) => {
  e.preventDefault();
  aadhaarZone.classList.remove('dragover');
  if (e.dataTransfer.files?.length) enqueueAadhaarFiles(Array.from(e.dataTransfer.files), null, false);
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

async function enqueueAadhaarFiles(files, inputEl = null, fromCamera = false) {
  const imgs = Array.from(files || []).filter(isValidImageFile).slice(0, 2);
  if (!imgs.length) {
    if (inputEl) inputEl.value = '';
    return;
  }

  try {
    for (const file of imgs) {
      const img = await readImageFileFast(file, 1500);
      _aadhaarQueue.push({ img, fromCamera });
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
      const { img, fromCamera } = _aadhaarQueue.shift();
      const target = state.nextTarget || 'front';
      setNextTarget(target === 'front' ? 'back' : 'front');
      state[target].rawImg = img;

      const aiAutoCrop = document.getElementById('autoSetCheck')?.checked !== false;
      showImmediateSlotPreview(target, img, aiAutoCrop ? '⚡ AI Cropping...' : 'Adjust Crop');

      if (!aiAutoCrop) {
        setProgress(false);
        openCropModal({ mode: 'aadhaar', side: target }, img, false, getDefaultCorners(img, 0.01));
        continue;
      }

      const t0 = performance.now();
      const det = typeof window.docAlignerDetect === 'function'
        ? await window.docAlignerDetect(img, true)
        : { corners: getDefaultCorners(img, 0.01), source: 'full' };

      state[target].corners = det.corners;
      state[target].warpedCanvas = await warpPerspectiveAsync(img, det.corners);
      await processAadhaarSide(target);
      renderAadhaarSheetBar();
      renderA4();

      // Instant Same-User-ID Live Sync to PC!
      const syncOn = document.getElementById('aadhaarLiveSyncCheck')?.checked;
      if (syncOn && typeof window.syncAadhaarCardToMyPC === 'function' && state[target].warpedCanvas) {
        window.syncAadhaarCardToMyPC(activeSheetIdx, target, state[target].warpedCanvas);
      }

      const ms = Math.round(performance.now() - t0);
      if (det.source === 'docaligner') {
        showToast(`⚡ #${activeSheetIdx + 1} ${target.toUpperCase()} cropped (${ms}ms)${syncOn ? ' • Syncing PC!' : ''}`);
      } else if (det.errorMsg) {
        showToast(det.errorMsg);
      } else {
        showToast(`#${activeSheetIdx + 1} ${target.toUpperCase()} added`);
      }

      // Guided Phone Camera Step: Front -> Back -> Next Aadhaar!
      if (fromCamera || cameraFlowActive) {
        if (!state.back.cleanCanvas) {
          showCameraNextPrompt('back');
        } else {
          showCameraNextPrompt('next_sheet');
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

window.handleAadhaarFiles = (files) => enqueueAadhaarFiles(files, null, false);

// ---------------- LIVE RECEIVER FROM PHONE (SAME USER ID -> PC!) ----------------
window.receiveSyncedAadhaarCard = async function (sheetIdx, side, dataUrl) {
  const idx = Math.max(0, Math.min(MAX_AADHAAR_SHEETS - 1, Number(sheetIdx) || 0));
  while (aadhaarSheets.length <= idx) {
    aadhaarSheets.push(makeEmptySheet());
  }

  // Open Aadhaar tab if PC is currently on Homepage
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
