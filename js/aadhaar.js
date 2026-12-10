const CARD_WIDTH_MM = { small: 86, medium: 110, large: 135 };

const aadhaarZone = document.getElementById('aadhaarDropZone');
const aadhaarInput = document.getElementById('aadhaarFileInput');

// Clean single auto-ticked "✨ AI Auto-Crop" checkbox
(function setupAiAutoCropLabel() {
  const cb = document.getElementById('autoSetCheck');
  if (!cb) return;
  cb.checked = true;
  const lbl = cb.closest('label');
  if (lbl) {
    lbl.innerHTML = '';
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(' ✨ AI Auto-Crop'));
  }
})();

function isValidImageFile(f) {
  if (!f) return false;
  if (!f.type) return true;
  if (f.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
}

// Fast single-pass image loader (createImageBitmap + FileReader fallback for Android/WhatsApp)
async function readImageFileFast(file, maxDim = 1400) {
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
        img.src = c.toDataURL('image/jpeg', 0.93);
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
          out.src = c.toDataURL('image/jpeg', 0.93);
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
    side === 'front' ? 'Next Target: FRONT' : 'Next Target: BACK';
}

function pickSmartNextTarget() {
  if (!state.front.cleanCanvas) setNextTarget('front');
  else if (!state.back.cleanCanvas) setNextTarget('back');
  else setNextTarget(state.nextTarget === 'front' ? 'back' : 'front');
}

function showImmediateSlotPreview(side, img, statusText = 'AI Cropping...') {
  const box = document.getElementById(side + 'PreviewBox');
  const st = document.getElementById(side + 'Status');
  if (box && img?.src) box.innerHTML = `<img src="${img.src}" alt="${side}" />`;
  if (st) { st.innerText = statusText; st.style.color = '#38bdf8'; }
}

// Smart Sequential Queue: Handles rapid WhatsApp Ctrl+V pastes 1-by-1 with ZERO collision!
const _aadhaarQueue = [];
let _aadhaarBusy = false;

async function enqueueAadhaarFiles(files, inputEl = null) {
  const imgs = Array.from(files || []).filter(isValidImageFile).slice(0, 2);
  if (!imgs.length) {
    if (inputEl) inputEl.value = '';
    return;
  }

  try {
    // Decode immediately into RAM so inputEl can be cleared safely right away
    for (const file of imgs) {
      const img = await readImageFileFast(file, 1400);
      _aadhaarQueue.push(img);
    }
  } catch (err) {
    console.error('Read error:', err);
    showToast('Photo read error — try again');
  } finally {
    if (inputEl) inputEl.value = '';
  }

  if (_aadhaarBusy) {
    showToast('📥 2nd photo queued — processing next...');
    return;
  }
  drainAadhaarQueue();
}

async function applyDetectedCardToSlot(side, rawImg, cardObj) {
  let workImg = rawImg;
  let corners = cardObj.corners;

  // Auto-Rotate upright if Gemini detected 90° / 180° / 270° rotation!
  if (cardObj.rotation && typeof window.rotateImgAndCorners === 'function') {
    const rot = await window.rotateImgAndCorners(workImg, corners, cardObj.rotation);
    workImg = rot.img;
    corners = rot.corners;
  }

  state[side].rawImg = workImg;
  state[side].corners = corners;
  state[side].warpedCanvas = await warpPerspectiveAsync(workImg, corners);
  await processAadhaarSide(side);
}

async function drainAadhaarQueue() {
  if (_aadhaarBusy) return;
  _aadhaarBusy = true;

  try {
    while (_aadhaarQueue.length > 0) {
      const img = _aadhaarQueue.shift();
      const aiAutoCrop = document.getElementById('autoSetCheck')?.checked !== false;

      if (!aiAutoCrop) {
        const target = state.nextTarget || 'front';
        state[target].rawImg = img;
        showImmediateSlotPreview(target, img, 'Adjust Crop');
        setProgress(false);
        openCropModal({ mode: 'aadhaar', side: target }, img, false, getDefaultCorners(img, 0.01));
        setNextTarget(target === 'front' ? 'back' : 'front');
        continue;
      }

      // Show instant thumbnail on current target while AI analyzes
      const previewSlot = state.nextTarget || 'front';
      if (!state[previewSlot].cleanCanvas) {
        showImmediateSlotPreview(previewSlot, img, '✨ AI Analyzing...');
      }

      setProgress(true, '✨ Gemini AI detecting card, side & rotation...', 35);
      const res = typeof window.aiCropDetectMulti === 'function'
        ? await window.aiCropDetectMulti(img, 'card', true)
        : { cards: [{ corners: getDefaultCorners(img, 0.01), side: 'unknown', rotation: 0, source: 'full' }] };

      const cards = res.cards || [];

      // CASE A: 1 WhatsApp photo had BOTH Front & Back (2 columns / stacked) -> Auto-Split into BOTH slots!
      if (cards.length >= 2) {
        let frontCard = cards.find((c) => c.side === 'front');
        let backCard = cards.find((c) => c.side === 'back');
        if (!frontCard && !backCard) {
          frontCard = cards[0];
          backCard = cards[1];
        } else if (!frontCard) {
          frontCard = cards.find((c) => c !== backCard);
        } else if (!backCard) {
          backCard = cards.find((c) => c !== frontCard);
        }

        setProgress(true, '✨ Auto-splitting FRONT & BACK on A4...', 75);
        await applyDetectedCardToSlot('front', img, frontCard);
        await applyDetectedCardToSlot('back', img, backCard);
        renderA4();
        setNextTarget('front');
        showToast('✨ Both FRONT & BACK auto-split & set on A4!');
        continue;
      }

      // CASE B: Single card photo -> Smart Auto-Side (front/back) + Auto-Rotate!
      const card = cards[0];
      let target = state.nextTarget || 'front';
      if (card.side === 'front' || card.side === 'back') {
        target = card.side;
      }

      // Restore temporary preview if AI moved photo to the other slot
      if (target !== previewSlot && !state[previewSlot].cleanCanvas) {
        updateAadhaarSlotUI(previewSlot);
      }

      setProgress(true, `✨ Setting ${target.toUpperCase()} on A4...`, 80);
      await applyDetectedCardToSlot(target, img, card);
      renderA4();
      pickSmartNextTarget();

      if (card.source === 'gemini') {
        const rotTxt = card.rotation ? ` (↻${card.rotation}° fixed)` : '';
        showToast(`✨ ${target.toUpperCase()} AI cropped${rotTxt}!`);
      } else if (res.errorMsg) {
        showToast(res.errorMsg);
      } else {
        showToast(`${target.toUpperCase()} added to A4`);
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

function swapAadhaarSides() {
  [state.front, state.back] = [state.back, state.front];
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  renderA4();
}

function clearAadhaarSide(side) {
  state[side] = { rawImg: null, warpedCanvas: null, cleanCanvas: null, corners: null };
  updateAadhaarSlotUI(side);
  setNextTarget(side);
  renderA4();
}

function clearAllAadhaar() {
  state.front = { rawImg: null, warpedCanvas: null, cleanCanvas: null, corners: null };
  state.back = { rawImg: null, warpedCanvas: null, cleanCanvas: null, corners: null };
  updateAadhaarSlotUI('front');
  updateAadhaarSlotUI('back');
  setNextTarget('front');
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
    box.innerHTML = `<img src="${state[side].cleanCanvas.toDataURL('image/jpeg', 0.78)}" alt="${side}" />`;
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
  if (state.front.warpedCanvas) await processAadhaarSide('front');
  if (state.back.warpedCanvas) await processAadhaarSide('back');
  renderA4();
}

async function processAadhaarSide(side) {
  const warped = state[side].warpedCanvas;
  if (!warped) return;
  const contrast = Number(document.getElementById('contrastSlider').value) / 100;
  state[side].cleanCanvas = await applyScanFilterAsync(warped, state.filter, contrast);
  updateAadhaarSlotUI(side);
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

function drawAadhaarA4ToCanvas(canvas) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const pxPerMm = W / 210;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const targetW = CARD_WIDTH_MM[state.size];
  const fDims = getCardDimsMm(state.front.cleanCanvas, targetW);
  const bDims = getCardDimsMm(state.back.cleanCanvas, targetW);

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

  drawCard(state.front.cleanCanvas, fDims, frontY, 'FRONT');
  drawCard(state.back.cleanCanvas, bDims, backY, 'BACK');
}

function renderA4() {
  drawAadhaarA4ToCanvas(document.getElementById('a4PreviewCanvas'));
}
window.renderA4 = renderA4;

function createAadhaarPrintCanvas() {
  const hi = document.createElement('canvas');
  hi.width = 1654; hi.height = 2339;
  drawAadhaarA4ToCanvas(hi);
  return hi;
}

function checkAadhaarReady() {
  if (!state.front.cleanCanvas && !state.back.cleanCanvas) {
    alert('Please upload Front or Back image first.');
    return false;
  }
  return true;
}

function printAadhaar() {
  if (!checkAadhaarReady()) return;
  const c = createAadhaarPrintCanvas();
  const data = c.toDataURL('image/png');
  c.width = 0; c.height = 0;
  triggerPrint([data]);
}

function downloadAadhaarJPG() {
  if (!checkAadhaarReady()) return;
  const c = createAadhaarPrintCanvas();
  c.toBlob((blob) => {
    c.width = 0; c.height = 0;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = `Aadhaar-A4-${Date.now()}.jpg`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }, 'image/jpeg', 0.94);
}

async function downloadAadhaarPDF() {
  if (!checkAadhaarReady()) return;
  try {
    const jsPDF = await ensureJsPDF();
    setProgress(false);
    if (!jsPDF) { alert('PDF engine failed to load.'); return; }
    const c = createAadhaarPrintCanvas();
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.addImage(c.toDataURL('image/jpeg', 0.94), 'JPEG', 0, 0, 210, 297);
    c.width = 0; c.height = 0;
    doc.save(`Aadhaar-A4-${Date.now()}.pdf`);
  } catch {
    setProgress(false);
    alert('Could not load PDF engine. Use Print -> Save as PDF.');
  }
}

async function addAadhaarToMultiPage() {
  if (!checkAadhaarReady()) return;
  const c = createAadhaarPrintCanvas();
  await addSheetCanvasToMultiPage(c, 'Aadhaar');
  c.width = 0; c.height = 0;
}

renderA4();
