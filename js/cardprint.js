(function () {
  const CARD_W_JOINT_MM = 171.2;
  const CARD_W_SINGLE_MM = 85.6;
  const CARD_H_MM = 54.0;
  const A4_W_MM = 210;
  const A4_H_MM = 297;

  function createSlot(index) {
    return {
      _loadGen: 0,
      _hdPromise: null,
      docType: 'aadhaar',
      fileName: '',
      fileType: null,
      pdfDoc: null,
      pageNum: 1,
      numPages: 1,
      pageCanvas: null,
      rawCardCanvas: null, // Unsharpened full-res source (lets HD Sharp toggle cleanly!)
      cardCanvas: null,    // Final crisp display/export card
      thumbDataUrl: '',
      corners: null,
      xMm: 10,
      yMm: 14 + index * (CARD_H_MM + 10),
      wMm: CARD_W_JOINT_MM,
      hMm: CARD_H_MM,
      insideZoom: 1,
      insidePanX: 0,
      insidePanY: 0
    };
  }

  const cpState = {
    docType: 'aadhaar',
    cardCount: 1,
    activeSlot: 0,
    cardMode: 'joint',
    borderColor: '#000000',
    roundEnabled: true,
    roundRadiusMm: 2.0,
    hdSharpen: true,
    interactMode: 'box',
    slots: [createSlot(0), createSlot(1), createSlot(2)],
    pwdResolver: null,
    pwdRejecter: null,
    drag: null
  };

  function curSlot() {
    return cpState.slots[cpState.activeSlot];
  }

  const waitTick = () => new Promise((r) => setTimeout(r, 12));

  let _cpRaf = false;
  function scheduleCardPrintRender() {
    if (_cpRaf) return;
    _cpRaf = true;
    requestAnimationFrame(() => {
      _cpRaf = false;
      renderCardPrintA4();
    });
  }

  // ---------------- PRINT-CALIBRATED CRISP SHARPEN (RAZOR-SHARP TEXT & QR, CLEAN WHITE PAPER) ----------------
  function applyPrintSharpen(srcCanvas, amount = 0.58, threshold = 6) {
    if (!srcCanvas) return srcCanvas;
    const w = srcCanvas.width, h = srcCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);

    if (amount <= 0 || w < 40 || h < 40) return out;

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const s = new Uint8ClampedArray(d);
    const stride = w * 4;

    for (let y = 1; y < h - 1; y++) {
      let rowOff = y * stride;
      for (let x = 1; x < w - 1; x++) {
        const i = rowOff + x * 4;
        // Fast luminance check: skip flat pure white areas to keep paper spotless & boost speed
        const cL = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
        const bL = (
          (0.299 * s[i - 4] + 0.587 * s[i - 3] + 0.114 * s[i - 2]) +
          (0.299 * s[i + 4] + 0.587 * s[i + 5] + 0.114 * s[i + 6]) +
          (0.299 * s[i - stride] + 0.587 * s[i - stride + 1] + 0.114 * s[i - stride + 2]) +
          (0.299 * s[i + stride] + 0.587 * s[i + stride + 1] + 0.114 * s[i + stride + 2])
        ) * 0.25;

        const diffL = cL - bL;
        if (Math.abs(diffL) < threshold) continue;

        const boost = diffL * amount;
        let r = s[i] + boost;
        let g = s[i + 1] + boost;
        let b = s[i + 2] + boost;

        // Crisp slight snap on near-white paper edges
        if (cL > 236 && diffL > 0) { r += 4; g += 4; b += 4; }

        d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
        d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
        d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  function rebuildSlotFinalCard(slot) {
    if (!slot?.rawCardCanvas) return;
    slot.cardCanvas = cpState.hdSharpen
      ? applyPrintSharpen(slot.rawCardCanvas, 0.58, 6)
      : slot.rawCardCanvas;
    refreshSlotThumb(slot);
  }

  function silentPreloadPdfJs() {
    try {
      const pdfJsUrl = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      const workerUrl = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      if (window.pdfjsLib) {
        if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
        }
        return;
      }
      const loader = typeof window.loadScriptOnce === 'function'
        ? window.loadScriptOnce(pdfJsUrl, false)
        : new Promise((res, rej) => {
            const s = document.createElement('script');
            s.src = pdfJsUrl; s.async = true;
            s.onload = res; s.onerror = rej;
            document.head.appendChild(s);
          });
      loader.then(() => {
        if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;
        }
        fetch(workerUrl, { mode: 'cors' }).catch(() => {});
      }).catch(() => {});
    } catch {}
  }

  function refreshSlotThumb(slot) {
    if (!slot?.cardCanvas) {
      if (slot) slot.thumbDataUrl = '';
      return;
    }
    const maxW = 460;
    const sc = Math.min(1, maxW / slot.cardCanvas.width);
    const tc = document.createElement('canvas');
    tc.width = Math.max(40, Math.round(slot.cardCanvas.width * sc));
    tc.height = Math.max(20, Math.round(slot.cardCanvas.height * sc));
    tc.getContext('2d').drawImage(slot.cardCanvas, 0, 0, tc.width, tc.height);
    slot.thumbDataUrl = tc.toDataURL('image/jpeg', 0.88);
    tc.width = 0; tc.height = 0;
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (rad <= 0.1) {
      ctx.rect(x, y, w, h);
      return;
    }
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function injectCardPrintUpgrades() {
    const countGroup = document.getElementById('cpCountGroup');
    if (countGroup && !document.getElementById('cpDocTypeGroup')) {
      const countLabel = countGroup.previousElementSibling;
      const wrap = document.createElement('div');
      wrap.style.marginBottom = '12px';
      wrap.innerHTML = `
        <div class="control-label">Card Type (Auto-Detects from PDF)</div>
        <div class="pill-group" id="cpDocTypeGroup">
          <button type="button" class="pill-btn active" data-cpdoctype="aadhaar" onclick="setCpDocType('aadhaar', this)">🪪 e-Aadhaar</button>
          <button type="button" class="pill-btn" data-cpdoctype="voter" onclick="setCpDocType('voter', this)">🗳️ Voter ID (e-EPIC)</button>
        </div>
      `;
      if (countLabel && countLabel.classList.contains('control-label')) {
        countLabel.textContent = 'How many Cards on A4?';
        countLabel.parentNode.insertBefore(wrap, countLabel);
      } else {
        countGroup.parentNode.insertBefore(wrap, countGroup);
      }
    }

    const borderSliderRow = document.getElementById('cpBorderWidthSlider')?.closest('.slider-row');
    if (borderSliderRow && !document.getElementById('cpRoundCheck')) {
      const roundWrap = document.createElement('div');
      roundWrap.innerHTML = `
        <label class="checkbox-row" style="margin-top:10px;">
          <input type="checkbox" id="cpRoundCheck" checked onchange="toggleCpRound(this.checked)" />
          🔘 Slight Rounded Corners (PVC Look)
        </label>
        <div class="slider-row" id="cpRoundSliderRow">
          <span>Corner Radius</span>
          <input type="range" id="cpRoundSlider" min="0" max="4" step="0.2" value="2.0" oninput="onCpRoundSlide()" />
          <span id="cpRoundVal" class="val-tag">2.0mm</span>
        </div>
        <label class="checkbox-row" style="margin-top:8px;">
          <input type="checkbox" id="cpHdSharpCheck" checked onchange="toggleCpHdSharp(this.checked)" />
          ✨ HD Crisp Text &amp; QR Sharpen (Print Ready)
        </label>
      `;
      borderSliderRow.insertAdjacentElement('afterend', roundWrap);
    }

    // Upgrade live preview backing canvas resolution for razor-sharp mobile/PC viewing
    const prevCanvas = document.getElementById('cpA4PreviewCanvas');
    if (prevCanvas && prevCanvas.width < 1260) {
      prevCanvas.width = 1260;
      prevCanvas.height = 1782;
    }
  }

  function setCpDocType(type) {
    cpState.docType = type === 'voter' ? 'voter' : 'aadhaar';
    document.querySelectorAll('#cpDocTypeGroup .pill-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cpdoctype === cpState.docType);
    });
    const dropTitle = document.getElementById('cpDropTitle');
    if (dropTitle) {
      dropTitle.textContent = cpState.docType === 'voter'
        ? 'Upload e-EPIC Voter PDF (or Image)'
        : 'Upload e-Aadhaar PDF (or Image)';
    }
    const dropSub = document.querySelector('#cpDropZone .drop-sub');
    if (dropSub) {
      dropSub.textContent = cpState.docType === 'voter'
        ? 'Fold-ready Front+Back stitch • 300 DPI PVC size'
        : 'Password PDF supported • Auto-crops bottom scissor card';
    }
  }

  function toggleCpRound(checked) {
    cpState.roundEnabled = Boolean(checked);
    const row = document.getElementById('cpRoundSliderRow');
    if (row) row.style.opacity = cpState.roundEnabled ? '1' : '0.45';
    scheduleCardPrintRender();
  }

  function onCpRoundSlide() {
    const sl = document.getElementById('cpRoundSlider');
    const valEl = document.getElementById('cpRoundVal');
    cpState.roundRadiusMm = parseFloat(sl?.value || '2') || 0;
    if (valEl) valEl.textContent = cpState.roundRadiusMm.toFixed(1) + 'mm';
    scheduleCardPrintRender();
  }

  function toggleCpHdSharp(checked) {
    cpState.hdSharpen = Boolean(checked);
    for (let i = 0; i < 3; i++) {
      if (cpState.slots[i].rawCardCanvas) rebuildSlotFinalCard(cpState.slots[i]);
    }
    syncCardPrintSlotUI();
    scheduleCardPrintRender();
  }

  // ---------------- PASSWORD MODAL ----------------
  function askPdfPassword(errMsg = '') {
    return new Promise((resolve, reject) => {
      cpState.pwdResolver = resolve;
      cpState.pwdRejecter = reject;
      const modal = document.getElementById('cpPwdModal');
      const input = document.getElementById('cpPwdInput');
      const errEl = document.getElementById('cpPwdError');
      if (input) { input.value = ''; input.type = 'password'; }
      if (errEl) errEl.textContent = errMsg;
      if (modal) modal.classList.add('open');
      setTimeout(() => input?.focus(), 60);
    });
  }

  function submitPdfPassword() {
    const input = document.getElementById('cpPwdInput');
    const modal = document.getElementById('cpPwdModal');
    const pwd = (input?.value || '').trim();
    if (!pwd) {
      const errEl = document.getElementById('cpPwdError');
      if (errEl) errEl.textContent = 'Please enter password.';
      return;
    }
    if (modal) modal.classList.remove('open');
    if (cpState.pwdResolver) {
      const fn = cpState.pwdResolver;
      cpState.pwdResolver = null;
      cpState.pwdRejecter = null;
      fn(pwd);
    }
  }

  function cancelPdfPassword() {
    const modal = document.getElementById('cpPwdModal');
    if (modal) modal.classList.remove('open');
    if (cpState.pwdRejecter) {
      const fn = cpState.pwdRejecter;
      cpState.pwdResolver = null;
      cpState.pwdRejecter = null;
      fn(new Error('CANCELLED'));
    }
  }

  function togglePdfPwdVisibility() {
    const input = document.getElementById('cpPwdInput');
    if (input) input.type = input.type === 'password' ? 'text' : 'password';
  }

  // ---------------- DETECTOR 1: e-AADHAAR ----------------
  function detectHorizontalDottedCutLine(pageCanvas) {
    const W = pageCanvas.width, H = pageCanvas.height;
    if (!W || !H) return null;

    const scale = Math.min(1, 440 / W);
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, aw, ah);
    octx.drawImage(pageCanvas, 0, 0, aw, ah);
    const data = octx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    const isDark = (x, y) => {
      const i = (y * aw + x) * 4;
      return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) < 218;
    };

    const isPortraitPage = H / W > 1.15;
    let cutY = 0;

    if (isPortraitPage) {
      const yMin = Math.floor(ah * 0.54);
      const yMax = Math.floor(ah * 0.80);
      const xStart = Math.floor(aw * 0.08);
      const xEnd = Math.floor(aw * 0.92);
      const span = Math.max(1, xEnd - xStart);

      let bestScore = -1, bestY = -1;
      for (let y = yMin; y <= yMax; y++) {
        let darkCount = 0, transitions = 0, prev = false, leftHits = 0, rightHits = 0;
        const midX = (xStart + xEnd) >> 1;
        for (let x = xStart; x < xEnd; x++) {
          const d = isDark(x, y);
          if (d) { darkCount++; if (x < midX) leftHits++; else rightHits++; }
          if (d !== prev) { transitions++; prev = d; }
        }
        const darkRatio = darkCount / span;
        if (transitions >= 18 && darkRatio >= 0.06 && darkRatio <= 0.72 && leftHits > 5 && rightHits > 5) {
          let aboveDark = 0, belowDark = 0;
          const yUp = Math.max(0, y - 4), yDn = Math.min(ah - 1, y + 4);
          for (let x = xStart; x < xEnd; x += 2) {
            if (isDark(x, yUp)) aboveDark++;
            if (isDark(x, yDn)) belowDark++;
          }
          const samples = Math.max(1, Math.floor(span / 2));
          const cleanSurround = 1 - Math.min(1, (aboveDark + belowDark) / (samples * 1.2));
          const score = transitions * (0.4 + cleanSurround * 1.4);
          if (score > bestScore) { bestScore = score; bestY = y; }
        }
      }
      cutY = bestY !== -1 && bestScore > 20 ? bestY : Math.floor(ah * 0.675);
    }

    const searchTop = isPortraitPage ? Math.min(ah - 16, cutY + Math.max(2, Math.round(ah * 0.005))) : 2;
    const searchBottom = ah - 2;
    const rowDark = new Int32Array(ah);
    const colDark = new Int32Array(aw);

    for (let y = searchTop; y < searchBottom; y++) {
      let rCnt = 0;
      for (let x = 2; x < aw - 2; x++) {
        if (isDark(x, y)) { rCnt++; colDark[x]++; }
      }
      rowDark[y] = rCnt;
    }

    const rowThresh = Math.max(4, Math.floor(aw * 0.02));
    const colThresh = Math.max(3, Math.floor((searchBottom - searchTop) * 0.03));

    let yTop = searchTop;
    while (yTop < searchBottom - 10 && rowDark[yTop] < rowThresh) yTop++;
    let yBot = searchBottom - 1;
    while (yBot > yTop + 10 && rowDark[yBot] < rowThresh) yBot--;
    let xLeft = 2;
    while (xLeft < aw - 10 && colDark[xLeft] < colThresh) xLeft++;
    let xRight = aw - 3;
    while (xRight > xLeft + 10 && colDark[xRight] < colThresh) xRight--;

    if ((xRight - xLeft) < aw * 0.35 || (yBot - yTop) < ah * 0.12) {
      xLeft = Math.floor(aw * 0.04);
      xRight = Math.floor(aw * 0.96);
      yTop = isPortraitPage ? Math.floor(ah * 0.68) : Math.floor(ah * 0.02);
      yBot = Math.floor(ah * 0.96);
    }

    const sx = Math.max(0, Math.round(xLeft / scale));
    const sy = Math.max(0, Math.round(yTop / scale));
    const ex = Math.min(W, Math.round(xRight / scale));
    const ey = Math.min(H, Math.round(yBot / scale));
    const sw = Math.min(Math.max(40, ex - sx), W - sx);
    const sh = Math.min(Math.max(30, ey - sy), H - sy);

    return {
      sx, sy, sw, sh,
      corners: [
        { x: sx, y: sy },
        { x: sx + sw, y: sy },
        { x: sx + sw, y: sy + sh },
        { x: sx, y: sy + sh }
      ]
    };
  }

  function extractCropRect(pageCanvas, rect) {
    const sx = Math.max(0, Math.min(pageCanvas.width - 1, Math.round(rect.sx)));
    const sy = Math.max(0, Math.min(pageCanvas.height - 1, Math.round(rect.sy)));
    const sw = Math.max(10, Math.min(pageCanvas.width - sx, Math.round(rect.sw)));
    const sh = Math.max(10, Math.min(pageCanvas.height - sy, Math.round(rect.sh)));

    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pageCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return out;
  }

  // ---------------- FULL-RES 1:1 BORDER SNIPER FOR VOTER ID ----------------
  function refineVoterEdge1D(pctx, W, H, approxBox) {
    const pad = Math.max(12, Math.round(W * 0.015));
    const rx = Math.max(0, approxBox.x1 - pad);
    const ry = Math.max(0, approxBox.y1 - pad);
    const rw = Math.min(W - rx, (approxBox.x2 - approxBox.x1) + pad * 2);
    const rh = Math.min(H - ry, (approxBox.y2 - approxBox.y1) + pad * 2);
    if (rw < 40 || rh < 40) return approxBox;

    const img = pctx.getImageData(rx, ry, rw, rh).data;
    const isCardPx = (lx, ly) => {
      const i = (ly * rw + lx) * 4;
      return img[i] < 241 || img[i + 1] < 241 || img[i + 2] < 241;
    };

    const hx1 = Math.floor(rw * 0.20), hx2 = Math.floor(rw * 0.80);
    const hSpan = Math.max(1, Math.floor((hx2 - hx1) / 3));
    let topY = 0;
    for (let ly = 0; ly < Math.floor(rh * 0.45); ly++) {
      let cnt = 0;
      for (let lx = hx1; lx < hx2; lx += 3) if (isCardPx(lx, ly)) cnt++;
      if (cnt / hSpan >= 0.45) { topY = ly; break; }
    }

    let botY = rh - 1;
    for (let ly = rh - 1; ly > Math.floor(rh * 0.55); ly--) {
      let cnt = 0;
      for (let lx = hx1; lx < hx2; lx += 3) if (isCardPx(lx, ly)) cnt++;
      if (cnt / hSpan >= 0.45) { botY = ly; break; }
    }

    const vy1 = Math.min(botY - 10, topY + Math.floor((botY - topY) * 0.20));
    const vy2 = Math.max(vy1 + 10, botY - Math.floor((botY - topY) * 0.20));
    const vSpan = Math.max(1, Math.floor((vy2 - vy1) / 2));

    let leftX = 0;
    for (let lx = 0; lx < Math.floor(rw * 0.45); lx++) {
      let cnt = 0;
      for (let ly = vy1; ly < vy2; ly += 2) if (isCardPx(lx, ly)) cnt++;
      if (cnt / vSpan >= 0.40) { leftX = lx; break; }
    }

    let rightX = rw - 1;
    for (let lx = rw - 1; lx > Math.floor(rw * 0.55); lx--) {
      let cnt = 0;
      for (let ly = vy1; ly < vy2; ly += 2) if (isCardPx(lx, ly)) cnt++;
      if (cnt / vSpan >= 0.40) { rightX = lx; break; }
    }

    return {
      x1: rx + leftX,
      y1: ry + topY,
      x2: rx + rightX,
      y2: Math.min(H - 1, ry + botY + 1)
    };
  }

  function stitchVoterJoint300Dpi(frontCanvas, backCanvas) {
    // Oversampled crisp 315 DPI for 17.12 x 5.40 cm (2120 x 668 px)
    const outW = 2120;
    const outH = 668;
    const foldGapPx = 30; // 2.4mm white center fold strip
    const cardW = (outW - foldGapPx) / 2;
    const rightStart = cardW + foldGapPx;

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(frontCanvas, 0, 0, cardW, outH);
    ctx.drawImage(backCanvas, rightStart, 0, cardW, outH);

    ctx.fillStyle = 'rgba(148,163,184,0.42)';
    ctx.fillRect(Math.floor(outW / 2), 0, 1, outH);
    return out;
  }

  // ---------------- DETECTOR 2: VOTER ID (e-EPIC) ----------------
  function detectVoterEpicRects(pageCanvas) {
    const W = pageCanvas.width, H = pageCanvas.height;
    const isPortraitPage = H / W > 1.15;

    if (!isPortraitPage) {
      const rect = detectHorizontalDottedCutLine(pageCanvas);
      return { isSingleLandscape: true, singleRect: rect };
    }

    const scale = Math.min(1, 440 / W);
    const aw = Math.max(100, Math.round(W * scale));
    const ah = Math.max(140, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, aw, ah);
    octx.drawImage(pageCanvas, 0, 0, aw, ah);
    const data = octx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    const isCardPx = (x, y) => {
      const i = (y * aw + x) * 4;
      return data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245;
    };

    const yScanStart = Math.floor(ah * 0.072);
    const yScanEnd = Math.floor(ah * 0.355);
    const rowHits = new Uint8Array(ah);

    for (let y = yScanStart; y < yScanEnd; y++) {
      let lHits = 0, rHits = 0;
      const x1L = Math.floor(aw * 0.09), x2L = Math.floor(aw * 0.43);
      const x1R = Math.floor(aw * 0.58), x2R = Math.floor(aw * 0.92);
      for (let x = x1L; x < x2L; x += 2) if (isCardPx(x, y)) lHits++;
      for (let x = x1R; x < x2R; x += 2) if (isCardPx(x, y)) rHits++;
      const span = Math.max(1, (x2L - x1L) / 2);
      if (lHits / span > 0.22 || rHits / span > 0.22) rowHits[y] = 1;
    }

    let bestLen = 0, bestY0 = -1, bestY1 = -1, curStart = -1;
    for (let y = yScanStart; y < yScanEnd; y++) {
      if (rowHits[y]) {
        if (curStart === -1) curStart = y;
        if (y - curStart + 1 > bestLen) { bestLen = y - curStart + 1; bestY0 = curStart; bestY1 = y; }
      } else {
        curStart = -1;
      }
    }

    let ayTop = bestY0, ayBot = bestY1;
    if (bestLen < ah * 0.10 || bestLen > ah * 0.26) {
      ayTop = Math.floor(ah * 0.111);
      ayBot = Math.floor(ah * 0.294);
    }

    const bandH = Math.max(10, ayBot - ayTop);
    const colActive = new Uint8Array(aw);
    for (let x = 2; x < aw - 2; x++) {
      let hits = 0;
      for (let y = ayTop + 2; y <= ayBot - 2; y++) {
        if (isCardPx(x, y)) hits++;
      }
      if (hits / bandH >= 0.24) colActive[x] = 1;
    }

    const bridged = new Uint8Array(colActive);
    for (let x = 2; x < aw - 2; x++) {
      if (!bridged[x] && bridged[x - 1] && bridged[x + 1]) bridged[x] = 1;
      if (!bridged[x] && x + 2 < aw && bridged[x - 1] && bridged[x + 2]) bridged[x] = 1;
    }

    const spans = [];
    let sStart = -1;
    for (let x = 0; x < aw; x++) {
      if (bridged[x]) {
        if (sStart === -1) sStart = x;
      } else if (sStart !== -1) {
        if (x - sStart >= aw * 0.20) spans.push({ x1: sStart, x2: x - 1 });
        sStart = -1;
      }
    }
    if (sStart !== -1 && aw - sStart >= aw * 0.20) {
      spans.push({ x1: sStart, x2: aw - 1 });
    }

    let fx1, fx2, bx1, bx2;
    if (spans.length >= 2) {
      fx1 = spans[0].x1;
      fx2 = spans[0].x2;
      bx1 = spans[spans.length - 1].x1;
      bx2 = spans[spans.length - 1].x2;
    } else {
      fx1 = Math.floor(aw * 0.053);
      fx2 = Math.floor(aw * 0.472);
      bx1 = Math.floor(aw * 0.544);
      bx2 = Math.floor(aw * 0.963);
    }

    const pctx = pageCanvas.getContext('2d', { willReadFrequently: true });
    const fRefined = refineVoterEdge1D(pctx, W, H, {
      x1: Math.round(fx1 / scale), y1: Math.round(ayTop / scale),
      x2: Math.round(fx2 / scale), y2: Math.round(ayBot / scale)
    });
    const bRefined = refineVoterEdge1D(pctx, W, H, {
      x1: Math.round(bx1 / scale), y1: Math.round(ayTop / scale),
      x2: Math.round(bx2 / scale), y2: Math.round(ayBot / scale)
    });

    const fullY1 = Math.min(fRefined.y1, bRefined.y1);
    const fullY2 = Math.max(fRefined.y2, bRefined.y2);

    const fRect = {
      sx: fRefined.x1, sy: fullY1,
      sw: Math.max(40, fRefined.x2 - fRefined.x1 + 1),
      sh: Math.max(30, fullY2 - fullY1 + 1)
    };
    const bRect = {
      sx: bRefined.x1, sy: fullY1,
      sw: Math.max(40, bRefined.x2 - bRefined.x1 + 1),
      sh: Math.max(30, fullY2 - fullY1 + 1)
    };

    return {
      isSingleLandscape: false,
      fRect,
      bRect,
      corners: [
        { x: fRect.sx, y: fRect.sy },
        { x: bRect.sx + bRect.sw, y: fRect.sy },
        { x: bRect.sx + bRect.sw, y: fRect.sy + fRect.sh },
        { x: fRect.sx, y: fRect.sy + fRect.sh }
      ]
    };
  }

  function extractCardForSlot(pageCanvas, docType) {
    if (docType === 'voter') {
      const info = detectVoterEpicRects(pageCanvas);
      if (info.isSingleLandscape) {
        return {
          cardCanvas: extractCropRect(pageCanvas, info.singleRect),
          corners: info.singleRect.corners,
          info
        };
      }
      const fc = extractCropRect(pageCanvas, info.fRect);
      const bc = extractCropRect(pageCanvas, info.bRect);
      const stitched = stitchVoterJoint300Dpi(fc, bc);
      fc.width = 0; fc.height = 0;
      bc.width = 0; bc.height = 0;
      return { cardCanvas: stitched, corners: info.corners, info };
    }

    const rect = detectHorizontalDottedCutLine(pageCanvas);
    return {
      cardCanvas: extractCropRect(pageCanvas, rect),
      corners: rect.corners,
      info: { isSingleLandscape: true, singleRect: rect }
    };
  }

  async function detectPdfDocType(page) {
    try {
      const tc = await page.getTextContent();
      const txt = (tc.items || []).map((it) => it.str || '').join(' ').toLowerCase();
      if (/election commission|electors photo identity|epic|ecinet|निर्वाचन आयोग|ई-निर्वाचक/.test(txt)) {
        return 'voter';
      }
      if (/unique identification|uidai|aadhaar|मेरा आधार|पहचान/.test(txt)) {
        return 'aadhaar';
      }
    } catch {}
    return null;
  }

  // ---------------- BULLETPROOF 2-STAGE: INSTANT PREVIEW + TRUE 300 DPI PRINT RENDER + SHARPEN ----------------
  async function renderPdfPageFastThenHd(slot, pageNum, checkDocType = false) {
    const gen = ++slot._loadGen;
    slot._hdPromise = null;

    const page = await slot.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });

    if (checkDocType) {
      const detectedType = await detectPdfDocType(page);
      if (slot._loadGen !== gen) return;
      if (detectedType) setCpDocType(detectedType);
    }
    slot.docType = cpState.docType;

    // Stage 1: Instant preview (~1150px)
    const fastScale = Math.min(1.6, 1150 / Math.max(vp1.width, vp1.height));
    const vpFast = page.getViewport({ scale: Math.max(1.1, fastScale) });
    const pcFast = document.createElement('canvas');
    pcFast.width = Math.max(1, Math.round(vpFast.width));
    pcFast.height = Math.max(1, Math.round(vpFast.height));
    const fctx = pcFast.getContext('2d');
    fctx.fillStyle = '#ffffff';
    fctx.fillRect(0, 0, pcFast.width, pcFast.height);

    await page.render({ canvasContext: fctx, viewport: vpFast, intent: 'print' }).promise;
    if (slot._loadGen !== gen) return;

    slot.pageCanvas = pcFast;
    slot.pageNum = pageNum;
    const fastRes = extractCardForSlot(pcFast, slot.docType);
    slot.corners = fastRes.corners;
    slot.rawCardCanvas = fastRes.cardCanvas;
    rebuildSlotFinalCard(slot);

    syncCardPrintSlotUI();
    renderCardPrintA4();
    setProgress(false);

    // Stage 2: Plain full-page TRUE 300 DPI render (3508px tall, exact proportional crop, ZERO shift!)
    const hdScale = Math.min(4.2, 3508 / Math.max(vp1.width, vp1.height));
    if (hdScale <= fastScale * 1.15) return;

    slot._hdPromise = (async () => {
      await waitTick();
      if (slot._loadGen !== gen) return;

      const pcHd = document.createElement('canvas');
      try {
        const vpHd = page.getViewport({ scale: hdScale });
        pcHd.width = Math.max(1, Math.round(vpHd.width));
        pcHd.height = Math.max(1, Math.round(vpHd.height));
        const hctx = pcHd.getContext('2d');
        hctx.fillStyle = '#ffffff';
        hctx.fillRect(0, 0, pcHd.width, pcHd.height);

        await page.render({ canvasContext: hctx, viewport: vpHd, intent: 'print' }).promise;
        if (slot._loadGen !== gen) return;

        const rx = pcHd.width / pcFast.width;
        const ry = pcHd.height / pcFast.height;
        const scaleRect = (r) => ({
          sx: r.sx * rx,
          sy: r.sy * ry,
          sw: r.sw * rx,
          sh: r.sh * ry
        });

        let hdCard = null;
        if (slot.docType === 'voter' && !fastRes.info.isSingleLandscape) {
          const fHd = extractCropRect(pcHd, scaleRect(fastRes.info.fRect));
          const bHd = extractCropRect(pcHd, scaleRect(fastRes.info.bRect));
          hdCard = stitchVoterJoint300Dpi(fHd, bHd);
          fHd.width = 0; fHd.height = 0;
          bHd.width = 0; bHd.height = 0;
        } else {
          hdCard = extractCropRect(pcHd, scaleRect(fastRes.info.singleRect));
        }

        if (slot._loadGen !== gen) {
          hdCard.width = 0; hdCard.height = 0;
          return;
        }

        slot.rawCardCanvas = hdCard;
        rebuildSlotFinalCard(slot);
        syncCardPrintSlotUI();
        scheduleCardPrintRender();
      } catch (e) {
        console.warn('300 DPI upgrade skipped:', e);
      } finally {
        pcHd.width = 0; pcHd.height = 0;
      }
    })();
  }

  async function ensureAllSlotsHdReady() {
    const tasks = [];
    for (let i = 0; i < cpState.cardCount; i++) {
      if (cpState.slots[i]._hdPromise) tasks.push(cpState.slots[i]._hdPromise);
    }
    if (tasks.length) await Promise.all(tasks);
  }

  async function handleCardPrintFile(file, inputEl = null) {
    if (!file) { if (inputEl) inputEl.value = ''; return; }
    const slot = curSlot();
    const isPdf = file.type === 'application/pdf' || (file.name || '').toLowerCase().endsWith('.pdf');
    const isImg = !isPdf && (!file.type || file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp)$/i.test(file.name || ''));
    if (!isPdf && !isImg) {
      if (inputEl) inputEl.value = '';
      showToast('Please upload a PDF or Image file');
      return;
    }

    try {
      slot.fileName = file.name || 'document';
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;

      if (isPdf) {
        setProgress(true, 'Opening PDF...', 25);
        const rawBuf = await file.arrayBuffer();
        await ensurePdfJs();

        let pdfDoc = null, password = '';
        while (!pdfDoc) {
          try {
            const params = { data: rawBuf.slice(0) };
            if (password) params.password = password;
            pdfDoc = await window.pdfjsLib.getDocument(params).promise;
          } catch (err) {
            if (err && err.name === 'PasswordException') {
              setProgress(false);
              const errMsg = err.code === 2 ? 'Wrong password! Please try again.' : '';
              try { password = await askPdfPassword(errMsg); }
              catch { return; }
              setProgress(true, 'Unlocking PDF...', 45);
            } else {
              throw err;
            }
          }
        }

        if (inputEl) inputEl.value = '';
        slot.fileType = 'pdf';
        slot.pdfDoc = pdfDoc;
        slot.numPages = pdfDoc.numPages;
        slot.pageNum = 1;

        setProgress(true, 'Generating 300 DPI preview...', 70);
        await renderPdfPageFastThenHd(slot, 1, true);
        showToast(slot.docType === 'voter' ? '🗳️ Voter ID (300 DPI Crisp) ready!' : '🪪 Aadhaar Card (300 DPI Crisp) ready!');
      } else {
        setProgress(true, 'Loading image...', 40);
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = (ev) => resolve(ev.target.result);
          r.onerror = () => reject(new Error('File read failed'));
          r.readAsDataURL(file);
        });
        if (inputEl) inputEl.value = '';

        const img = await loadImageFromSrc(dataUrl);
        const maxSide = 2800;
        const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
        const pc = document.createElement('canvas');
        pc.width = Math.max(1, Math.round(img.width * sc));
        pc.height = Math.max(1, Math.round(img.height * sc));
        const pctx = pc.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, pc.width, pc.height);
        pctx.drawImage(img, 0, 0, pc.width, pc.height);

        slot._loadGen++;
        slot._hdPromise = null;
        slot.docType = cpState.docType;
        slot.fileType = 'image';
        slot.pdfDoc = null;
        slot.numPages = 1;
        slot.pageNum = 1;
        slot.pageCanvas = pc;

        await waitTick();
        const res = extractCardForSlot(pc, slot.docType);
        slot.corners = res.corners;
        slot.rawCardCanvas = res.cardCanvas;
        rebuildSlotFinalCard(slot);

        syncCardPrintSlotUI();
        renderCardPrintA4();
        showToast(slot.docType === 'voter' ? '🗳️ Voter ID Crisp ready!' : '🪪 Aadhaar Card Crisp ready!');
      }
    } catch (err) {
      console.error('CardPrint error:', err);
      showToast('Error reading file: ' + (err.message || 'Try another PDF/Image'));
    } finally {
      if (inputEl) inputEl.value = '';
      setProgress(false);
    }
  }

  async function onCardPrintPageChange() {
    const slot = curSlot();
    const sel = document.getElementById('cpPageSelect');
    if (!slot.pdfDoc || !sel) return;
    const p = Math.max(1, Math.min(slot.numPages, parseInt(sel.value, 10) || 1));
    try {
      setProgress(true, `Loading Page ${p}...`, 50);
      await renderPdfPageFastThenHd(slot, p, false);
    } catch (err) {
      console.error(err);
      showToast('Failed to switch PDF page');
    } finally {
      setProgress(false);
    }
  }

  async function reAutoDetectBottomCard() {
    const slot = curSlot();
    if (!slot.pageCanvas) return showToast('Upload a PDF or Image first');
    try {
      slot.docType = cpState.docType;
      if (slot.fileType === 'pdf' && slot.pdfDoc) {
        setProgress(true, 'Re-extracting at 300 DPI...', 60);
        await renderPdfPageFastThenHd(slot, slot.pageNum, false);
        showToast(slot.docType === 'voter' ? '🗳️ Voter ID (300 DPI) stitched!' : '🎯 Aadhaar 300 DPI applied!');
        return;
      }

      setProgress(true, slot.docType === 'voter' ? 'Re-extracting Voter ID...' : 'Auto cropping...', 65);
      await waitTick();
      const res = extractCardForSlot(slot.pageCanvas, slot.docType);
      slot.corners = res.corners;
      slot.rawCardCanvas = res.cardCanvas;
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;
      rebuildSlotFinalCard(slot);
      syncCardPrintSlotUI();
      renderCardPrintA4();
      showToast(slot.docType === 'voter' ? '🗳️ Voter ID stitched!' : '🎯 Auto Scissor crop applied!');
    } finally {
      setProgress(false);
    }
  }

  function rotateCardPrint() {
    const slot = curSlot();
    if (!slot.rawCardCanvas) return;
    slot._loadGen++;
    slot._hdPromise = null;
    const src = slot.rawCardCanvas;
    const out = document.createElement('canvas');
    out.width = src.height;
    out.height = src.width;
    const ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    slot.rawCardCanvas = out;
    rebuildSlotFinalCard(slot);
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  window.onCardPrintCropDone = async function (warpedCanvas, savedCorners) {
    const slot = curSlot();
    slot._loadGen++;
    slot._hdPromise = null;
    slot.rawCardCanvas = warpedCanvas;
    slot.corners = savedCorners;
    slot.insideZoom = 1;
    slot.insidePanX = 0;
    slot.insidePanY = 0;
    rebuildSlotFinalCard(slot);
    syncCardPrintSlotUI();
    renderCardPrintA4();
    showToast('Crop updated!');
  };

  function openCardPrintCrop() {
    const slot = curSlot();
    if (!slot.pageCanvas) {
      document.getElementById('cpFileInput')?.click();
      return;
    }
    const img = new Image();
    img.onload = () => {
      openCropModal(
        { mode: 'cardprint', slot: cpState.activeSlot, cardMode: cpState.cardMode },
        img,
        false,
        slot.corners
      );
    };
    img.src = slot.pageCanvas.toDataURL('image/jpeg', 0.92);
  }

  function setCpCardCount(count, btn) {
    cpState.cardCount = Math.max(1, Math.min(3, Number(count) || 1));
    document.querySelectorAll('#cpCountGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');

    const tabsWrap = document.getElementById('cpSlotTabsWrap');
    const tab2 = document.getElementById('cpSlotTab2');
    const gapRow = document.getElementById('cpGapRow');
    if (tabsWrap) tabsWrap.style.display = cpState.cardCount > 1 ? 'block' : 'none';
    if (tab2) tab2.style.display = cpState.cardCount === 3 ? '' : 'none';
    if (gapRow) gapRow.style.display = cpState.cardCount > 1 ? 'flex' : 'none';

    if (cpState.activeSlot >= cpState.cardCount) cpState.activeSlot = 0;
    autoArrangeCpCards();
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  function selectCpSlot(idx) {
    cpState.activeSlot = Math.max(0, Math.min(cpState.cardCount - 1, idx));
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  async function copyCpCard1ToAll() {
    const src = cpState.slots[0];
    if (!src.cardCanvas) return showToast('Upload Card 1 first');
    await ensureAllSlotsHdReady();
    for (let i = 1; i < cpState.cardCount; i++) {
      const dst = cpState.slots[i];
      Object.assign(dst, {
        _hdPromise: null,
        docType: src.docType,
        fileName: src.fileName, fileType: src.fileType, pdfDoc: src.pdfDoc,
        pageNum: src.pageNum, numPages: src.numPages, pageCanvas: src.pageCanvas,
        rawCardCanvas: src.rawCardCanvas,
        cardCanvas: src.cardCanvas, thumbDataUrl: src.thumbDataUrl,
        corners: src.corners ? src.corners.map((p) => ({ ...p })) : null,
        wMm: src.wMm, hMm: src.hMm, insideZoom: src.insideZoom,
        insidePanX: src.insidePanX, insidePanY: src.insidePanY
      });
    }
    autoArrangeCpCards();
    syncCardPrintSlotUI();
    renderCardPrintA4();
    showToast('Card 1 copied to all slots!');
  }

  function autoArrangeCpCards() {
    const leftMm = Number(document.getElementById('cpLeftMarginSlider')?.value) || 10;
    const topMm = Number(document.getElementById('cpTopMarginSlider')?.value) || 14;
    const gapMm = Number(document.getElementById('cpGapSlider')?.value) || 10;
    let y = topMm;
    for (let i = 0; i < cpState.cardCount; i++) {
      const s = cpState.slots[i];
      s.xMm = leftMm; s.yMm = y;
      y += s.hMm + gapMm;
    }
    syncSlidersToActiveSlot();
    renderCardPrintA4();
  }

  function clearCardPrintSlot() {
    const idx = cpState.activeSlot;
    const oldW = cpState.cardMode === 'single' ? CARD_W_SINGLE_MM : CARD_W_JOINT_MM;
    cpState.slots[idx] = createSlot(idx);
    cpState.slots[idx].wMm = oldW;
    cpState.slots[idx].docType = cpState.docType;
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  function setCpCardMode(mode, btn) {
    cpState.cardMode = mode === 'single' ? 'single' : 'joint';
    document.querySelectorAll('#cpModeGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const wMm = cpState.cardMode === 'single' ? CARD_W_SINGLE_MM : CARD_W_JOINT_MM;
    cpState.slots.forEach((s) => { s.wMm = wMm; s.hMm = CARD_H_MM; });
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  function resetCpCardSize() {
    const s = curSlot();
    s.wMm = cpState.cardMode === 'single' ? CARD_W_SINGLE_MM : CARD_W_JOINT_MM;
    s.hMm = CARD_H_MM; s.xMm = 10;
    if (cpState.activeSlot === 0) s.yMm = 14;
    syncSlidersToActiveSlot();
    renderCardPrintA4();
  }

  function onCpBorderSlide() {
    const val = document.getElementById('cpBorderWidthSlider')?.value || 3;
    const el = document.getElementById('cpBorderWidthVal');
    if (el) el.innerText = val + ' px';
    scheduleCardPrintRender();
  }

  function setCpBorderColor(hex, btn) {
    cpState.borderColor = hex;
    document.querySelectorAll('.color-dot').forEach((d) => d.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const inp = document.getElementById('cpBorderColorInput');
    if (inp) inp.value = hex;
    scheduleCardPrintRender();
  }

  function onCpCustomColor(hex) {
    cpState.borderColor = hex;
    document.querySelectorAll('.color-dot').forEach((d) => d.classList.remove('active'));
    scheduleCardPrintRender();
  }

  function onCpMarginSlide() {
    const leftVal = Number(document.getElementById('cpLeftMarginSlider')?.value) || 10;
    const topVal = Number(document.getElementById('cpTopMarginSlider')?.value) || 14;
    const lv = document.getElementById('cpLeftMarginVal');
    const tv = document.getElementById('cpTopMarginVal');
    if (lv) lv.innerText = leftVal + 'mm';
    if (tv) tv.innerText = topVal + 'mm';
    const s = curSlot();
    s.xMm = leftVal; s.yMm = topVal;
    scheduleCardPrintRender();
  }

  function onCpGapSlide() {
    const gapVal = Number(document.getElementById('cpGapSlider')?.value) || 10;
    const gv = document.getElementById('cpGapVal');
    if (gv) gv.innerText = gapVal + 'mm';
    autoArrangeCpCards();
  }

  function toggleCpInteractMode(mode) {
    cpState.interactMode = mode;
    document.getElementById('cpBtnBox')?.classList.toggle('active', mode === 'box');
    document.getElementById('cpBtnInside')?.classList.toggle('active', mode === 'inside');
    const insideBar = document.getElementById('cpInsideZoomBar');
    const boxBar = document.getElementById('cpBoxOptionBar');
    if (insideBar) insideBar.style.display = mode === 'inside' ? 'flex' : 'none';
    if (boxBar) boxBar.style.display = mode === 'box' ? 'flex' : 'none';
    syncInsideZoomUI();
    scheduleCardPrintRender();
  }

  function syncInsideZoomUI() {
    const s = curSlot();
    const sl = document.getElementById('cpInsideZoomSlider');
    const vl = document.getElementById('cpInsideZoomVal');
    if (sl) sl.value = s.insideZoom.toFixed(2);
    if (vl) vl.innerText = Math.round(s.insideZoom * 100) + '%';
  }

  function onCpInsideZoomSlide() {
    const sl = document.getElementById('cpInsideZoomSlider');
    if (!sl) return;
    curSlot().insideZoom = parseFloat(sl.value) || 1;
    syncInsideZoomUI();
    scheduleCardPrintRender();
  }

  function cpZoomInsideBy(delta) {
    const s = curSlot();
    s.insideZoom = Math.max(0.7, Math.min(2.5, s.insideZoom + delta));
    syncInsideZoomUI();
    scheduleCardPrintRender();
  }

  function resetCpInsideFit() {
    const s = curSlot();
    s.insideZoom = 1; s.insidePanX = 0; s.insidePanY = 0;
    syncInsideZoomUI();
    scheduleCardPrintRender();
  }

  function syncSlidersToActiveSlot() {
    const s = curSlot();
    const ls = document.getElementById('cpLeftMarginSlider');
    const ts = document.getElementById('cpTopMarginSlider');
    const lv = document.getElementById('cpLeftMarginVal');
    const tv = document.getElementById('cpTopMarginVal');
    if (ls) ls.value = Math.round(s.xMm);
    if (ts) ts.value = Math.round(s.yMm);
    if (lv) lv.innerText = Math.round(s.xMm) + 'mm';
    if (tv) tv.innerText = Math.round(s.yMm) + 'mm';
    const badge = document.getElementById('cpLiveDimBadge');
    if (badge) badge.innerText = `${(s.wMm / 10).toFixed(2)} × ${(s.hMm / 10).toFixed(2)} cm`;
  }

  function syncCardPrintSlotUI() {
    for (let i = 0; i < 3; i++) {
      const tab = document.getElementById('cpSlotTab' + i);
      if (!tab) continue;
      tab.classList.toggle('active', i === cpState.activeSlot);
      tab.classList.toggle('has-file', Boolean(cpState.slots[i].cardCanvas));
      tab.textContent = cpState.slots[i].cardCanvas ? `Card ${i + 1} ✓` : `Card ${i + 1}`;
    }

    const s = curSlot();
    const clearBtn = document.getElementById('cpClearBtn');
    const metaCard = document.getElementById('cpFileMeta');
    const fName = document.getElementById('cpFileName');
    const fSub = document.getElementById('cpFileSub');
    const pageWrap = document.getElementById('cpPageNavWrap');
    const pageSel = document.getElementById('cpPageSelect');
    const statusEl = document.getElementById('cpCardStatus');
    const prevEl = document.getElementById('cpCardPreview');
    const hdrEl = document.getElementById('cpSlotHeaderLabel');

    const typeTag = s.docType === 'voter' ? 'VOTER ID' : 'AADHAAR';
    if (hdrEl) {
      hdrEl.innerText = cpState.cardCount > 1
        ? `${typeTag} #${cpState.activeSlot + 1} (${cpState.cardMode === 'single' ? 'SINGLE' : 'JOINT FRONT + BACK'})`
        : `EXTRACTED ${typeTag} (${cpState.cardMode === 'single' ? 'SINGLE' : 'JOINT FRONT + BACK'})`;
    }

    if (s.cardCanvas) {
      if (clearBtn) clearBtn.style.display = 'inline-block';
      if (metaCard) metaCard.classList.add('show');
      if (fName) fName.innerText = s.fileName || 'card.pdf';
      if (fSub) fSub.innerText = `${typeTag} • ${(s.fileType || 'img').toUpperCase()} • 300 DPI${cpState.hdSharpen ? ' HD' : ''}`;
      if (statusEl) { statusEl.innerText = 'Ready'; statusEl.style.color = '#10b981'; }
      if (prevEl) {
        if (!s.thumbDataUrl) refreshSlotThumb(s);
        prevEl.innerHTML = `<img src="${s.thumbDataUrl}" alt="Card" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
      }
      if (pageWrap && pageSel) {
        if (s.fileType === 'pdf' && s.numPages > 1) {
          pageWrap.style.display = 'flex';
          pageSel.innerHTML = '';
          for (let p = 1; p <= s.numPages; p++) {
            const opt = document.createElement('option');
            opt.value = p; opt.textContent = p;
            if (p === s.pageNum) opt.selected = true;
            pageSel.appendChild(opt);
          }
        } else {
          pageWrap.style.display = 'none';
        }
      }
    } else {
      if (clearBtn) clearBtn.style.display = 'none';
      if (metaCard) metaCard.classList.remove('show');
      if (statusEl) { statusEl.innerText = 'Empty'; statusEl.style.color = ''; }
      if (prevEl) prevEl.innerHTML = 'No Card Loaded';
      if (pageWrap) pageWrap.style.display = 'none';
    }

    syncSlidersToActiveSlot();
    syncInsideZoomUI();
  }

  function drawCardPrintSheet(canvas, isExport = false) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const pxPerMm = W / A4_W_MM;
    const uiScale = W / 840;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    const borderOn = document.getElementById('cpBorderCheck')?.checked !== false;
    const borderPxBase = Number(document.getElementById('cpBorderWidthSlider')?.value) || 3;
    const borderStrokeW = borderPxBase * uiScale;
    const radiusPx = cpState.roundEnabled ? (cpState.roundRadiusMm * pxPerMm) : 0;

    for (let i = 0; i < cpState.cardCount; i++) {
      const s = cpState.slots[i];
      const x = s.xMm * pxPerMm, y = s.yMm * pxPerMm;
      const w = s.wMm * pxPerMm, h = s.hMm * pxPerMm;

      if (s.cardCanvas) {
        ctx.save();
        roundRectPath(ctx, x, y, w, h, radiusPx);
        ctx.clip();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x, y, w, h);

        const dw = w * s.insideZoom, dh = h * s.insideZoom;
        const dx = x + (w - dw) / 2 + s.insidePanX * pxPerMm;
        const dy = y + (h - dh) / 2 + s.insidePanY * pxPerMm;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.cardCanvas, dx, dy, dw, dh);
        ctx.restore();

        if (borderOn) {
          ctx.save();
          ctx.strokeStyle = cpState.borderColor || '#000000';
          ctx.lineWidth = borderStrokeW;
          roundRectPath(ctx, x, y, w, h, radiusPx);
          ctx.stroke();
          ctx.restore();
        }
      } else if (!isExport) {
        ctx.save();
        ctx.strokeStyle = i === cpState.activeSlot ? '#6366f1' : '#94a3b8';
        ctx.setLineDash([6 * uiScale, 5 * uiScale]); ctx.lineWidth = 1.5 * uiScale;
        roundRectPath(ctx, x, y, w, h, radiusPx);
        ctx.stroke();
        if (cpState.cardMode === 'joint') {
          ctx.beginPath(); ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h); ctx.stroke();
        }
        ctx.fillStyle = '#64748b';
        ctx.font = `bold ${Math.round(13 * uiScale)}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(`CARD ${i + 1} (${(s.wMm / 10).toFixed(2)}×${(s.hMm / 10).toFixed(2)} cm)`, x + w / 2, y + h / 2);
        ctx.restore();
      }

      if (!isExport && i === cpState.activeSlot && cpState.interactMode === 'box') {
        ctx.save();
        ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 2 * uiScale;
        ctx.strokeRect(x, y, w, h);
        const handles = [
          [x, y], [x + w, y], [x + w, y + h], [x, y + h],
          [x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]
        ];
        handles.forEach(([hx, hy], hi) => {
          ctx.beginPath(); ctx.arc(hx, hy, (hi < 4 ? 6.5 : 5) * uiScale, 0, Math.PI * 2);
          ctx.fillStyle = hi < 4 ? '#8b5cf6' : '#10b981'; ctx.fill();
          ctx.lineWidth = 2 * uiScale; ctx.strokeStyle = '#ffffff'; ctx.stroke();
        });
        ctx.restore();
      }
    }
  }

  function renderCardPrintA4() {
    const canvas = document.getElementById('cpA4PreviewCanvas');
    if (!canvas) return;
    drawCardPrintSheet(canvas, false);
    const s = curSlot();
    const badge = document.getElementById('cpLiveDimBadge');
    if (badge) badge.innerText = `${(s.wMm / 10).toFixed(2)} × ${(s.hMm / 10).toFixed(2)} cm`;
  }

  function createCardPrintExportCanvas() {
    const hi = document.createElement('canvas');
    hi.width = 2480; hi.height = 3508;
    drawCardPrintSheet(hi, true);
    return hi;
  }

  function countLoadedCards() {
    let n = 0;
    for (let i = 0; i < cpState.cardCount; i++) if (cpState.slots[i].cardCanvas) n++;
    return n;
  }

  async function printCardPrintA4() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    setProgress(true, 'Preparing 300 DPI Lossless Print...', 75);
    await ensureAllSlotsHdReady();
    const hi = createCardPrintExportCanvas();
    const data = hi.toDataURL('image/png');
    hi.width = 0; hi.height = 0;
    setProgress(false);
    window.trackFeatureUsage?.('cardprint', 'printCardPrintA4', 0, `${cpState.docType} (${cnt})`);
    triggerPrint([data]);
  }

  async function downloadCardPrintJPG() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    setProgress(true, 'Preparing 300 DPI JPG...', 75);
    await ensureAllSlotsHdReady();
    const hi = createCardPrintExportCanvas();
    hi.toBlob((blob) => {
      hi.width = 0; hi.height = 0;
      setProgress(false);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.download = `Card-Print-A4-300DPI-${Date.now()}.jpg`;
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      window.trackFeatureUsage?.('cardprint', 'downloadCardPrintJPG', 0, `${cpState.docType} (${cnt})`);
      showToast('300 DPI JPG downloaded!');
    }, 'image/jpeg', 0.98);
  }

  async function downloadCardPrintPDF() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    try {
      setProgress(true, 'Building Lossless 300 DPI PDF...', 75);
      await ensureAllSlotsHdReady();
      const jsPDF = await ensureJsPDF();
      const hi = createCardPrintExportCanvas();
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      // Lossless PNG inside PDF -> zero JPEG blur around Hindi/English text & QR!
      pdf.addImage(hi.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
      hi.width = 0; hi.height = 0;
      setProgress(false);
      pdf.save(`Card-Print-A4-300DPI-${Date.now()}.pdf`);
      window.trackFeatureUsage?.('cardprint', 'downloadCardPrintPDF', 0, `${cpState.docType} (${cnt})`);
      showToast('Lossless 300 DPI PDF saved!');
    } catch {
      setProgress(false);
      alert('PDF library failed to load. Use Print -> Save as PDF.');
    }
  }

  async function addCardPrintToMultiPage() {
    if (!countLoadedCards()) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    await ensureAllSlotsHdReady();
    const hi = createCardPrintExportCanvas();
    await addSheetCanvasToMultiPage(hi, cpState.docType === 'voter' ? 'VoterCard' : 'CardPrint');
    hi.width = 0; hi.height = 0;
  }

  function initPreviewPointerControls() {
    const canvas = document.getElementById('cpA4PreviewCanvas');
    if (!canvas) return;
    const getMmPos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) / r.width) * A4_W_MM, y: ((e.clientY - r.top) / r.height) * A4_H_MM };
    };
    canvas.style.touchAction = 'none';

    canvas.addEventListener('pointerdown', (e) => {
      if (cpState.interactMode === 'none') return;
      const pt = getMmPos(e);
      if (cpState.interactMode === 'box') {
        const s = curSlot();
        const handles = [
          { type: 'tl', x: s.xMm, y: s.yMm }, { type: 'tr', x: s.xMm + s.wMm, y: s.yMm },
          { type: 'br', x: s.xMm + s.wMm, y: s.yMm + s.hMm }, { type: 'bl', x: s.xMm, y: s.yMm + s.hMm },
          { type: 't', x: s.xMm + s.wMm / 2, y: s.yMm }, { type: 'r', x: s.xMm + s.wMm, y: s.yMm + s.hMm / 2 },
          { type: 'b', x: s.xMm + s.wMm / 2, y: s.yMm + s.hMm }, { type: 'l', x: s.xMm, y: s.yMm + s.hMm / 2 }
        ];
        for (const h of handles) {
          if (Math.hypot(pt.x - h.x, pt.y - h.y) <= 7) {
            cpState.drag = { mode: h.type, startX: pt.x, startY: pt.y, orig: { xMm: s.xMm, yMm: s.yMm, wMm: s.wMm, hMm: s.hMm } };
            canvas.setPointerCapture(e.pointerId);
            return;
          }
        }
      }
      for (let i = 0; i < cpState.cardCount; i++) {
        const s = cpState.slots[i];
        if (pt.x >= s.xMm && pt.x <= s.xMm + s.wMm && pt.y >= s.yMm && pt.y <= s.yMm + s.hMm) {
          cpState.activeSlot = i;
          syncCardPrintSlotUI();
          cpState.drag = { mode: cpState.interactMode === 'inside' ? 'pan' : 'move', startX: pt.x, startY: pt.y, orig: { xMm: s.xMm, yMm: s.yMm, panX: s.insidePanX, panY: s.insidePanY } };
          canvas.setPointerCapture(e.pointerId);
          scheduleCardPrintRender();
          return;
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!cpState.drag) return;
      const pt = getMmPos(e);
      const dx = pt.x - cpState.drag.startX, dy = pt.y - cpState.drag.startY;
      const s = curSlot(), o = cpState.drag.orig, m = cpState.drag.mode;

      if (m === 'move') {
        s.xMm = Math.max(0, Math.min(A4_W_MM - s.wMm, o.xMm + dx));
        s.yMm = Math.max(0, Math.min(A4_H_MM - s.hMm, o.yMm + dy));
      } else if (m === 'pan') {
        s.insidePanX = o.panX + dx; s.insidePanY = o.panY + dy;
      } else {
        const lock = document.getElementById('cpLockAspectCheck')?.checked;
        const aspect = o.wMm / Math.max(1, o.hMm);
        let nx = o.xMm, ny = o.yMm, nw = o.wMm, nh = o.hMm;
        if (m.includes('r')) nw = Math.max(30, o.wMm + dx);
        if (m.includes('l')) { nw = Math.max(30, o.wMm - dx); nx = o.xMm + (o.wMm - nw); }
        if (m.includes('b')) nh = Math.max(20, o.hMm + dy);
        if (m.includes('t')) { nh = Math.max(20, o.hMm - dy); ny = o.yMm + (o.hMm - nh); }
        if (lock && m.length === 2) { nh = nw / aspect; if (m.includes('t')) ny = o.yMm + (o.hMm - nh); }
        s.xMm = Math.max(0, nx); s.yMm = Math.max(0, ny);
        s.wMm = Math.min(A4_W_MM - s.xMm, nw); s.hMm = Math.min(A4_H_MM - s.yMm, nh);
      }
      syncSlidersToActiveSlot();
      scheduleCardPrintRender();
    });

    canvas.addEventListener('pointerup', () => { cpState.drag = null; });
    canvas.addEventListener('pointercancel', () => { cpState.drag = null; });
  }

  function initEvents() {
    if (typeof window.setProgress === 'function') window.setProgress(false);
    injectCardPrintUpgrades();
    silentPreloadPdfJs();

    const fileInput = document.getElementById('cpFileInput');
    const dropZone = document.getElementById('cpDropZone');

    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        if (e.target.files?.[0]) {
          handleCardPrintFile(e.target.files[0], fileInput);
        }
      });
    }

    if (dropZone) {
      dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
      dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
      dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('dragover');
        if (e.dataTransfer?.files?.[0]) handleCardPrintFile(e.dataTransfer.files[0], null);
      });
    }

    initPreviewPointerControls();
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  Object.assign(window, {
    setCpDocType,
    toggleCpRound,
    onCpRoundSlide,
    toggleCpHdSharp,
    handleCardPrintFile,
    handleCardPrintUpload: (f) => handleCardPrintFile(f, null),
    setCpCardCount,
    selectCpSlot,
    copyCpCard1ToAll,
    autoArrangeCpCards,
    clearCardPrintSlot,
    onCardPrintPageChange,
    openCardPrintCrop,
    reAutoDetectBottomCard,
    rotateCardPrint,
    setCpCardMode,
    onCpBorderSlide,
    setCpBorderColor,
    onCpCustomColor,
    resetCpCardSize,
    onCpMarginSlide,
    onCpGapSlide,
    printCardPrintA4,
    downloadCardPrintPDF,
    downloadCardPrintJPG,
    addCardPrintToMultiPage,
    toggleCpInteractMode,
    cpZoomInsideBy,
    onCpInsideZoomSlide,
    resetCpInsideFit,
    renderCardPrintA4,
    submitPdfPassword,
    cancelPdfPassword,
    togglePdfPwdVisibility
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initEvents);
  } else {
    initEvents();
  }
})();
