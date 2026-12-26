(function () {
  const CARD_W_JOINT_MM = 171.2;
  const CARD_W_SINGLE_MM = 85.6;
  const CARD_H_MM = 54.0;
  const A4_W_MM = 210;
  const A4_H_MM = 297;

  function createSlot(index) {
    return {
      docType: 'aadhaar', // 'aadhaar' | 'voter'
      fileName: '',
      fileType: null,
      pdfDoc: null,
      pageNum: 1,
      numPages: 1,
      pageCanvas: null,
      cardCanvas: null,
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
    docType: 'aadhaar', // 'aadhaar' | 'voter'
    cardCount: 1,
    activeSlot: 0,
    cardMode: 'joint',
    borderColor: '#000000',
    roundEnabled: true,
    roundRadiusMm: 2.0,
    interactMode: 'box',
    slots: [createSlot(0), createSlot(1), createSlot(2)],
    pwdResolver: null,
    pwdRejecter: null,
    drag: null
  };

  function curSlot() {
    return cpState.slots[cpState.activeSlot];
  }

  const waitTick = () => new Promise((r) => setTimeout(r, 16));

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

  // ---------------- DYNAMIC UI INJECTION (DOC TYPE SWITCHER + ROUNDED CORNERS) ----------------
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
      `;
      borderSliderRow.insertAdjacentElement('afterend', roundWrap);
    }
  }

  function setCpDocType(type, btn = null) {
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
        ? 'Auto-crops Front & Back Voter cards & matches Aadhaar PVC size'
        : 'Password PDF supported • Auto-crops bottom scissor card';
    }
  }

  function toggleCpRound(checked) {
    cpState.roundEnabled = Boolean(checked);
    const row = document.getElementById('cpRoundSliderRow');
    if (row) row.style.opacity = cpState.roundEnabled ? '1' : '0.45';
    renderCardPrintA4();
  }

  function onCpRoundSlide() {
    const sl = document.getElementById('cpRoundSlider');
    const valEl = document.getElementById('cpRoundVal');
    cpState.roundRadiusMm = parseFloat(sl?.value || '2') || 0;
    if (valEl) valEl.textContent = cpState.roundRadiusMm.toFixed(1) + 'mm';
    renderCardPrintA4();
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

  // ---------------- DETECTOR 1: e-AADHAAR BOTTOM SCISSOR DETECTOR ----------------
  function detectHorizontalDottedCutLine(pageCanvas) {
    const W = pageCanvas.width, H = pageCanvas.height;
    if (!W || !H) return null;

    const scale = Math.min(1, 700 / W);
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, aw, ah);
    octx.drawImage(pageCanvas, 0, 0, aw, ah);

    const data = octx.getImageData(0, 0, aw, ah).data;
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
    const out = document.createElement('canvas');
    out.width = Math.max(40, Math.round(rect.sw));
    out.height = Math.max(30, Math.round(rect.sh));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pageCanvas, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, out.width, out.height);
    return out;
  }

  // ---------------- DETECTOR 2: VOTER ID (e-EPIC) PRECISION FRONT + BACK EXTRACTOR ----------------
  // Extracts Front (top-left) & Back (top-right), removes center dotted gap, & stitches to exact 17.12x5.4cm Aadhaar size!
  function extractVoterEpicJointCard(pageCanvas) {
    const W = pageCanvas.width, H = pageCanvas.height;
    const isPortraitPage = H / W > 1.15;

    // If user uploaded an already-cropped landscape Voter card image
    if (!isPortraitPage) {
      const rect = detectHorizontalDottedCutLine(pageCanvas);
      const card = extractCropRect(pageCanvas, rect);
      return { cardCanvas: card, corners: rect.corners };
    }

    const scale = Math.min(1, 800 / W);
    const aw = Math.max(120, Math.round(W * scale));
    const ah = Math.max(160, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.fillStyle = '#ffffff';
    octx.fillRect(0, 0, aw, ah);
    octx.drawImage(pageCanvas, 0, 0, aw, ah);
    const data = octx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    // Voter card has solid tinted body + grey border (< 243) vs pure white page (255)
    const isNonWhite = (x, y) => {
      const i = (y * aw + x) * 4;
      return data[i] < 243 || data[i + 1] < 243 || data[i + 2] < 243;
    };

    // 1. Find vertical card band in top 7%..35% (below ECI header, above red/green horizontal rule)
    const yScanStart = Math.floor(ah * 0.072);
    const yScanEnd = Math.floor(ah * 0.355);
    const rowHits = new Uint8Array(ah);

    for (let y = yScanStart; y < yScanEnd; y++) {
      let lHits = 0, rHits = 0;
      for (let x = Math.floor(aw * 0.08); x < Math.floor(aw * 0.43); x += 2) {
        if (isNonWhite(x, y)) lHits++;
      }
      for (let x = Math.floor(aw * 0.57); x < Math.floor(aw * 0.92); x += 2) {
        if (isNonWhite(x, y)) rHits++;
      }
      const spanHalf = Math.max(1, (Math.floor(aw * 0.43) - Math.floor(aw * 0.08)) / 2);
      if (lHits / spanHalf > 0.22 || rHits / spanHalf > 0.22) {
        rowHits[y] = 1;
      }
    }

    // Find longest contiguous vertical band
    let bestLen = 0, bestY0 = -1, bestY1 = -1;
    let curStart = -1;
    for (let y = yScanStart; y < yScanEnd; y++) {
      if (rowHits[y]) {
        if (curStart === -1) curStart = y;
        if (y - curStart + 1 > bestLen) {
          bestLen = y - curStart + 1;
          bestY0 = curStart;
          bestY1 = y;
        }
      } else {
        curStart = -1;
      }
    }

    let ayTop = bestY0, ayBot = bestY1;
    if (bestLen < ah * 0.10 || bestLen > ah * 0.26) {
      ayTop = Math.floor(ah * 0.111);
      ayBot = Math.floor(ah * 0.294);
    }

    // 2. Locate the center white gap between Front & Back (around x = 46%..56%)
    const bandH = Math.max(10, ayBot - ayTop);
    const colDensity = new Float32Array(aw);
    for (let x = 2; x < aw - 2; x++) {
      let hits = 0;
      for (let y = ayTop + 2; y <= ayBot - 2; y++) {
        if (isNonWhite(x, y)) hits++;
      }
      colDensity[x] = hits / bandH;
    }

    // Find split column in 46%..55% with lowest 5-px window density (ignores center dotted line!)
    let splitX = Math.floor(aw * 0.508);
    let minWin = Infinity;
    for (let x = Math.floor(aw * 0.46); x <= Math.floor(aw * 0.55); x++) {
      let sum = 0;
      for (let dx = -3; dx <= 3; dx++) sum += colDensity[x + dx];
      if (sum < minWin) { minWin = sum; splitX = x; }
    }

    // 3. Find exact tight Left & Right borders of FRONT card (left of center gap)
    let fx1 = Math.floor(aw * 0.02);
    while (fx1 < splitX - 20 && colDensity[fx1] < 0.28) fx1++;
    let fx2 = splitX - Math.max(4, Math.round(aw * 0.015));
    while (fx2 > fx1 + 20 && colDensity[fx2] < 0.28) fx2--;

    // 4. Find exact tight Left & Right borders of BACK card (right of center gap)
    let bx1 = splitX + Math.max(4, Math.round(aw * 0.015));
    while (bx1 < aw - 20 && colDensity[bx1] < 0.28) bx1++;
    let bx2 = Math.floor(aw * 0.98);
    while (bx2 > bx1 + 20 && colDensity[bx2] < 0.28) bx2--;

    // Validate dimensions; fallback cleanly to official ECI coordinates if faint
    if ((fx2 - fx1) < aw * 0.26 || (fx2 - fx1) > aw * 0.48) {
      fx1 = Math.floor(aw * 0.053);
      fx2 = Math.floor(aw * 0.472);
    }
    if ((bx2 - bx1) < aw * 0.26 || (bx2 - bx1) > aw * 0.48) {
      bx1 = Math.floor(aw * 0.544);
      bx2 = Math.floor(aw * 0.963);
    }

    // Tiny +1px inward clean trim so outer page white doesn't bleed
    const trim = 1;
    const fRect = {
      sx: Math.max(0, Math.round((fx1 + trim) / scale)),
      sy: Math.max(0, Math.round((ayTop + trim) / scale)),
      sw: Math.max(40, Math.round((fx2 - fx1 - trim * 2) / scale)),
      sh: Math.max(30, Math.round((ayBot - ayTop - trim * 2) / scale))
    };
    const bRect = {
      sx: Math.max(0, Math.round((bx1 + trim) / scale)),
      sy: Math.max(0, Math.round((ayTop + trim) / scale)),
      sw: Math.max(40, Math.round((bx2 - bx1 - trim * 2) / scale)),
      sh: Math.max(30, Math.round((ayBot - ayTop - trim * 2) / scale))
    };

    // Stitch Front (8.56x5.4cm) + Back (8.56x5.4cm) seamlessly side-by-side at 300 DPI (2022x638)
    const outW = 2022;
    const outH = 638;
    const halfW = 1011;
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.drawImage(pageCanvas, fRect.sx, fRect.sy, fRect.sw, fRect.sh, 0, 0, halfW, outH);
    ctx.drawImage(pageCanvas, bRect.sx, bRect.sy, bRect.sw, bRect.sh, halfW, 0, halfW, outH);

    return {
      cardCanvas: out,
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
      return extractVoterEpicJointCard(pageCanvas);
    }
    const rect = detectHorizontalDottedCutLine(pageCanvas);
    return {
      cardCanvas: extractCropRect(pageCanvas, rect),
      corners: rect.corners
    };
  }

  // ---------------- FILE UPLOAD & AUTO PDF TYPE DETECTION ----------------
  async function detectPdfDocType(pdfDoc) {
    try {
      const page = await pdfDoc.getPage(1);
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
        setProgress(true, 'Reading PDF...', 15);
        const rawBuf = await file.arrayBuffer();
        await ensurePdfJs();
        await waitTick();

        let pdfDoc = null, password = '';
        while (!pdfDoc) {
          try {
            setProgress(true, 'Opening PDF...', 35);
            const params = { data: rawBuf.slice(0) };
            if (password) params.password = password;
            pdfDoc = await window.pdfjsLib.getDocument(params).promise;
          } catch (err) {
            if (err && err.name === 'PasswordException') {
              setProgress(false);
              const errMsg = err.code === 2 ? 'Wrong password! Please try again.' : '';
              try { password = await askPdfPassword(errMsg); }
              catch { return; }
            } else {
              throw err;
            }
          }
        }

        // Auto-detect e-Aadhaar vs Voter ID (e-EPIC) directly from PDF text!
        const detectedType = await detectPdfDocType(pdfDoc);
        if (detectedType) {
          setCpDocType(detectedType);
        }
        slot.docType = cpState.docType;

        slot.fileType = 'pdf';
        slot.pdfDoc = pdfDoc;
        slot.numPages = pdfDoc.numPages;
        slot.pageNum = 1;
        await renderPdfPageAndExtract(slot, 1);
      } else {
        setProgress(true, 'Loading image...', 35);
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = (ev) => resolve(ev.target.result);
          r.onerror = () => reject(new Error('File read failed'));
          r.readAsDataURL(file);
        });
        const img = await loadImageFromSrc(dataUrl);
        const maxSide = 2200;
        const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
        const pc = document.createElement('canvas');
        pc.width = Math.max(1, Math.round(img.width * sc));
        pc.height = Math.max(1, Math.round(img.height * sc));
        const pctx = pc.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, pc.width, pc.height);
        pctx.drawImage(img, 0, 0, pc.width, pc.height);

        slot.docType = cpState.docType;
        slot.fileType = 'image';
        slot.pdfDoc = null;
        slot.numPages = 1;
        slot.pageNum = 1;
        slot.pageCanvas = pc;

        setProgress(true, slot.docType === 'voter' ? 'Extracting Voter ID Front & Back...' : 'Locking onto horizontal dotted cutting line...', 75);
        await waitTick();

        const res = extractCardForSlot(pc, slot.docType);
        slot.corners = res.corners;
        slot.cardCanvas = res.cardCanvas;
      }

      syncCardPrintSlotUI();
      renderCardPrintA4();
      showToast(slot.docType === 'voter' ? '🗳️ Voter ID (e-EPIC) matched to Aadhaar PVC size!' : '🪪 Aadhaar Card extracted cleanly!');
    } catch (err) {
      console.error('CardPrint error:', err);
      showToast('Error reading file: ' + (err.message || 'Try another PDF/Image'));
    } finally {
      if (inputEl) inputEl.value = '';
      setProgress(false);
    }
  }

  async function renderPdfPageAndExtract(slot, pageNum) {
    setProgress(true, `Rendering page ${pageNum} at high DPI...`, 55);
    await waitTick();

    const page = await slot.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });
    const targetScale = Math.min(3.4, 2200 / Math.max(vp1.width, vp1.height));
    const vp = page.getViewport({ scale: Math.max(1.5, targetScale) });

    const pc = document.createElement('canvas');
    pc.width = Math.max(1, Math.round(vp.width));
    pc.height = Math.max(1, Math.round(vp.height));
    const pctx = pc.getContext('2d');
    pctx.fillStyle = '#ffffff';
    pctx.fillRect(0, 0, pc.width, pc.height);
    await page.render({ canvasContext: pctx, viewport: vp }).promise;

    slot.pageCanvas = pc;
    slot.pageNum = pageNum;

    setProgress(true, slot.docType === 'voter' ? 'Extracting Voter ID Front & Back...' : 'Locking onto horizontal dotted cutting line...', 80);
    await waitTick();

    const res = extractCardForSlot(pc, slot.docType);
    slot.corners = res.corners;
    slot.cardCanvas = res.cardCanvas;
  }

  async function onCardPrintPageChange() {
    const slot = curSlot();
    const sel = document.getElementById('cpPageSelect');
    if (!slot.pdfDoc || !sel) return;
    const p = Math.max(1, Math.min(slot.numPages, parseInt(sel.value, 10) || 1));
    try {
      await renderPdfPageAndExtract(slot, p);
      syncCardPrintSlotUI();
      renderCardPrintA4();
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
      setProgress(true, slot.docType === 'voter' ? 'Re-extracting Voter ID Front & Back...' : 'Locking onto horizontal dotted cutting line...', 70);
      await waitTick();
      const res = extractCardForSlot(slot.pageCanvas, slot.docType);
      slot.corners = res.corners;
      slot.cardCanvas = res.cardCanvas;
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;
      syncCardPrintSlotUI();
      renderCardPrintA4();
      showToast(slot.docType === 'voter' ? '🗳️ Voter ID Front+Back extracted!' : '🎯 Auto Scissor crop applied!');
    } finally {
      setProgress(false);
    }
  }

  function rotateCardPrint() {
    const slot = curSlot();
    if (!slot.cardCanvas) return;
    const src = slot.cardCanvas;
    const out = document.createElement('canvas');
    out.width = src.height;
    out.height = src.width;
    const ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    slot.cardCanvas = out;
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  window.onCardPrintCropDone = async function (warpedCanvas, savedCorners) {
    const slot = curSlot();
    slot.cardCanvas = warpedCanvas;
    slot.corners = savedCorners;
    slot.insideZoom = 1;
    slot.insidePanX = 0;
    slot.insidePanY = 0;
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

  function copyCpCard1ToAll() {
    const src = cpState.slots[0];
    if (!src.cardCanvas) return showToast('Upload Card 1 first');
    for (let i = 1; i < cpState.cardCount; i++) {
      const dst = cpState.slots[i];
      Object.assign(dst, {
        docType: src.docType,
        fileName: src.fileName, fileType: src.fileType, pdfDoc: src.pdfDoc,
        pageNum: src.pageNum, numPages: src.numPages, pageCanvas: src.pageCanvas,
        cardCanvas: src.cardCanvas, corners: src.corners ? src.corners.map((p) => ({ ...p })) : null,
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
    renderCardPrintA4();
  }

  function setCpBorderColor(hex, btn) {
    cpState.borderColor = hex;
    document.querySelectorAll('.color-dot').forEach((d) => d.classList.remove('active'));
    if (btn) btn.classList.add('active');
    const inp = document.getElementById('cpBorderColorInput');
    if (inp) inp.value = hex;
    renderCardPrintA4();
  }

  function onCpCustomColor(hex) {
    cpState.borderColor = hex;
    document.querySelectorAll('.color-dot').forEach((d) => d.classList.remove('active'));
    renderCardPrintA4();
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
    renderCardPrintA4();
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
    renderCardPrintA4();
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
    renderCardPrintA4();
  }

  function cpZoomInsideBy(delta) {
    const s = curSlot();
    s.insideZoom = Math.max(0.7, Math.min(2.5, s.insideZoom + delta));
    syncInsideZoomUI();
    renderCardPrintA4();
  }

  function resetCpInsideFit() {
    const s = curSlot();
    s.insideZoom = 1; s.insidePanX = 0; s.insidePanY = 0;
    syncInsideZoomUI();
    renderCardPrintA4();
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
      if (fSub) fSub.innerText = `${typeTag} • ${(s.fileType || 'img').toUpperCase()} • 300 DPI`;
      if (statusEl) { statusEl.innerText = 'Ready'; statusEl.style.color = '#10b981'; }
      if (prevEl) prevEl.innerHTML = `<img src="${s.cardCanvas.toDataURL('image/jpeg', 0.85)}" alt="Card" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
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

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    const borderOn = document.getElementById('cpBorderCheck')?.checked !== false;
    const borderPxBase = Number(document.getElementById('cpBorderWidthSlider')?.value) || 3;
    const borderStrokeW = borderPxBase * (W / 840);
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
        ctx.setLineDash([6, 5]); ctx.lineWidth = 1.5;
        roundRectPath(ctx, x, y, w, h, radiusPx);
        ctx.stroke();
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

  function printCardPrintA4() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    const data = hi.toDataURL('image/jpeg', 0.96);
    hi.width = 0; hi.height = 0;
    window.trackFeatureUsage?.('cardprint', 'printCardPrintA4', 0, `${cpState.docType} (${cnt})`);
    triggerPrint([data]);
  }

  function downloadCardPrintJPG() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    const a = document.createElement('a');
    a.download = `Card-Print-A4-${Date.now()}.jpg`;
    a.href = hi.toDataURL('image/jpeg', 0.96);
    hi.width = 0; hi.height = 0;
    a.click();
    window.trackFeatureUsage?.('cardprint', 'downloadCardPrintJPG', 0, `${cpState.docType} (${cnt})`);
    showToast('300 DPI JPG downloaded!');
  }

  async function downloadCardPrintPDF() {
    const cnt = countLoadedCards();
    if (!cnt) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    try {
      const jsPDF = await ensureJsPDF();
      setProgress(false);
      const hi = createCardPrintExportCanvas();
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      pdf.addImage(hi.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297);
      hi.width = 0; hi.height = 0;
      pdf.save(`Card-Print-A4-${Date.now()}.pdf`);
      window.trackFeatureUsage?.('cardprint', 'downloadCardPrintPDF', 0, `${cpState.docType} (${cnt})`);
      showToast('PDF saved!');
    } catch {
      setProgress(false);
      alert('PDF library failed to load. Use Print -> Save as PDF.');
    }
  }

  function addCardPrintToMultiPage() {
    if (!countLoadedCards()) return alert('Please upload an e-Aadhaar / Voter ID PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    addSheetCanvasToMultiPage(hi, cpState.docType === 'voter' ? 'VoterCard' : 'CardPrint');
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
          renderCardPrintA4();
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
      renderCardPrintA4();
    });

    canvas.addEventListener('pointerup', () => { cpState.drag = null; });
    canvas.addEventListener('pointercancel', () => { cpState.drag = null; });
  }

  function initEvents() {
    injectCardPrintUpgrades();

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
