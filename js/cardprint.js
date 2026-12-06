(function () {
  const CARD_W_JOINT_MM = 171.2; // 2 x 8.56 cm
  const CARD_W_SINGLE_MM = 85.6; // 8.56 cm
  const CARD_H_MM = 54.0;        // 5.40 cm
  const A4_W_MM = 210;
  const A4_H_MM = 297;

  function createSlot(index) {
    return {
      fileName: '',
      fileType: null, // 'pdf' | 'image'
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
    cardCount: 1,
    activeSlot: 0,
    cardMode: 'joint', // 'joint' | 'single'
    borderColor: '#000000',
    interactMode: 'box', // 'box' | 'inside' | 'none'
    slots: [createSlot(0), createSlot(1), createSlot(2)],
    pwdResolver: null,
    pwdRejecter: null,
    drag: null,
    isCropping: false
  };

  function curSlot() {
    return cpState.slots[cpState.activeSlot];
  }

  function uiProgress(open, text = '', pct = 0) {
    if (typeof window.setProgress === 'function') {
      window.setProgress(open, text, pct);
    } else {
      const m = document.getElementById('progressModal');
      if (m) m.classList.toggle('open', open);
      if (open) {
        const t = document.getElementById('progressText');
        const b = document.getElementById('progressBar');
        if (t) t.innerText = text;
        if (b) b.style.width = pct + '%';
      }
    }
  }

  function uiToast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  const waitTick = () => new Promise((r) => setTimeout(r, 16));

  function loadExternalScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Failed to load ' + src));
      document.head.appendChild(s);
    });
  }

  async function ensurePdfJs() {
    if (!window.pdfjsLib) {
      await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    }
    if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    }
  }

  async function ensureJsPdf() {
    if (!window.jspdf?.jsPDF) {
      await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    }
  }

  // ---------------- PASSWORD MODAL ----------------
  function askPdfPassword(errMsg = '') {
    return new Promise((resolve, reject) => {
      cpState.pwdResolver = resolve;
      cpState.pwdRejecter = reject;
      const modal = document.getElementById('cpPwdModal');
      const input = document.getElementById('cpPwdInput');
      const errEl = document.getElementById('cpPwdError');
      if (input) {
        input.value = '';
        input.type = 'password';
      }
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
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
  }

  // ---------------- FAST & CRASH-PROOF DOTTED LINE DETECTOR ----------------
  function detectHorizontalDottedCutLine(pageCanvas) {
    const W = pageCanvas.width;
    const H = pageCanvas.height;
    if (!W || !H) return null;

    // Downscale to max 700px wide for fast, low-RAM mobile analysis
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
    const isDark = (x, y) => {
      const i = (y * aw + x) * 4;
      return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) < 215;
    };

    const isPortraitPage = H / W > 1.15;
    let cutY = 0;

    if (isPortraitPage) {
      // Scan UIDAI e-Aadhaar scissor zone (54% to 80% of page height)
      const yMin = Math.floor(ah * 0.54);
      const yMax = Math.floor(ah * 0.80);
      const xStart = Math.floor(aw * 0.08);
      const xEnd = Math.floor(aw * 0.92);
      const span = Math.max(1, xEnd - xStart);

      let bestScore = -1;
      let bestY = -1;

      for (let y = yMin; y <= yMax; y++) {
        let darkCount = 0;
        let transitions = 0;
        let prev = false;
        let leftHits = 0;
        let rightHits = 0;
        const midX = (xStart + xEnd) >> 1;

        for (let x = xStart; x < xEnd; x++) {
          const d = isDark(x, y);
          if (d) {
            darkCount++;
            if (x < midX) leftHits++;
            else rightHits++;
          }
          if (d !== prev) {
            transitions++;
            prev = d;
          }
        }

        const darkRatio = darkCount / span;
        // Dotted line has balanced left/right dashes, moderate dark ratio, high transitions
        if (transitions >= 28 && darkRatio >= 0.06 && darkRatio <= 0.72 && leftHits > 8 && rightHits > 8) {
          // Check thin vertical profile (white space ~5px above and below)
          let aboveDark = 0;
          let belowDark = 0;
          const yUp = Math.max(0, y - 5);
          const yDn = Math.min(ah - 1, y + 5);
          for (let x = xStart; x < xEnd; x += 3) {
            if (isDark(x, yUp)) aboveDark++;
            if (isDark(x, yDn)) belowDark++;
          }
          const samples = Math.max(1, Math.floor(span / 3));
          const cleanSurround = 1 - Math.min(1, (aboveDark + belowDark) / (samples * 1.2));
          const score = transitions * (0.4 + cleanSurround * 1.4);

          if (score > bestScore) {
            bestScore = score;
            bestY = y;
          }
        }
      }

      if (bestY !== -1 && bestScore > 30) {
        cutY = bestY;
      } else {
        // Safe UIDAI standard fallback (bottom ~32% of A4 e-Aadhaar)
        cutY = Math.floor(ah * 0.675);
      }
    } else {
      // Already a landscape card/image
      cutY = 0;
    }

    // Tighten bounding box around the bottom card below cutY
    const searchTop = isPortraitPage ? Math.min(ah - 20, cutY + Math.max(3, Math.round(ah * 0.005))) : 2;
    const searchBottom = ah - 2;
    const rowDark = new Int32Array(ah);
    const colDark = new Int32Array(aw);

    for (let y = searchTop; y < searchBottom; y++) {
      let rCnt = 0;
      for (let x = 2; x < aw - 2; x++) {
        if (isDark(x, y)) {
          rCnt++;
          colDark[x]++;
        }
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

    // Validate dimensions; fallback cleanly if too narrow/short
    const boxW = xRight - xLeft;
    const boxH = yBot - yTop;
    if (boxW < aw * 0.35 || boxH < ah * 0.12) {
      xLeft = Math.floor(aw * 0.04);
      xRight = Math.floor(aw * 0.96);
      yTop = isPortraitPage ? Math.floor(ah * 0.68) : Math.floor(ah * 0.02);
      yBot = Math.floor(ah * 0.96);
    }

    // Small clean padding (2px on downscaled)
    const padX = Math.max(1, Math.round(aw * 0.003));
    const padY = Math.max(1, Math.round(ah * 0.003));
    const sx = Math.max(0, Math.round((xLeft - padX) / scale));
    const sy = Math.max(0, Math.round((yTop - padY) / scale));
    const ex = Math.min(W, Math.round((xRight + padX) / scale));
    const ey = Math.min(H, Math.round((yBot + padY) / scale));

    const sw = Math.max(40, ex - sx);
    const sh = Math.max(30, ey - sy);

    return {
      sx,
      sy,
      sw: Math.min(sw, W - sx),
      sh: Math.min(sh, H - sy),
      corners: [
        { x: sx, y: sy },
        { x: sx + Math.min(sw, W - sx), y: sy },
        { x: sx + Math.min(sw, W - sx), y: sy + Math.min(sh, H - sy) },
        { x: sx, y: sy + Math.min(sh, H - sy) }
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

  // ---------------- FILE UPLOAD & PDF RENDER ----------------
  async function handleCardPrintFile(file) {
    if (!file) return;
    const slot = curSlot();
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const isImg = file.type.startsWith('image/');
    if (!isPdf && !isImg) {
      uiToast('Please upload a PDF or Image file');
      return;
    }

    try {
      slot.fileName = file.name || 'document';
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;

      if (isPdf) {
        uiProgress(true, 'Loading PDF engine...', 15);
        await ensurePdfJs();
        await waitTick();

        const rawBuf = await file.arrayBuffer();
        let pdfDoc = null;
        let password = '';

        while (!pdfDoc) {
          try {
            uiProgress(true, 'Opening PDF...', 35);
            const params = { data: rawBuf.slice(0) };
            if (password) params.password = password;
            pdfDoc = await window.pdfjsLib.getDocument(params).promise;
          } catch (err) {
            if (err && err.name === 'PasswordException') {
              uiProgress(false);
              const errMsg = err.code === 2 ? 'Wrong password! Please try again.' : '';
              try {
                password = await askPdfPassword(errMsg);
              } catch {
                return; // User cancelled password modal
              }
            } else {
              throw err;
            }
          }
        }

        slot.fileType = 'pdf';
        slot.pdfDoc = pdfDoc;
        slot.numPages = pdfDoc.numPages;
        slot.pageNum = 1;

        await renderPdfPageAndExtract(slot, 1);
      } else {
        uiProgress(true, 'Loading image...', 35);
        await waitTick();
        const url = URL.createObjectURL(file);
        const img = await new Promise((resolve, reject) => {
          const im = new Image();
          im.onload = () => { URL.revokeObjectURL(url); resolve(im); };
          im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image load failed')); };
          im.src = url;
        });

        // Cap safely at 2200px to protect mobile memory
        const maxSide = 2200;
        const sc = Math.min(1, maxSide / Math.max(img.width, img.height));
        const pc = document.createElement('canvas');
        pc.width = Math.max(1, Math.round(img.width * sc));
        pc.height = Math.max(1, Math.round(img.height * sc));
        const pctx = pc.getContext('2d');
        pctx.fillStyle = '#ffffff';
        pctx.fillRect(0, 0, pc.width, pc.height);
        pctx.drawImage(img, 0, 0, pc.width, pc.height);

        slot.fileType = 'image';
        slot.pdfDoc = null;
        slot.numPages = 1;
        slot.pageNum = 1;
        slot.pageCanvas = pc;

        uiProgress(true, 'Locking onto horizontal dotted cutting line...', 75);
        await waitTick();

        const rect = detectHorizontalDottedCutLine(pc);
        slot.corners = rect.corners;
        slot.cardCanvas = extractCropRect(pc, rect);
      }

      syncCardPrintSlotUI();
      renderCardPrintA4();
      uiToast('Card extracted cleanly!');
    } catch (err) {
      console.error('CardPrint error:', err);
      uiToast('Error reading file: ' + (err.message || 'Try another PDF/Image'));
    } finally {
      uiProgress(false);
    }
  }

  async function renderPdfPageAndExtract(slot, pageNum) {
    uiProgress(true, `Rendering page ${pageNum} at high DPI...`, 55);
    await waitTick();

    const page = await slot.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1 });
    // Safe high-DPI scale capped at 2200px tall (razor sharp & zero mobile OOM)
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

    uiProgress(true, 'Locking onto horizontal dotted cutting line...', 80);
    await waitTick();

    const rect = detectHorizontalDottedCutLine(pc);
    slot.corners = rect.corners;
    slot.cardCanvas = extractCropRect(pc, rect);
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
      uiToast('Failed to switch PDF page');
    } finally {
      uiProgress(false);
    }
  }

  async function reAutoDetectBottomCard() {
    const slot = curSlot();
    if (!slot.pageCanvas) return uiToast('Upload a PDF or Image first');
    try {
      uiProgress(true, 'Locking onto horizontal dotted cutting line...', 70);
      await waitTick();
      const rect = detectHorizontalDottedCutLine(slot.pageCanvas);
      slot.corners = rect.corners;
      slot.cardCanvas = extractCropRect(slot.pageCanvas, rect);
      slot.insideZoom = 1;
      slot.insidePanX = 0;
      slot.insidePanY = 0;
      syncCardPrintSlotUI();
      renderCardPrintA4();
      uiToast('Auto Scissor crop applied!');
    } finally {
      uiProgress(false);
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

  // ---------------- ZOOM CROP MODAL INTEGRATION ----------------
  function applyCardPrintCropCanvas(warpedCanvas, corners) {
    const slot = curSlot();
    slot.cardCanvas = warpedCanvas;
    slot.corners = corners;
    slot.insideZoom = 1;
    slot.insidePanX = 0;
    slot.insidePanY = 0;
    syncCardPrintSlotUI();
    renderCardPrintA4();
    uiToast('Crop updated!');
  }

  function openCardPrintCrop() {
    const slot = curSlot();
    if (!slot.pageCanvas) {
      document.getElementById('cpFileInput')?.click();
      return;
    }
    if (typeof window.openCropModal !== 'function') {
      uiToast('Crop tool not ready');
      return;
    }
    const img = new Image();
    img.onload = () => {
      cpState.isCropping = true;
      window.openCropModal({ mode: 'cardprint', slot: cpState.activeSlot, corners: slot.corners }, img, false);
      // Preload saved corners if state is accessible
      if (typeof state !== 'undefined' && state && slot.corners) {
        state.corners = slot.corners.map((p) => ({ ...p }));
        if (typeof window.drawCropCanvas === 'function') window.drawCropCanvas();
      }
    };
    img.src = slot.pageCanvas.toDataURL('image/jpeg', 0.94);
  }

  // Safe wrapper for shared applyCrop button in #cropModal
  setTimeout(() => {
    const origApply = window.applyCrop;
    if (typeof origApply === 'function' && !origApply._cpWrapped) {
      const wrapped = function () {
        if (cpState.isCropping) {
          cpState.isCropping = false;
          try {
            const st = typeof state !== 'undefined' ? state : window.state;
            if (st?.cropImg && st?.corners && typeof window.warpPerspectivePreservingRatio === 'function') {
              const warped = window.warpPerspectivePreservingRatio(st.cropImg, st.corners);
              applyCardPrintCropCanvas(warped, st.corners.map((p) => ({ ...p })));
            }
          } catch (e) {
            console.error(e);
          }
          if (typeof window.closeCropModal === 'function') window.closeCropModal();
          return;
        }
        return origApply.apply(this, arguments);
      };
      wrapped._cpWrapped = true;
      window.applyCrop = wrapped;
    }
    const origClose = window.closeCropModal;
    if (typeof origClose === 'function' && !origClose._cpWrapped) {
      const wrappedClose = function () {
        cpState.isCropping = false;
        return origClose.apply(this, arguments);
      };
      wrappedClose._cpWrapped = true;
      window.closeCropModal = wrappedClose;
    }
  }, 300);

  // ---------------- CONTROLS & SLOT MANAGEMENT ----------------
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
    if (!src.cardCanvas) return uiToast('Upload Card 1 first');
    for (let i = 1; i < cpState.cardCount; i++) {
      const dst = cpState.slots[i];
      dst.fileName = src.fileName;
      dst.fileType = src.fileType;
      dst.pdfDoc = src.pdfDoc;
      dst.pageNum = src.pageNum;
      dst.numPages = src.numPages;
      dst.pageCanvas = src.pageCanvas;
      dst.cardCanvas = src.cardCanvas;
      dst.corners = src.corners ? src.corners.map((p) => ({ ...p })) : null;
      dst.wMm = src.wMm;
      dst.hMm = src.hMm;
      dst.insideZoom = src.insideZoom;
      dst.insidePanX = src.insidePanX;
      dst.insidePanY = src.insidePanY;
    }
    autoArrangeCpCards();
    syncCardPrintSlotUI();
    renderCardPrintA4();
    uiToast('Card 1 copied to all slots!');
  }

  function autoArrangeCpCards() {
    const leftMm = Number(document.getElementById('cpLeftMarginSlider')?.value) || 10;
    const topMm = Number(document.getElementById('cpTopMarginSlider')?.value) || 14;
    const gapMm = Number(document.getElementById('cpGapSlider')?.value) || 10;

    let y = topMm;
    for (let i = 0; i < cpState.cardCount; i++) {
      const s = cpState.slots[i];
      s.xMm = leftMm;
      s.yMm = y;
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
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  function setCpCardMode(mode, btn) {
    cpState.cardMode = mode === 'single' ? 'single' : 'joint';
    document.querySelectorAll('#cpModeGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');

    const wMm = cpState.cardMode === 'single' ? CARD_W_SINGLE_MM : CARD_W_JOINT_MM;
    cpState.slots.forEach((s) => {
      s.wMm = wMm;
      s.hMm = CARD_H_MM;
    });
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  function resetCpCardSize() {
    const s = curSlot();
    s.wMm = cpState.cardMode === 'single' ? CARD_W_SINGLE_MM : CARD_W_JOINT_MM;
    s.hMm = CARD_H_MM;
    s.xMm = 10;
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
    s.xMm = leftVal;
    s.yMm = topVal;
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
    s.insideZoom = 1;
    s.insidePanX = 0;
    s.insidePanY = 0;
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

    if (hdrEl) {
      hdrEl.innerText =
        cpState.cardCount > 1
          ? `CARD ${cpState.activeSlot + 1} (${cpState.cardMode === 'single' ? 'SINGLE' : 'JOINT FRONT + BACK'})`
          : `EXTRACTED BOTTOM CARD (${cpState.cardMode === 'single' ? 'SINGLE' : 'JOINT FRONT + BACK'})`;
    }

    if (s.cardCanvas) {
      if (clearBtn) clearBtn.style.display = 'inline-block';
      if (metaCard) metaCard.classList.add('show');
      if (fName) fName.innerText = s.fileName || 'aadhaar.pdf';
      if (fSub) fSub.innerText = `${(s.fileType || 'img').toUpperCase()} • Ready • 300 DPI`;
      if (statusEl) {
        statusEl.innerText = 'Ready';
        statusEl.style.color = '#10b981';
      }
      if (prevEl) {
        prevEl.innerHTML = `<img src="${s.cardCanvas.toDataURL('image/jpeg', 0.85)}" alt="Card" style="max-width:100%;max-height:100%;object-fit:contain;" />`;
      }
      if (pageWrap && pageSel) {
        if (s.fileType === 'pdf' && s.numPages > 1) {
          pageWrap.style.display = 'flex';
          pageSel.innerHTML = '';
          for (let p = 1; p <= s.numPages; p++) {
            const opt = document.createElement('option');
            opt.value = p;
            opt.textContent = p;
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
      if (statusEl) {
        statusEl.innerText = 'Empty';
        statusEl.style.color = '';
      }
      if (prevEl) prevEl.innerHTML = 'No Card Loaded';
      if (pageWrap) pageWrap.style.display = 'none';
    }

    syncSlidersToActiveSlot();
    syncInsideZoomUI();
  }

  // ---------------- A4 RENDERING (PREVIEW + 300 DPI EXPORT) ----------------
  function drawCardPrintSheet(canvas, isExport = false) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    const pxPerMm = W / A4_W_MM;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    const borderOn = document.getElementById('cpBorderCheck')?.checked !== false;
    const borderPxBase = Number(document.getElementById('cpBorderWidthSlider')?.value) || 3;
    const borderStrokeW = borderPxBase * (W / 840);

    for (let i = 0; i < cpState.cardCount; i++) {
      const s = cpState.slots[i];
      const x = s.xMm * pxPerMm;
      const y = s.yMm * pxPerMm;
      const w = s.wMm * pxPerMm;
      const h = s.hMm * pxPerMm;

      if (s.cardCanvas) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x, y, w, h);

        const dw = w * s.insideZoom;
        const dh = h * s.insideZoom;
        const dx = x + (w - dw) / 2 + s.insidePanX * pxPerMm;
        const dy = y + (h - dh) / 2 + s.insidePanY * pxPerMm;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.cardCanvas, dx, dy, dw, dh);
        ctx.restore();

        if (borderOn) {
          ctx.strokeStyle = cpState.borderColor || '#000000';
          ctx.lineWidth = borderStrokeW;
          ctx.strokeRect(x, y, w, h);
        }
      } else if (!isExport) {
        ctx.save();
        ctx.strokeStyle = i === cpState.activeSlot ? '#6366f1' : '#94a3b8';
        ctx.setLineDash([6, 5]);
        ctx.lineWidth = 1.5;
        ctx.strokeRect(x, y, w, h);
        if (cpState.cardMode === 'joint') {
          ctx.beginPath();
          ctx.moveTo(x + w / 2, y);
          ctx.lineTo(x + w / 2, y + h);
          ctx.stroke();
        }
        ctx.fillStyle = '#64748b';
        ctx.font = `bold ${Math.round(13 * (W / 840))}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`CARD ${i + 1} (${(s.wMm / 10).toFixed(2)}×${(s.hMm / 10).toFixed(2)} cm)`, x + w / 2, y + h / 2);
        ctx.restore();
      }

      // Draw interactive handles on active slot in preview
      if (!isExport && i === cpState.activeSlot && cpState.interactMode === 'box') {
        ctx.save();
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);

        const handles = [
          [x, y], [x + w, y], [x + w, y + h], [x, y + h],
          [x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]
        ];
        handles.forEach(([hx, hy], hi) => {
          ctx.beginPath();
          ctx.arc(hx, hy, hi < 4 ? 6.5 : 5, 0, Math.PI * 2);
          ctx.fillStyle = hi < 4 ? '#8b5cf6' : '#10b981';
          ctx.fill();
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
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
    hi.width = 2480;
    hi.height = 3508;
    drawCardPrintSheet(hi, true);
    return hi;
  }

  function hasAnyCardLoaded() {
    for (let i = 0; i < cpState.cardCount; i++) {
      if (cpState.slots[i].cardCanvas) return true;
    }
    return false;
  }

  function countLoadedCards() {
    let n = 0;
    for (let i = 0; i < cpState.cardCount; i++) {
      if (cpState.slots[i].cardCanvas) n++;
    }
    return n;
  }

  // ---------------- EXPORT ACTIONS ----------------
  function printCardPrintA4() {
    if (!hasAnyCardLoaded()) return alert('Please upload an e-Aadhaar PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    const data = hi.toDataURL('image/jpeg', 0.96);
    hi.width = 0; hi.height = 0;
    window.trackToolUsage?.('card_print', countLoadedCards());
    if (typeof window.triggerPrint === 'function') window.triggerPrint([data]);
    else window.print();
  }

  function downloadCardPrintJPG() {
    if (!hasAnyCardLoaded()) return alert('Please upload an e-Aadhaar PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    const a = document.createElement('a');
    a.download = `Card-Print-A4-${Date.now()}.jpg`;
    a.href = hi.toDataURL('image/jpeg', 0.96);
    hi.width = 0; hi.height = 0;
    a.click();
    window.trackToolUsage?.('card_print', countLoadedCards());
    uiToast('300 DPI JPG downloaded!');
  }

  async function downloadCardPrintPDF() {
    if (!hasAnyCardLoaded()) return alert('Please upload an e-Aadhaar PDF or Image first.');
    try {
      await ensureJsPdf();
      const { jsPDF } = window.jspdf;
      const hi = createCardPrintExportCanvas();
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
      pdf.addImage(hi.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297);
      hi.width = 0; hi.height = 0;
      pdf.save(`Card-Print-A4-${Date.now()}.pdf`);
      window.trackToolUsage?.('card_print', countLoadedCards());
      uiToast('PDF saved!');
    } catch (e) {
      alert('PDF library failed to load. Use Print -> Save as PDF.');
    }
  }

  function addCardPrintToMultiPage() {
    if (!hasAnyCardLoaded()) return alert('Please upload an e-Aadhaar PDF or Image first.');
    const hi = createCardPrintExportCanvas();
    if (typeof window.addSheetCanvasToMultiPage === 'function') {
      window.addSheetCanvasToMultiPage(hi, 'CardPrint');
    }
    hi.width = 0; hi.height = 0;
  }

  // ---------------- POINTER DRAG & RESIZE ON A4 PREVIEW ----------------
  function initPreviewPointerControls() {
    const canvas = document.getElementById('cpA4PreviewCanvas');
    if (!canvas) return;

    function getMmPos(e) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - rect.left) / rect.width) * A4_W_MM,
        y: ((e.clientY - rect.top) / rect.height) * A4_H_MM
      };
    }

    canvas.style.touchAction = 'none';

    canvas.addEventListener('pointerdown', (e) => {
      if (cpState.interactMode === 'none') return;
      const pt = getMmPos(e);

      // Check handles on active slot first (in box mode)
      if (cpState.interactMode === 'box') {
        const s = curSlot();
        const handles = [
          { type: 'tl', x: s.xMm, y: s.yMm },
          { type: 'tr', x: s.xMm + s.wMm, y: s.yMm },
          { type: 'br', x: s.xMm + s.wMm, y: s.yMm + s.hMm },
          { type: 'bl', x: s.xMm, y: s.yMm + s.hMm },
          { type: 't', x: s.xMm + s.wMm / 2, y: s.yMm },
          { type: 'r', x: s.xMm + s.wMm, y: s.yMm + s.hMm / 2 },
          { type: 'b', x: s.xMm + s.wMm / 2, y: s.yMm + s.hMm },
          { type: 'l', x: s.xMm, y: s.yMm + s.hMm / 2 }
        ];
        for (const h of handles) {
          if (Math.hypot(pt.x - h.x, pt.y - h.y) <= 7) {
            cpState.drag = {
              mode: h.type,
              startX: pt.x,
              startY: pt.y,
              orig: { xMm: s.xMm, yMm: s.yMm, wMm: s.wMm, hMm: s.hMm }
            };
            canvas.setPointerCapture(e.pointerId);
            return;
          }
        }
      }

      // Otherwise check click inside any visible card slot
      for (let i = 0; i < cpState.cardCount; i++) {
        const s = cpState.slots[i];
        if (pt.x >= s.xMm && pt.x <= s.xMm + s.wMm && pt.y >= s.yMm && pt.y <= s.yMm + s.hMm) {
          cpState.activeSlot = i;
          syncCardPrintSlotUI();
          cpState.drag = {
            mode: cpState.interactMode === 'inside' ? 'pan' : 'move',
            startX: pt.x,
            startY: pt.y,
            orig: { xMm: s.xMm, yMm: s.yMm, panX: s.insidePanX, panY: s.insidePanY }
          };
          canvas.setPointerCapture(e.pointerId);
          renderCardPrintA4();
          return;
        }
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!cpState.drag) return;
      const pt = getMmPos(e);
      const dx = pt.x - cpState.drag.startX;
      const dy = pt.y - cpState.drag.startY;
      const s = curSlot();
      const o = cpState.drag.orig;
      const m = cpState.drag.mode;

      if (m === 'move') {
        s.xMm = Math.max(0, Math.min(A4_W_MM - s.wMm, o.xMm + dx));
        s.yMm = Math.max(0, Math.min(A4_H_MM - s.hMm, o.yMm + dy));
      } else if (m === 'pan') {
        s.insidePanX = o.panX + dx;
        s.insidePanY = o.panY + dy;
      } else {
        const lock = document.getElementById('cpLockAspectCheck')?.checked;
        const aspect = o.wMm / Math.max(1, o.hMm);
        let nx = o.xMm, ny = o.yMm, nw = o.wMm, nh = o.hMm;

        if (m.includes('r')) nw = Math.max(30, o.wMm + dx);
        if (m.includes('l')) { nw = Math.max(30, o.wMm - dx); nx = o.xMm + (o.wMm - nw); }
        if (m.includes('b')) nh = Math.max(20, o.hMm + dy);
        if (m.includes('t')) { nh = Math.max(20, o.hMm - dy); ny = o.yMm + (o.hMm - nh); }

        if (lock && m.length === 2) {
          nh = nw / aspect;
          if (m.includes('t')) ny = o.yMm + (o.hMm - nh);
        }

        s.xMm = Math.max(0, nx);
        s.yMm = Math.max(0, ny);
        s.wMm = Math.min(A4_W_MM - s.xMm, nw);
        s.hMm = Math.min(A4_H_MM - s.yMm, nh);
      }

      syncSlidersToActiveSlot();
      renderCardPrintA4();
    });

    canvas.addEventListener('pointerup', () => { cpState.drag = null; });
    canvas.addEventListener('pointercancel', () => { cpState.drag = null; });
  }

  // ---------------- FILE INPUT & DRAG-DROP BINDINGS ----------------
  function initEvents() {
    const fileInput = document.getElementById('cpFileInput');
    const dropZone = document.getElementById('cpDropZone');

    if (fileInput) {
      fileInput.addEventListener('change', (e) => {
        if (e.target.files?.[0]) {
          handleCardPrintFile(e.target.files[0]);
          fileInput.value = '';
        }
      });
    }

    if (dropZone) {
      dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('dragover');
      });
      dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
      dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('dragover');
        if (e.dataTransfer?.files?.[0]) handleCardPrintFile(e.dataTransfer.files[0]);
      });
    }

    initPreviewPointerControls();
    syncCardPrintSlotUI();
    renderCardPrintA4();
  }

  // Expose ALL functions globally for inline HTML handlers & chatbot
  Object.assign(window, {
    handleCardPrintFile,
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
