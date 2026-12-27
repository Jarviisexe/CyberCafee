(function () {
  const CARD_W_JOINT_MM = 171.2;
  const CARD_W_SINGLE_MM = 85.6;
  const CARD_H_MM = 54.0;
  const A4_W_MM = 210;
  const A4_H_MM = 297;

  const isMobileDevice = () => /android|iphone|ipad|ipod|mobile/i.test(navigator.userAgent || '');

  // Safe Maximum DPI caps (iOS Safari 16.7MP limit safe on Phone, full 500 DPI on PC!)
  const MAX_RENDER_SIDE = isMobileDevice() ? 4096 : 5846; // 350 DPI Phone | 500 DPI PC
  const EXPORT_A4_W = isMobileDevice() ? 3000 : 4134;     // 363 DPI Phone | 500 DPI PC
  const EXPORT_A4_H = isMobileDevice() ? 4242 : 5846;
  const EXPORT_DPI_LABEL = isMobileDevice() ? '350 DPI' : '500 DPI';

  function createSlot(index) {
    return {
      _loadGen: 0,
      _hdPromise: null,
      _hdReady: false,
      docType: 'aadhaar',
      fileName: '',
      fileType: null,
      pdfDoc: null,
      pageNum: 1,
      numPages: 1,
      pageCanvas: null,
      rawCardCanvas: null,
      cardCanvas: null,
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
    voterRoundEnabled: true,
    voterRoundMm: 2.0,
    hdCrisp: true,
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

  // Silent PDF.js preloader (ZERO stuck popup!)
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
    const maxW = 480;
    const sc = Math.min(1, maxW / slot.cardCanvas.width);
    const tc = document.createElement('canvas');
    tc.width = Math.max(40, Math.round(slot.cardCanvas.width * sc));
    tc.height = Math.max(20, Math.round(slot.cardCanvas.height * sc));
    const tctx = tc.getContext('2d');
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(slot.cardCanvas, 0, 0, tc.width, tc.height);
    slot.thumbDataUrl = tc.toDataURL('image/jpeg', 0.90);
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

  // ---------------- MAXIMUM CRISP ENHANCERS (ZERO WHITE GRAIN!) ----------------
  // Gentle zero-color-shift edge-sharpen for e-Aadhaar
  function applyAadhaarCrispEnhance(srcCanvas) {
    const w = srcCanvas.width, h = srcCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    if (w < 60 || h < 40) return out;

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    const s = new Uint8ClampedArray(d);
    const stride = w * 4;
    const amount = 0.45;
    const threshold = 6;

    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * stride;
      for (let x = 1; x < w - 1; x++) {
        const i = rowOff + x * 4;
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
        const r = s[i] + boost, g = s[i + 1] + boost, b = s[i + 2] + boost;
        d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
        d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
        d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  // Maximum print-press enhancer for Voter ID (e-EPIC): richer ink + crisp Hindi/English + QR + clean white
  function applyVoterUltraEnhance(srcCanvas) {
    const w = srcCanvas.width, h = srcCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    if (w < 60 || h < 40) return out;

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);

      if (lum > 246 && chroma < 8) {
        d[i] = d[i + 1] = d[i + 2] = 255;
        continue;
      }

      if (lum < 118 && chroma < 48) {
        r *= 0.84; g *= 0.84; b *= 0.84;
      } else {
        r = (r - 128) * 1.10 + 131;
        g = (g - 128) * 1.10 + 131;
        b = (b - 128) * 1.10 + 131;
        if (chroma > 18) {
          const avg = (r + g + b) / 3;
          r = avg + (r - avg) * 1.13;
          g = avg + (g - avg) * 1.13;
          b = avg + (b - avg) * 1.13;
        }
      }

      d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
      d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
      d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
    }

    const s = new Uint8ClampedArray(d);
    const stride = w * 4;
    const amount = 0.72;
    const threshold = 5;

    for (let y = 1; y < h - 1; y++) {
      const rowOff = y * stride;
      for (let x = 1; x < w - 1; x++) {
        const i = rowOff + x * 4;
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
        const r = s[i] + boost, g = s[i + 1] + boost, b = s[i + 2] + boost;
        d[i]     = r < 0 ? 0 : (r > 255 ? 255 : r);
        d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
        d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  function rebuildSlotCard(slot) {
    if (!slot?.rawCardCanvas) return;
    if (!cpState.hdCrisp) {
      slot.cardCanvas = slot.rawCardCanvas;
    } else if (slot.docType === 'voter') {
      slot.cardCanvas = applyVoterUltraEnhance(slot.rawCardCanvas);
    } else {
      slot.cardCanvas = applyAadhaarCrispEnhance(slot.rawCardCanvas);
    }
    refreshSlotThumb(slot);
  }

  // ---------------- UI INJECTION ----------------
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
    if (borderSliderRow && !document.getElementById('cpHdCrispCheck')) {
      const extraWrap = document.createElement('div');
      extraWrap.innerHTML = `
        <label class="checkbox-row" style="margin-top:10px;">
          <input type="checkbox" id="cpHdCrispCheck" checked onchange="toggleCpHdCrisp(this.checked)" />
          ✨ Max Ultra-HD Crisp (${EXPORT_DPI_LABEL} Lossless)
        </label>
        <div id="cpVoterOptionsWrap" style="display:none;">
          <label class="checkbox-row" style="margin-top:8px;">
            <input type="checkbox" id="cpRoundCheck" checked onchange="toggleCpRound(this.checked)" />
            🔘 Voter Rounded Corners (PVC Look)
          </label>
          <div class="slider-row" id="cpRoundSliderRow">
            <span>Corner Radius</span>
            <input type="range" id="cpRoundSlider" min="0" max="4" step="0.2" value="2.0" oninput="onCpRoundSlide()" />
            <span id="cpRoundVal" class="val-tag">2.0mm</span>
          </div>
        </div>
      `;
      borderSliderRow.insertAdjacentElement('afterend', extraWrap);
    }
  }

  function setCpDocType(type) {
    cpState.docType = type === 'voter' ? 'voter' : 'aadhaar';
    document.querySelectorAll('#cpDocTypeGroup .pill-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.cpdoctype === cpState.docType);
    });
    const voterOpts = document.getElementById('cpVoterOptionsWrap');
    if (voterOpts) voterOpts.style.display = cpState.docType === 'voter' ? 'block' : 'none';

    const dropTitle = document.getElementById('cpDropTitle');
    if (dropTitle) {
      dropTitle.textContent = cpState.docType === 'voter'
        ? 'Upload e-EPIC Voter PDF (or Image)'
        : 'Upload e-Aadhaar PDF (or Image)';
    }
    const dropSub = document.querySelector('#cpDropZone .drop-sub');
    if (dropSub) {
      dropSub.textContent = cpState.docType === 'voter'
        ? `Ultra-HD ${EXPORT_DPI_LABEL} Front+Back • Fold-ready gap`
        : `Ultra-HD ${EXPORT_DPI_LABEL} • Password PDF supported`;
    }
  }

  function toggleCpRound(checked) {
    cpState.voterRoundEnabled = Boolean(checked);
    const row = document.getElementById('cpRoundSliderRow');
    if (row) row.style.opacity = cpState.voterRoundEnabled ? '1' : '0.45';
    scheduleCardPrintRender();
  }

  function onCpRoundSlide() {
    const sl = document.getElementById('cpRoundSlider');
    const valEl = document.getElementById('cpRoundVal');
    cpState.voterRoundMm = parseFloat(sl?.value || '2') || 0;
    if (valEl) valEl.textContent = cpState.voterRoundMm.toFixed(1) + 'mm';
    scheduleCardPrintRender();
  }

  function toggleCpHdCrisp(checked) {
    cpState.hdCrisp = Boolean(checked);
    for (let i = 0; i < 3; i++) {
      if (cpState.slots[i].rawCardCanvas) rebuildSlotCard(cpState.slots[i]);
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

  // ---------------- EXACT ORIGINAL e-AADHAAR DETECTOR ----------------
  function detectHorizontalDottedCutLine(pageCanvas) {
    const W = pageCanvas.width;
    const H = pageCanvas.height;
    if (!W || !H) return null;

    const scale = Math.min(1, 700 / W);
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw;
    off.height = ah;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, aw, ah);
    octx.drawImage(pageCanvas, 0, 0, aw, ah);

    const data = octx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    const isDark = (x, y) => {
      const i = (y * aw + x) * 4;
      return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) < 215;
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
        if (transitions >= 28 && darkRatio >= 0.06 && darkRatio <= 0.72 && leftHits > 8 && rightHits > 8) {
          let aboveDark = 0, belowDark = 0;
          const yUp = Math.max(0, y - 5), yDn = Math.min(ah - 1, y + 5);
          for (let x = xStart; x < xEnd; x += 3) {
            if (isDark(x, yUp)) aboveDark++;
            if (isDark(x, yDn)) belowDark++;
          }
          const samples = Math.max(1, Math.floor(span / 3));
          const cleanSurround = 1 - Math.min(1, (aboveDark + belowDark) / (samples * 1.2));
          const score = transitions * (0.4 + cleanSurround * 1.4);
          if (score > bestScore) { bestScore = score; bestY = y; }
        }
      }
      cutY = bestY !== -1 && bestScore > 30 ? bestY : Math.floor(ah * 0.675);
    }

    const searchTop = isPortraitPage ? Math.min(ah - 20, cutY + Math.max(3, Math.round(ah * 0.005))) : 2;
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

    const rowThresh = Math.max(6, Math.floor(aw * 0.02));
    const colThresh = Math.max(4, Math.floor((searchBottom - searchTop) * 0.03));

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

    const padX = Math.max(1, Math.round(aw * 0.003));
    const padY = Math.max(1, Math.round(ah * 0.003));
    const sx = Math.max(0, Math.round((xLeft - padX) / scale));
    const sy = Math.max(0, Math.round((yTop - padY) / scale));
    const ex = Math.min(W, Math.round((xRight + padX) / scale));
    const ey = Math.min(H, Math.round((yBot + padY) / scale));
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

  // ---------------- VOTER ID (e-EPIC) 1:1 BORDER SNIPER + 350/500 DPI STITCH ----------------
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

  function stitchVoterJointUltraHd(frontCanvas, backCanvas) {
    // 350 DPI on Phone (2360x744) | 500 DPI on PC (3370x1063) with exact 2.4mm white center fold strip!
    const outW = isMobileDevice() ? 2360 : 3370;
    const outH = isMobileDevice() ? 744 : 1063;
    const foldGapPx = Math.round(outW * (2.4 / 171.2));
    const cardW = Math.floor((outW - foldGapPx) / 2);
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
    ctx.drawImage(backCanvas, rightStart, 0, outW - rightStart, outH);

    ctx.fillStyle = 'rgba(148,163,184,0.42)';
    ctx.fillRect(Math.floor(outW / 2), 0, 1, outH);
    return out;
  }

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

  // ---------------- UNIFIED MAX-DPI PIPELINE (350 DPI PHONE / 500 DPI PC FOR BOTH CARDS!) ----------------
  // Stage 1: Instant preview (~1400px) with 100% exact framing
  // Stage 2: Plain full-page Ultra-HD render (NO offsetX/offsetY bug!) -> proportional drawImage crop!
  async function renderPdfPageAndExtract(slot, pageNum, checkDocType = false) {
    const gen = ++slot._loadGen;
    slot._hdPromise = null;
    slot._hdReady = false;

    const page = await slot.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });

    if (checkDocType) {
      const detectedType = await detectPdfDocType(page);
      if (slot._loadGen !== gen) return;
      if (detectedType) setCpDocType(detectedType);
    }
    slot.docType = cpState.docType;

    // Stage 1: Fast crisp framing pass (~1400px)
    const fastScale = Math.min(2.0, 1400 / Math.max(vp1.width, vp1.height));
    const vpFast = page.getViewport({ scale: Math.max(1.2, fastScale) });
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

    let info;
    let fastCard;
    if (slot.docType === 'voter') {
      info = detectVoterEpicRects(pcFast);
      slot.corners = info.isSingleLandscape ? info.singleRect.corners : info.corners;
      if (info.isSingleLandscape) {
        fastCard = extractCropRect(pcFast, info.singleRect);
      } else {
        const fc = extractCropRect(pcFast, info.fRect);
        const bc = extractCropRect(pcFast, info.bRect);
        fastCard = stitchVoterJointUltraHd(fc, bc);
        fc.width = 0; fc.height = 0;
        bc.width = 0; bc.height = 0;
      }
    } else {
      const rect = detectHorizontalDottedCutLine(pcFast);
      info = { isSingleLandscape: true, singleRect: rect };
      slot.corners = rect.corners;
      fastCard = extractCropRect(pcFast, rect);
    }

    slot.rawCardCanvas = fastCard;
    rebuildSlotCard(slot);
    syncCardPrintSlotUI();
    renderCardPrintA4();
    setProgress(false);

    // Stage 2: Plain Full-Page MAX-DPI Render (350 DPI Phone / 500 DPI PC — ZERO shift bug!)
    const hdScale = Math.min(7.0, MAX_RENDER_SIDE / Math.max(vp1.width, vp1.height));
    if (hdScale <= fastScale * 1.1) {
      slot._hdReady = true;
      return;
    }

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
          sx: r.sx * rx, sy: r.sy * ry, sw: r.sw * rx, sh: r.sh * ry
        });

        let hdCard;
        if (slot.docType === 'voter' && !info.isSingleLandscape) {
          const fHd = extractCropRect(pcHd, scaleRect(info.fRect));
          const bHd = extractCropRect(pcHd, scaleRect(info.bRect));
          hdCard = stitchVoterJointUltraHd(fHd, bHd);
          fHd.width = 0; fHd.height = 0;
          bHd.width = 0; bHd.height = 0;
        } else {
          hdCard = extractCropRect(pcHd, scaleRect(info.singleRect));
        }

        if (slot._loadGen !== gen) {
          hdCard.width = 0; hdCard.height = 0;
          return;
        }

        slot.rawCardCanvas = hdCard;
        slot._hdReady = true;
        rebuildSlotCard(slot);
        syncCardPrintSlotUI();
        scheduleCardPrintRender();
      } catch (e) {
        console.warn('MAX-DPI upgrade skipped:', e);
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

        setProgress(true, `Rendering Ultra-HD (${EXPORT_DPI_LABEL})...`, 65);
        await renderPdfPageAndExtract(slot, 1, true);
        showToast(
          slot.docType === 'voter'
            ? `🗳️ Voter ID (${EXPORT_DPI_LABEL} Ultra-HD)!`
            : `🪪 e-Aadhaar (${EXPORT_DPI_LABEL} Ultra-HD)!`
        );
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
        const maxSide = 3600;
        const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
        const pc = document.createElement('canvas');
        pc.width = Math.max(1, Math.round(img.width * sc));
        pc.height = Math.max(1, Math.round(img.height * sc));
        const pctx = pc.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, pc.width, pc.height);
        pctx.imageSmoothingEnabled = true;
        pctx.imageSmoothingQuality = 'high';
        pctx.drawImage(img, 0, 0, pc.width, pc.height);

        slot._loadGen++;
        slot._hdPromise = null;
        slot._hdReady = true;
        slot.docType = cpState.docType;
        slot.fileType = 'image';
        slot.pdfDoc = null;
        slot.numPages = 1;
        slot.pageNum = 1;
        slot.pageCanvas = pc;

        await waitTick();
        if (slot.docType === 'voter') {
          const info = detectVoterEpicRects(pc);
          slot.corners = info.isSingleLandscape ? info.singleRect.corners : info.corners;
          if (info.isSingleLandscape) {
            slot.rawCardCanvas = extractCropRect(pc, info.singleRect);
          } else {
            const fc = extractCropRect(pc, info.fRect);
            const bc = extractCropRect(pc, info.bRect);
            slot.rawCardCanvas = stitchVoterJointUltraHd(fc, bc);
            fc.width = 0; fc.height = 0;
            bc.width = 0; bc.height = 0;
          }
        } else {
          const rect = detectHorizontalDottedCutLine(pc);
          slot.corners = rect.corners;
          slot.rawCardCanvas = extractCropRect(pc, rect);
        }
        rebuildSlotCard(slot);

        syncCardPrintSlotUI();
        renderCardPrintA4();
        showToast(slot.docType === 'voter' ? '🗳️ Voter ID Ultra-HD ready!' : '🪪 e-Aadhaar Ultra-HD ready!');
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
      await renderPdfPageAndExtract(slot, p, false);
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
        setProgress(true, `Re-extracting (${EXPORT_DPI_LABEL})...`, 60);
        await renderPdfPageAndExtract(slot, slot.pageNum, false);
        showToast(slot.docType === 'voter' ? `🗳️ Voter ID ${EXPORT_DPI_LABEL}!` : `🎯 Aadhaar ${EXPORT_DPI_LABEL}!`);
        return;
      }

      setProgress(true, 'Auto cropping...', 65);
      await waitTick();
      if (slot.docType === 'voter') {
        const info = detectVoterEpicRects(slot.pageCanvas);
        slot.corners = info.isSingleLandscape ? info.singleRect.corners : info.corners;
        if (info.isSingleLandscape) slot.rawCardCanvas = extractCropRect(slot.pageCanvas, info.singleRect);
        else {
          const fc = extractCropRect(slot.pageCanvas, info.fRect);
          const bc = extractCropRect(slot.pageCanvas, info.bRect);
          slot.rawCardCanvas = stitchVoterJointUltraHd(fc, bc);
          fc.width = 0; fc.height = 0;
          bc.width = 0; bc.height = 0;
        }
      } else {
        const rect = detectHorizontalDottedCutLine(slot.pageCanvas);
        slot.corners = rect.corners;
        slot.rawCardCanvas = extractCropRect(slot.pageCanvas, rect);
      }
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;
      rebuildSlotCard(slot);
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
    rebuildSlotCard(slot);
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  window.onCardPrintCropDone = async function (warpedCanvas, savedCorners) {
    const slot = curSlot();
    slot._loadGen++;
    slot._hdPromise = null;
    slot._hdReady = true;
    slot.rawCardCanvas = warpedCanvas;
    slot.corners = savedCorners;
    slot.insideZoom = 1;
    slot.insidePanX = 0;
    slot.insidePanY = 0;
    rebuildSlotCard(slot);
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
    img.src = slot.pageCanvas.toDataURL('image/jpeg', 0.94);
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
        _hdReady: src._hdReady,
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
      if (fSub) {
        const dpiTxt = s._hdReady ? `${EXPORT_DPI_LABEL} Ultra-HD` : 'Rendering HD...';
        fSub.innerText = `${typeTag} • ${(s.fileType || 'img').toUpperCase()} • ${dpiTxt}`;
      }
      if (statusEl) {
        statusEl.innerText = s._hdReady ? `${EXPORT_DPI_LABEL} ✓` : 'HD...';
        statusEl.style.color = s._hdReady ? '#10b981' : '#38bdf8';
      }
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

  // Exact original 840x1188 preview canvas + 363/500 DPI Lossless Export canvas!
  function drawCardPrintSheet(canvas, isExport = false) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    const pxPerMm = W / A4_W_MM;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    const borderOn = document.getElementById('cpBorderCheck')?.checked !== false;
    const borderPxBase = Number(document.getElementById('cpBorderWidthSlider')?.value) || 3;
    const borderStrokeW = borderPxBase * (W / 840);

    for (let i = 0; i < cpState.cardCount; i++) {
      const s = cpState.slots[i];
      const x = s.xMm * pxPerMm, y = s.yMm * pxPerMm;
      const w = s.wMm * pxPerMm, h = s.hMm * pxPerMm;

      // Aadhaar gets a subtle rounded crop/border while Voter ID keeps its existing PVC rounding.
      const radiusPx = s.docType === 'aadhaar'
        ? (1.2 * pxPerMm)
        : ((s.docType === 'voter' && cpState.voterRoundEnabled)
          ? (cpState.voterRoundMm * pxPerMm)
          : 0);

      if (s.cardCanvas) {
        ctx.save();
        if (radiusPx > 0.1) roundRectPath(ctx, x, y, w, h, radiusPx);
        else { ctx.beginPath(); ctx.rect(x, y, w, h); }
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
          if (s.docType === 'aadhaar') {
            ctx.beginPath();
            ctx.moveTo(x, y + h - radiusPx);
            ctx.lineTo(x, y + radiusPx);
            ctx.quadraticCurveTo(x, y, x + radiusPx, y);
            ctx.lineTo(x + w - radiusPx, y);
            ctx.quadraticCurveTo(x + w, y, x + w, y + radiusPx);
            ctx.lineTo(x + w, y + h - radiusPx);
            ctx.quadraticCurveTo(x + w, y + h, x + w - radiusPx, y + h);
            ctx.moveTo(x + radiusPx, y + h);
            ctx.quadraticCurveTo(x, y + h, x, y + h - radiusPx);
            ctx.stroke();

            // Keep the Aadhaar border soft and place a subtle bottom line slightly inside the card.
            ctx.save();
            ctx.globalAlpha = 0.38;
            ctx.lineWidth = Math.max(0.45, borderStrokeW * 0.55);
            const bottomLiftPx = 1.2 * pxPerMm;
            ctx.beginPath();
            ctx.moveTo(x + radiusPx, y + h - bottomLiftPx);
            ctx.lineTo(x + w - radiusPx, y + h - bottomLiftPx);
            ctx.stroke();
            ctx.restore();
          } else if (radiusPx > 0.1) {
            roundRectPath(ctx, x, y, w, h, radiusPx);
            ctx.stroke();
          } else {
            ctx.strokeRect(x, y, w, h);
          }
          ctx.restore();
        }
      } else if (!isExport) {
        ctx.save();
        ctx.strokeStyle = i === cpState.activeSlot ? '#6366f1' : '#94a3b8';
        ctx.setLineDash([6, 5]); ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
        if (cpState.cardMode === 'joint') {
          ctx.beginPath(); ctx.moveTo(x + w / 2, y); ctx.lineTo(x + w / 2, y + h); ctx.stroke();
        }
        ctx.fillStyle = '#64748b';
        ctx.font = `bold ${Math.round(13 * (W / 840))}px sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(`CARD ${i + 1} (${(s.wMm / 10).toFixed(2)}×${(s.hMm / 10).toFixed(2)} cm)`, x + w / 2, y + h / 2);
        ctx.restore();
      }

      if (!isExport && i === cpState.activeSlot && cpState.interactMode === 'box') {
        ctx.save();
        ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
        const handles = [
          [x, y], [x + w, y], [x + w, y + h], [x, y + h],
          [x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]
        ];
        handles.forEach(([hx, hy], hi) => {
          ctx.beginPath(); ctx.arc(hx, hy, hi < 4 ? 6.5 : 5, 0, Math.PI * 2);
          ctx.fillStyle = hi < 4 ? '#8b5cf6' : '#10b981'; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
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

  function createCardPrintExportCanvas(w = EXPORT_A4_W, h = EXPORT_A4_H) {
    const hi = document.createElement('canvas');
    hi.width = w; hi.height = h;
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
    setProgress(true, `Preparing ${EXPORT_DPI_LABEL} Lossless Print...`, 75);
    await ensureAllSlotsHdReady();
    const hi = createCardPrintExportCanvas();
    const data = hi.toDataURL('image/png');
    hi.width = 0; hi.height = 0;
    setProgress(false);
    window.trackFeatureUsage?.('cardprint', 'printCardPrintA4', 0, `${cpState.docType} (${cnt}) ${EXPORT_DPI_LABEL}`);
    triggerPrint([data]);
  }

  async function downloadCardPrintJPG() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    setProgress(true, `Preparing Max-Quality ${EXPORT_DPI_LABEL} JPG...`, 75);
    await ensureAllSlotsHdReady();
    const hi = createCardPrintExportCanvas();
    hi.toBlob((blob) => {
      hi.width = 0; hi.height = 0;
      setProgress(false);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.download = `Card-Print-${EXPORT_DPI_LABEL.replace(/\s+/g, '')}-${Date.now()}.jpg`;
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      window.trackFeatureUsage?.('cardprint', 'downloadCardPrintJPG', 0, `${cpState.docType} (${cnt})`);
      showToast(`${EXPORT_DPI_LABEL} Max-Quality JPG saved!`);
    }, 'image/jpeg', 1.0);
  }

  async function downloadCardPrintPDF() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    try {
      setProgress(true, `Building Lossless ${EXPORT_DPI_LABEL} PDF...`, 75);
      await ensureAllSlotsHdReady();
      const jsPDF = await ensureJsPDF();
      const hi = createCardPrintExportCanvas();
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      pdf.addImage(hi.toDataURL('image/png'), 'PNG', 0, 0, 210, 297, undefined, 'FAST');
      hi.width = 0; hi.height = 0;
      setProgress(false);
      pdf.save(`Card-Print-Lossless-${EXPORT_DPI_LABEL.replace(/\s+/g, '')}-${Date.now()}.pdf`);
      window.trackFeatureUsage?.('cardprint', 'downloadCardPrintPDF', 0, `${cpState.docType} (${cnt})`);
      showToast(`Lossless ${EXPORT_DPI_LABEL} PDF saved!`);
    } catch {
      setProgress(false);
      alert('PDF library failed to load. Use Print -> Save as PDF.');
    }
  }

  async function addCardPrintToMultiPage() {
    if (!countLoadedCards()) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    await ensureAllSlotsHdReady();
    // Keep 300 DPI for Multi-Page builder to avoid high RAM with 50 pages
    const hi = createCardPrintExportCanvas(2480, 3508);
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
    toggleCpHdCrisp,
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
