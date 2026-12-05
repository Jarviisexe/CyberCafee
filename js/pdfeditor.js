(function () {
  const pe = {
    sourceType: null, // 'pdf' | 'image'
    fileName: "document",
    pdfDoc: null,
    numPages: 0,
    currentPage: 1,
    pageCache: {}, // pageNum -> { baseCanvas, textItems, widthMm, heightMm }
    editsByPage: {}, // pageNum -> [editObj, ...]
    selectedId: null,
    mode: "detect", // 'detect' | 'replace' | 'add' | 'preview'
    zoom: 1,
    hoverPdfIdx: -1,
    dragState: null, // { type: 'create'|'move'|'resize', ... }
    undoStack: [],
    pendingPwdBuf: null,
    pendingPwdName: ""
  };

  function loadScriptOnce(src, checkFn) {
    return new Promise((resolve, reject) => {
      if (checkFn()) return resolve();
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener("load", () => resolve());
        existing.addEventListener("error", reject);
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.onload = () => resolve();
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  async function ensurePdfJs() {
    await loadScriptOnce(
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
      () => Boolean(window.pdfjsLib)
    );
    if (window.pdfjsLib && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
      pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }
  }

  async function ensureJsPdf() {
    await loadScriptOnce(
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
      () => Boolean(window.jspdf?.jsPDF)
    );
  }

  const canvas = document.getElementById("peCanvas");
  const ctx = canvas ? canvas.getContext("2d") : null;
  const dropZone = document.getElementById("peDropZone");
  const fileInput = document.getElementById("peFileInput");

  if (!canvas || !ctx) return;

  dropZone.addEventListener("click", () => fileInput.click());
  dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer?.files?.[0]) handlePeUpload(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) {
      handlePeUpload(e.target.files[0]);
      fileInput.value = "";
    }
  });

  function getEdits() {
    if (!pe.editsByPage[pe.currentPage]) pe.editsByPage[pe.currentPage] = [];
    return pe.editsByPage[pe.currentPage];
  }

  function getSelected() {
    return getEdits().find((e) => e.id === pe.selectedId) || null;
  }

  function pushUndo() {
    pe.undoStack.push({
      page: pe.currentPage,
      snapshot: JSON.stringify(getEdits())
    });
    if (pe.undoStack.length > 35) pe.undoStack.shift();
  }

  function rgbToHex(r, g, b) {
    const to2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
    return `#${to2(r)}${to2(g)}${to2(b)}`;
  }

  // Sample exact surrounding paper colors (top & bottom gradient) + ink color inside box
  function sampleRegionColors(baseCanvas, x, y, w, h) {
    const bctx = baseCanvas.getContext("2d", { willReadFrequently: true });
    const cw = baseCanvas.width, ch = baseCanvas.height;
    const pad = 4;
    const rx = Math.max(0, Math.floor(x - pad));
    const ry = Math.max(0, Math.floor(y - pad));
    const rw = Math.min(cw - rx, Math.ceil(w + pad * 2));
    const rh = Math.min(ch - ry, Math.ceil(h + pad * 2));
    if (rw < 4 || rh < 4) {
      return { bgTop: "#ffffff", bgBot: "#ffffff", bgMid: "#ffffff", ink: "#1a1a1a" };
    }

    const img = bctx.getImageData(rx, ry, rw, rh).data;
    const topSamples = [], botSamples = [], allBorder = [];

    const readPx = (lx, ly) => {
      const i = (ly * rw + lx) * 4;
      return [img[i], img[i + 1], img[i + 2]];
    };

    for (let lx = 0; lx < rw; lx++) {
      const t1 = readPx(lx, 0);
      const t2 = readPx(lx, Math.min(1, rh - 1));
      const b1 = readPx(lx, rh - 1);
      const b2 = readPx(lx, Math.max(0, rh - 2));
      topSamples.push(t1, t2);
      botSamples.push(b1, b2);
      allBorder.push(t1, b1);
    }
    for (let ly = 0; ly < rh; ly++) {
      allBorder.push(readPx(0, ly), readPx(rw - 1, ly));
    }

    const medianColor = (arr) => {
      if (!arr.length) return [255, 255, 255];
      const rs = arr.map((p) => p[0]).sort((a, b) => a - b);
      const gs = arr.map((p) => p[1]).sort((a, b) => a - b);
      const bs = arr.map((p) => p[2]).sort((a, b) => a - b);
      const mid = arr.length >> 1;
      return [rs[mid], gs[mid], bs[mid]];
    };

    const topC = medianColor(topSamples);
    const botC = medianColor(botSamples);
    const midC = medianColor(allBorder);

    // Find ink color: pixels inside box with highest contrast distance from border median
    const inner = [];
    const step = Math.max(1, Math.floor(Math.min(rw, rh) / 28));
    for (let ly = pad; ly < rh - pad; ly += step) {
      for (let lx = pad; lx < rw - pad; lx += step) {
        const p = readPx(lx, ly);
        const dist = Math.abs(p[0] - midC[0]) + Math.abs(p[1] - midC[1]) + Math.abs(p[2] - midC[2]);
        if (dist > 65) inner.push({ p, dist });
      }
    }

    let inkC = [24, 24, 24];
    if (inner.length >= 3) {
      inner.sort((a, b) => b.dist - a.dist);
      const topInk = inner.slice(0, Math.max(3, Math.floor(inner.length * 0.3))).map((o) => o.p);
      inkC = medianColor(topInk);
    }

    return {
      bgTop: rgbToHex(topC[0], topC[1], topC[2]),
      bgBot: rgbToHex(botC[0], botC[1], botC[2]),
      bgMid: rgbToHex(midC[0], midC[1], midC[2]),
      ink: rgbToHex(inkC[0], inkC[1], inkC[2])
    };
  }

  // ---------------- FILE UPLOAD + PASSWORD PDF UNLOCK ----------------
  async function handlePeUpload(file) {
    const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    const isImg = file.type.startsWith("image/");
    if (!isPdf && !isImg) {
      alert("Please upload a PDF, JPG, or PNG file.");
      return;
    }

    pe.fileName = file.name.replace(/\.[^/.]+$/, "") || "document";
    pe.pageCache = {};
    pe.editsByPage = {};
    pe.selectedId = null;
    pe.undoStack = [];
    pe.currentPage = 1;

    if (isPdf) {
      window.setProgress?.(true, "Loading PDF...", 25);
      try {
        await ensurePdfJs();
        const buf = await file.arrayBuffer();
        await openPdfBuffer(buf, "", file.name);
      } catch (err) {
        window.setProgress?.(false);
        alert("Unable to load PDF: " + (err.message || "Invalid file"));
      }
    } else {
      window.setProgress?.(true, "Loading Image...", 40);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const maxDim = 2400;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          const r = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const base = document.createElement("canvas");
        base.width = w; base.height = h;
        base.getContext("2d").drawImage(img, 0, 0, w, h);

        const pxToMm = 210 / Math.max(w, h);
        pe.sourceType = "image";
        pe.pdfDoc = null;
        pe.numPages = 1;
        pe.currentPage = 1;
        pe.pageCache[1] = {
          baseCanvas: base,
          textItems: [],
          widthMm: w * pxToMm,
          heightMm: h * pxToMm
        };

        // For JPG/PNG, default to Replace Area mode automatically
        window.setPeMode("replace");
        updateFileMetaUI(file.name, `${w} × ${h} px • Image`);
        renderEditorCanvas();
        window.setProgress?.(false);
        window.showToast?.("Image loaded! Drag over any text to edit.");
      };
      img.onerror = () => {
        window.setProgress?.(false);
        alert("Could not load image.");
      };
      img.src = url;
    }
  }

  async function openPdfBuffer(buf, password, displayName) {
    try {
      const task = pdfjsLib.getDocument({ data: buf.slice(0), password: password || undefined });
      const pdfDoc = await task.promise;

      pe.pendingPwdBuf = null;
      document.getElementById("pePwdModal")?.classList.remove("open");

      pe.sourceType = "pdf";
      pe.pdfDoc = pdfDoc;
      pe.numPages = pdfDoc.numPages;
      pe.currentPage = 1;

      await loadPdfPage(1);
      window.setPeMode(pe.pageCache[1].textItems.length > 0 ? "detect" : "replace");
      updateFileMetaUI(displayName, `PDF • ${pdfDoc.numPages} Page(s) • HD`);
      renderEditorCanvas();
      window.setProgress?.(false);
      window.showToast?.(
        pe.pageCache[1].textItems.length > 0
          ? "PDF loaded! Click any text directly to edit."
          : "Scanned PDF loaded! Drag over any text to replace."
      );
    } catch (err) {
      window.setProgress?.(false);
      if (err && (err.name === "PasswordException" || String(err.message || "").toLowerCase().includes("password"))) {
        pe.pendingPwdBuf = buf;
        pe.pendingPwdName = displayName;
        const errEl = document.getElementById("pePwdError");
        if (errEl) errEl.textContent = password ? "Incorrect password. Please try again." : "";
        document.getElementById("pePwdInput").value = "";
        document.getElementById("pePwdModal").classList.add("open");
        setTimeout(() => document.getElementById("pePwdInput")?.focus(), 60);
      } else {
        alert("Failed to open PDF: " + (err?.message || "Corrupted file"));
      }
    }
  }

  window.submitPePassword = async () => {
    const pwd = document.getElementById("pePwdInput").value;
    if (!pwd || !pe.pendingPwdBuf) return;
    window.setProgress?.(true, "Unlocking PDF...", 40);
    await openPdfBuffer(pe.pendingPwdBuf, pwd, pe.pendingPwdName);
  };

  window.cancelPePassword = () => {
    pe.pendingPwdBuf = null;
    document.getElementById("pePwdModal")?.classList.remove("open");
  };

  window.togglePePwdEye = () => {
    const inp = document.getElementById("pePwdInput");
    if (inp) inp.type = inp.type === "password" ? "text" : "password";
  };

  async function loadPdfPage(pageNum) {
    if (pe.pageCache[pageNum]) return pe.pageCache[pageNum];
    const page = await pe.pdfDoc.getPage(pageNum);
    const vp1 = page.getViewport({ scale: 1.0 });
    const renderScale = Math.min(3.0, Math.max(2.2, 2200 / Math.max(vp1.width, vp1.height)));
    const vp = page.getViewport({ scale: renderScale });

    const base = document.createElement("canvas");
    base.width = Math.round(vp.width);
    base.height = Math.round(vp.height);
    const bctx = base.getContext("2d");
    bctx.fillStyle = "#ffffff";
    bctx.fillRect(0, 0, base.width, base.height);
    await page.render({ canvasContext: bctx, viewport: vp }).promise;

    // Extract selectable text items with exact canvas coordinates
    const textItems = [];
    try {
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!item.str || !item.str.trim()) continue;
        const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
        const fontSize = Math.max(8, Math.hypot(tx[2], tx[3]));
        const w = Math.max(fontSize * 0.6, item.width * renderScale);
        const h = fontSize * 1.18;
        const x = tx[4];
        const y = tx[5] - fontSize * 0.92;
        const fontName = String(item.fontName || "").toLowerCase();
        textItems.push({
          str: item.str,
          x,
          y,
          w,
          h,
          fontSize,
          isBold: /bold|black|heavy|demi|semibold/.test(fontName),
          isItalic: /italic|oblique/.test(fontName),
          isSerif: /times|serif|georgia|garamond|cambria/.test(fontName),
          isMono: /courier|mono|consolas/.test(fontName)
        });
      }
    } catch {}

    pe.pageCache[pageNum] = {
      baseCanvas: base,
      textItems,
      widthMm: vp1.width * 0.352778,
      heightMm: vp1.height * 0.352778
    };
    return pe.pageCache[pageNum];
  }

  function updateFileMetaUI(name, sub) {
    document.getElementById("peFileMeta").classList.add("show");
    document.getElementById("peFileName").textContent = name;
    document.getElementById("peFileSub").textContent = sub;
    document.getElementById("peClearBtn").style.display = "inline-block";
    document.getElementById("peEmptyState").style.display = "none";
    document.getElementById("peCanvasWrap").style.display = "inline-block";
    document.getElementById("peExportPdfBtn").disabled = false;
    document.getElementById("peExportJpgBtn").disabled = false;
    document.getElementById("pePrintBtn").disabled = false;

    const nav = document.getElementById("pePageNav");
    if (pe.numPages > 1) {
      nav.style.display = "flex";
      document.getElementById("pePageLabel").textContent = `Page ${pe.currentPage} / ${pe.numPages}`;
    } else {
      nav.style.display = "none";
    }
    syncInspectorUI();
  }

  window.peChangePage = async (delta) => {
    if (!pe.pdfDoc || pe.numPages <= 1) return;
    const target = Math.max(1, Math.min(pe.numPages, pe.currentPage + delta));
    if (target === pe.currentPage) return;
    window.setProgress?.(true, `Loading Page ${target}...`, 50);
    pe.currentPage = target;
    pe.selectedId = null;
    await loadPdfPage(target);
    document.getElementById("pePageLabel").textContent = `Page ${pe.currentPage} / ${pe.numPages}`;
    syncInspectorUI();
    renderEditorCanvas();
    window.setProgress?.(false);
  };

  window.setPeMode = (mode) => {
    pe.mode = mode;
    document.querySelectorAll("#peModeGroup .pill-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.pemode === mode);
    });
    canvas.style.cursor =
      mode === "detect" ? "pointer" :
      mode === "replace" ? "crosshair" :
      mode === "add" ? "text" : "default";
    renderEditorCanvas();
  };

  window.onPeZoomChange = (val) => {
    pe.zoom = Number(val) / 100;
    document.getElementById("peZoomVal").textContent = `${val}%`;
    applyCanvasDisplayZoom();
  };

  function applyCanvasDisplayZoom() {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry) return;
    const stageW = Math.max(300, document.getElementById("peStage").clientWidth - 28);
    const fitW = Math.min(stageW, 780);
    const dispW = Math.round(fitW * pe.zoom);
    canvas.style.width = `${dispW}px`;
    canvas.style.height = "auto";
  }

  // ---------------- RENDERING (SEAMLESS PATCH + HINDI/ENGLISH TEXT) ----------------
  function drawPageWithEdits(targetCtx, baseCanvas, edits, showGuides) {
    targetCtx.clearRect(0, 0, baseCanvas.width, baseCanvas.height);
    targetCtx.drawImage(baseCanvas, 0, 0);

    // Optional hover highlights for selectable PDF text
    if (showGuides && pe.mode === "detect") {
      const items = pe.pageCache[pe.currentPage]?.textItems || [];
      items.forEach((it, idx) => {
        targetCtx.save();
        if (idx === pe.hoverPdfIdx) {
          targetCtx.fillStyle = "rgba(56, 189, 248, 0.22)";
          targetCtx.strokeStyle = "#38bdf8";
          targetCtx.lineWidth = Math.max(1.5, baseCanvas.width / 700);
          targetCtx.fillRect(it.x - 2, it.y - 2, it.w + 4, it.h + 4);
          targetCtx.strokeRect(it.x - 2, it.y - 2, it.w + 4, it.h + 4);
        } else {
          targetCtx.strokeStyle = "rgba(56, 189, 248, 0.24)";
          targetCtx.lineWidth = 1;
          targetCtx.strokeRect(it.x, it.y, it.w, it.h);
        }
        targetCtx.restore();
      });
    }

    // Draw all text edit layers seamlessly
    for (const ed of edits) {
      targetCtx.save();

      // 1. Background cover patch (auto seamless vertical gradient + optional soft edge feather)
      if (ed.bgMode !== "transparent") {
        const pad = Math.max(1.5, ed.fontSize * 0.08);
        const px = ed.x - pad;
        const py = ed.y - pad;
        const pw = ed.w + pad * 2;
        const ph = ed.h + pad * 2;

        if (ed.feather > 0) {
          targetCtx.filter = `blur(${ed.feather}px)`;
        }
        if (ed.bgMode === "auto") {
          const grad = targetCtx.createLinearGradient(px, py, px, py + ph);
          grad.addColorStop(0, ed.bgTopColor || ed.bgColor || "#ffffff");
          grad.addColorStop(1, ed.bgBotColor || ed.bgColor || "#ffffff");
          targetCtx.fillStyle = grad;
        } else {
          targetCtx.fillStyle = ed.bgColor || "#ffffff";
        }
        targetCtx.fillRect(px, py, pw, ph);
        targetCtx.filter = "none";
      }

      // 2. Crisp Hindi + English Text Rendering
      const weight = ed.bold ? "700 " : "400 ";
      const style = ed.italic ? "italic " : "";
      const fallback = '"Noto Sans Devanagari", "Segoe UI", Arial, sans-serif';
      targetCtx.font = `${style}${weight}${ed.fontSize}px ${ed.fontFamily}, ${fallback}`;
      targetCtx.fillStyle = ed.textColor || "#1a1a1a";
      targetCtx.globalAlpha = Math.max(0.2, Math.min(1, Number(ed.opacity ?? 0.96)));
      targetCtx.textBaseline = "top";

      const lines = (ed.text || "").split("\n");
      const lh = ed.fontSize * (Number(ed.lineHeight) || 1.2);
      const spacing = Number(ed.letterSpacing) || 0;

      lines.forEach((line, li) => {
        const ty = ed.y + li * lh + ed.fontSize * 0.08;
        let tx = ed.x;

        if (ed.align === "center") {
          targetCtx.textAlign = "center";
          tx = ed.x + ed.w / 2;
        } else if (ed.align === "right") {
          targetCtx.textAlign = "right";
          tx = ed.x + ed.w;
        } else {
          targetCtx.textAlign = "left";
        }

        if (spacing === 0 || /[\u0900-\u097F]/.test(line)) {
          // Always render Devanagari as intact string so Hindi matras & conjuncts stay 100% perfect!
          targetCtx.fillText(line, tx, ty);
        } else {
          targetCtx.textAlign = "left";
          let cx = ed.x;
          if (ed.align === "center" || ed.align === "right") {
            const totalW = targetCtx.measureText(line).width + spacing * Math.max(0, line.length - 1);
            cx = ed.align === "center" ? ed.x + (ed.w - totalW) / 2 : ed.x + ed.w - totalW;
          }
          for (const ch of line) {
            targetCtx.fillText(ch, cx, ty);
            cx += targetCtx.measureText(ch).width + spacing;
          }
        }
      });

      targetCtx.restore();

      // 3. Selection box & resize handle (hidden in Clean Preview & Exports)
      if (showGuides && pe.mode !== "preview") {
        const isSel = ed.id === pe.selectedId;
        targetCtx.save();
        targetCtx.strokeStyle = isSel ? "#a855f7" : "rgba(168, 85, 247, 0.45)";
        targetCtx.lineWidth = isSel ? Math.max(2, baseCanvas.width / 550) : 1;
        if (!isSel) targetCtx.setLineDash([5, 4]);
        targetCtx.strokeRect(ed.x - 2, ed.y - 2, ed.w + 4, ed.h + 4);
        if (isSel) {
          const hs = Math.max(10, baseCanvas.width / 110);
          targetCtx.fillStyle = "#a855f7";
          targetCtx.fillRect(ed.x + ed.w - hs / 2, ed.y + ed.h - hs / 2, hs, hs);
          targetCtx.strokeStyle = "#ffffff";
          targetCtx.lineWidth = 2;
          targetCtx.strokeRect(ed.x + ed.w - hs / 2, ed.y + ed.h - hs / 2, hs, hs);
        }
        targetCtx.restore();
      }
    }

    // Active drag-to-replace box preview
    if (showGuides && pe.dragState && pe.dragState.type === "create") {
      const { x, y, w, h } = pe.dragState.rect;
      targetCtx.save();
      targetCtx.fillStyle = "rgba(59, 130, 246, 0.2)";
      targetCtx.strokeStyle = "#3b82f6";
      targetCtx.lineWidth = Math.max(2, baseCanvas.width / 550);
      targetCtx.setLineDash([6, 4]);
      targetCtx.fillRect(x, y, w, h);
      targetCtx.strokeRect(x, y, w, h);
      targetCtx.restore();
    }
  }

  function renderEditorCanvas() {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry) return;
    canvas.width = entry.baseCanvas.width;
    canvas.height = entry.baseCanvas.height;
    drawPageWithEdits(ctx, entry.baseCanvas, getEdits(), true);
    applyCanvasDisplayZoom();
  }

  // ---------------- POINTER INTERACTION (CLICK, DRAG, RESIZE) ----------------
  function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height
    };
  }

  canvas.addEventListener("pointerdown", (e) => {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry || pe.mode === "preview") return;
    const pos = getCanvasPos(e);
    const edits = getEdits();
    const hs = Math.max(18, canvas.width / 70);

    // 1. Check resize handle of currently selected edit box
    const sel = getSelected();
    if (sel && Math.hypot(pos.x - (sel.x + sel.w), pos.y - (sel.y + sel.h)) <= hs) {
      pushUndo();
      pe.dragState = { type: "resize", id: sel.id, startX: pos.x, startY: pos.y, origW: sel.w, origH: sel.h };
      canvas.setPointerCapture(e.pointerId);
      return;
    }

    // 2. Check clicking inside any existing edit box (select & drag)
    for (let i = edits.length - 1; i >= 0; i--) {
      const ed = edits[i];
      if (pos.x >= ed.x - 6 && pos.x <= ed.x + ed.w + 6 && pos.y >= ed.y - 6 && pos.y <= ed.y + ed.h + 6) {
        pe.selectedId = ed.id;
        syncInspectorUI();
        pushUndo();
        pe.dragState = { type: "move", id: ed.id, offsetX: pos.x - ed.x, offsetY: pos.y - ed.y };
        canvas.setPointerCapture(e.pointerId);
        renderEditorCanvas();
        return;
      }
    }

    // 3. Mode-specific creation
    if (pe.mode === "detect") {
      const items = entry.textItems || [];
      const hitIdx = items.findIndex(
        (it) => pos.x >= it.x - 4 && pos.x <= it.x + it.w + 4 && pos.y >= it.y - 4 && pos.y <= it.y + it.h + 4
      );
      if (hitIdx !== -1) {
        const it = items[hitIdx];
        const sampled = sampleRegionColors(entry.baseCanvas, it.x, it.y, it.w, it.h);
        const isHindi = /[\u0900-\u097F]/.test(it.str);
        const fontFamily = isHindi
          ? (it.isSerif ? '"Noto Serif Devanagari"' : '"Noto Sans Devanagari"')
          : it.isMono ? '"Courier New", monospace'
          : it.isSerif ? '"Times New Roman", Georgia, serif'
          : 'Arial, Helvetica, sans-serif';

        pushUndo();
        const newEdit = {
          id: "ed_" + Date.now() + Math.random(),
          x: it.x,
          y: it.y,
          w: it.w,
          h: it.h,
          text: it.str,
          fontFamily,
          fontSize: Math.round(it.fontSize * 10) / 10,
          bold: it.isBold,
          italic: it.isItalic,
          letterSpacing: 0,
          lineHeight: 1.18,
          align: "left",
          textColor: sampled.ink,
          bgMode: "auto",
          bgColor: sampled.bgMid,
          bgTopColor: sampled.bgTop,
          bgBotColor: sampled.bgBot,
          feather: 1.2,
          opacity: 0.96
        };
        edits.push(newEdit);
        pe.selectedId = newEdit.id;
        syncInspectorUI();
        renderEditorCanvas();
        document.getElementById("peTextInput")?.focus();
        document.getElementById("peTextInput")?.select();
        return;
      }
      // If user clicked blank area in detect mode, allow dragging a replace box too
      pe.dragState = { type: "create", startX: pos.x, startY: pos.y, rect: { x: pos.x, y: pos.y, w: 0, h: 0 } };
      canvas.setPointerCapture(e.pointerId);
    } else if (pe.mode === "replace") {
      pe.dragState = { type: "create", startX: pos.x, startY: pos.y, rect: { x: pos.x, y: pos.y, w: 0, h: 0 } };
      canvas.setPointerCapture(e.pointerId);
    } else if (pe.mode === "add") {
      const defSize = Math.max(18, Math.round(canvas.width * 0.022));
      const sampled = sampleRegionColors(entry.baseCanvas, pos.x, pos.y, defSize * 6, defSize * 1.4);
      pushUndo();
      const newEdit = {
        id: "ed_" + Date.now() + Math.random(),
        x: pos.x,
        y: pos.y,
        w: defSize * 8,
        h: defSize * 1.4,
        text: "New Text",
        fontFamily: 'Arial, Helvetica, sans-serif',
        fontSize: defSize,
        bold: false,
        italic: false,
        letterSpacing: 0,
        lineHeight: 1.2,
        align: "left",
        textColor: sampled.ink,
        bgMode: "transparent",
        bgColor: sampled.bgMid,
        bgTopColor: sampled.bgTop,
        bgBotColor: sampled.bgBot,
        feather: 0,
        opacity: 0.98
      };
      edits.push(newEdit);
      pe.selectedId = newEdit.id;
      syncInspectorUI();
      renderEditorCanvas();
      document.getElementById("peTextInput")?.focus();
      document.getElementById("peTextInput")?.select();
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry) return;
    const pos = getCanvasPos(e);

    if (pe.dragState) {
      if (pe.dragState.type === "move") {
        const ed = getSelected();
        if (ed) {
          ed.x = Math.max(0, Math.min(canvas.width - 10, pos.x - pe.dragState.offsetX));
          ed.y = Math.max(0, Math.min(canvas.height - 10, pos.y - pe.dragState.offsetY));
          renderEditorCanvas();
        }
      } else if (pe.dragState.type === "resize") {
        const ed = getSelected();
        if (ed) {
          ed.w = Math.max(20, pe.dragState.origW + (pos.x - pe.dragState.startX));
          ed.h = Math.max(14, pe.dragState.origH + (pos.y - pe.dragState.startY));
          renderEditorCanvas();
        }
      } else if (pe.dragState.type === "create") {
        const x = Math.min(pe.dragState.startX, pos.x);
        const y = Math.min(pe.dragState.startY, pos.y);
        const w = Math.abs(pos.x - pe.dragState.startX);
        const h = Math.abs(pos.y - pe.dragState.startY);
        pe.dragState.rect = { x, y, w, h };
        renderEditorCanvas();
      }
      return;
    }

    if (pe.mode === "detect" && entry.textItems?.length) {
      const idx = entry.textItems.findIndex(
        (it) => pos.x >= it.x - 4 && pos.x <= it.x + it.w + 4 && pos.y >= it.y - 4 && pos.y <= it.y + it.h + 4
      );
      if (idx !== pe.hoverPdfIdx) {
        pe.hoverPdfIdx = idx;
        renderEditorCanvas();
      }
    }
  });

  canvas.addEventListener("pointerup", () => {
    const entry = pe.pageCache[pe.currentPage];
    if (!pe.dragState || !entry) return;
    const st = pe.dragState;
    pe.dragState = null;

    if (st.type === "create" && st.rect.w >= 14 && st.rect.h >= 10) {
      const { x, y, w, h } = st.rect;
      const sampled = sampleRegionColors(entry.baseCanvas, x, y, w, h);
      const estSize = Math.max(10, Math.round(h * 0.78));
      pushUndo();
      const newEdit = {
        id: "ed_" + Date.now() + Math.random(),
        x, y, w, h,
        text: "Edited Text",
        fontFamily: 'Arial, Helvetica, sans-serif',
        fontSize: estSize,
        bold: false,
        italic: false,
        letterSpacing: 0,
        lineHeight: 1.18,
        align: "left",
        textColor: sampled.ink,
        bgMode: "auto",
        bgColor: sampled.bgMid,
        bgTopColor: sampled.bgTop,
        bgBotColor: sampled.bgBot,
        feather: 1.4,
        opacity: 0.96
      };
      getEdits().push(newEdit);
      pe.selectedId = newEdit.id;
      syncInspectorUI();
      renderEditorCanvas();
      document.getElementById("peTextInput")?.focus();
      document.getElementById("peTextInput")?.select();
    } else if (st.type === "move" || st.type === "resize") {
      // Re-sample background gradient at new position if bgMode === 'auto'
      const ed = getSelected();
      if (ed && ed.bgMode === "auto") {
        const s = sampleRegionColors(entry.baseCanvas, ed.x, ed.y, ed.w, ed.h);
        ed.bgTopColor = s.bgTop;
        ed.bgBotColor = s.bgBot;
        ed.bgColor = s.bgMid;
      }
      renderEditorCanvas();
    }
  });

  // Keyboard 1-pixel micro-alignment when editing
  window.addEventListener("keydown", (e) => {
    if (!document.getElementById("pdfEditorTab")?.classList.contains("active")) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    const ed = getSelected();
    if (!ed) return;
    const step = e.shiftKey ? 5 : 1;
    if (e.key === "ArrowUp") { e.preventDefault(); ed.y -= step; renderEditorCanvas(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); ed.y += step; renderEditorCanvas(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); ed.x -= step; renderEditorCanvas(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); ed.x += step; renderEditorCanvas(); }
    else if (e.key === "Delete" || e.key === "Backspace") { window.peDeleteSelected(); }
  });

  // ---------------- INSPECTOR BINDINGS ----------------
  function syncInspectorUI() {
    const ed = getSelected();
    const box = document.getElementById("peInspectorBox");
    const noSel = document.getElementById("peNoSelMsg");
    if (!ed) {
      box.style.display = "none";
      noSel.style.display = "block";
      return;
    }
    box.style.display = "block";
    noSel.style.display = "none";

    document.getElementById("peTextInput").value = ed.text;
    document.getElementById("peFontSelect").value = ed.fontFamily;
    document.getElementById("peSizeNum").value = ed.fontSize;
    document.getElementById("peSizeSlider").value = Math.min(120, Math.max(8, ed.fontSize));
    document.getElementById("peBoldBtn").classList.toggle("active", Boolean(ed.bold));
    document.getElementById("peItalicBtn").classList.toggle("active", Boolean(ed.italic));
    document.getElementById("peAlignSelect").value = ed.align || "left";
    document.getElementById("peSpacingSlider").value = ed.letterSpacing || 0;
    document.getElementById("peSpacingVal").textContent = `${ed.letterSpacing || 0}px`;
    document.getElementById("peTextColor").value = ed.textColor || "#1a1a1a";
    document.getElementById("peBgModeSelect").value = ed.bgMode || "auto";
    document.getElementById("peBgColor").value = ed.bgColor || "#ffffff";
    document.getElementById("peFeatherSlider").value = ed.feather ?? 1.2;
    document.getElementById("peOpacitySlider").value = Math.round((ed.opacity ?? 0.96) * 100);
    document.getElementById("peOpacityVal").textContent = `${Math.round((ed.opacity ?? 0.96) * 100)}%`;
  }

  window.peUpdateField = (key, val) => {
    const ed = getSelected();
    if (!ed) return;
    if (key === "text") {
      ed.text = val;
      // Auto-select Hindi Devanagari font if user types Hindi and font is plain Arial
      if (/[\u0900-\u097F]/.test(val) && ed.fontFamily.startsWith("Arial")) {
        ed.fontFamily = '"Noto Sans Devanagari"';
        document.getElementById("peFontSelect").value = ed.fontFamily;
      }
    } else if (key === "fontSize") {
      ed.fontSize = Math.max(6, Number(val) || 14);
      document.getElementById("peSizeNum").value = ed.fontSize;
      document.getElementById("peSizeSlider").value = Math.min(120, Math.max(8, ed.fontSize));
    } else if (key === "bold") {
      ed.bold = !ed.bold;
      document.getElementById("peBoldBtn").classList.toggle("active", ed.bold);
    } else if (key === "italic") {
      ed.italic = !ed.italic;
      document.getElementById("peItalicBtn").classList.toggle("active", ed.italic);
    } else if (key === "letterSpacing") {
      ed.letterSpacing = Number(val) || 0;
      document.getElementById("peSpacingVal").textContent = `${ed.letterSpacing}px`;
    } else if (key === "feather") {
      ed.feather = Number(val) || 0;
    } else if (key === "opacity") {
      ed.opacity = Math.max(0.2, Math.min(1, Number(val) / 100));
      document.getElementById("peOpacityVal").textContent = `${val}%`;
    } else {
      ed[key] = val;
    }
    renderEditorCanvas();
  };

  window.peReSampleColors = () => {
    const ed = getSelected();
    const entry = pe.pageCache[pe.currentPage];
    if (!ed || !entry) return;
    const s = sampleRegionColors(entry.baseCanvas, ed.x, ed.y, ed.w, ed.h);
    ed.textColor = s.ink;
    ed.bgColor = s.bgMid;
    ed.bgTopColor = s.bgTop;
    ed.bgBotColor = s.bgBot;
    ed.bgMode = "auto";
    syncInspectorUI();
    renderEditorCanvas();
    window.showToast?.("Background & ink colors matched automatically!");
  };

  window.peNudge = (dx, dy) => {
    const ed = getSelected();
    if (!ed) return;
    ed.x += dx;
    ed.y += dy;
    renderEditorCanvas();
  };

  window.peDuplicateSelected = () => {
    const ed = getSelected();
    if (!ed) return;
    pushUndo();
    const copy = { ...ed, id: "ed_" + Date.now() + Math.random(), x: ed.x + 12, y: ed.y + 18 };
    getEdits().push(copy);
    pe.selectedId = copy.id;
    syncInspectorUI();
    renderEditorCanvas();
  };

  window.peDeleteSelected = () => {
    const ed = getSelected();
    if (!ed) return;
    pushUndo();
    pe.editsByPage[pe.currentPage] = getEdits().filter((x) => x.id !== ed.id);
    pe.selectedId = null;
    syncInspectorUI();
    renderEditorCanvas();
  };

  window.peUndo = () => {
    if (!pe.undoStack.length) return;
    const last = pe.undoStack.pop();
    pe.editsByPage[last.page] = JSON.parse(last.snapshot);
    pe.selectedId = null;
    syncInspectorUI();
    renderEditorCanvas();
  };

  window.peClearFile = () => {
    pe.sourceType = null;
    pe.pdfDoc = null;
    pe.numPages = 0;
    pe.currentPage = 1;
    pe.pageCache = {};
    pe.editsByPage = {};
    pe.selectedId = null;
    pe.undoStack = [];
    document.getElementById("peFileMeta").classList.remove("show");
    document.getElementById("peClearBtn").style.display = "none";
    document.getElementById("pePageNav").style.display = "none";
    document.getElementById("peEmptyState").style.display = "block";
    document.getElementById("peCanvasWrap").style.display = "none";
    document.getElementById("peExportPdfBtn").disabled = true;
    document.getElementById("peExportJpgBtn").disabled = true;
    document.getElementById("pePrintBtn").disabled = true;
    syncInspectorUI();
  };

  // ---------------- HIGH-QUALITY EXPORTS (PDF / JPG / PRINT) ----------------
  function renderCleanPageCanvas(entry, pageNum) {
    const out = document.createElement("canvas");
    out.width = entry.baseCanvas.width;
    out.height = entry.baseCanvas.height;
    const octx = out.getContext("2d");
    drawPageWithEdits(octx, entry.baseCanvas, pe.editsByPage[pageNum] || [], false);
    return out;
  }

  window.peExportJPG = () => {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry) return;
    const clean = renderCleanPageCanvas(entry, pe.currentPage);
    const link = document.createElement("a");
    link.download = `${pe.fileName}-edited-p${pe.currentPage}.jpg`;
    link.href = clean.toDataURL("image/jpeg", 0.96);
    link.click();
    window.trackFeatureUsage?.("pdfeditor", "export_jpg", 0);
    window.showToast?.("High-quality JPG downloaded!");
  };

  window.peExportPDF = async () => {
    if (!pe.sourceType) return;
    window.setProgress?.(true, "Generating High-Quality PDF...", 15);
    try {
      await ensureJsPdf();
      const { jsPDF } = window.jspdf;
      let pdf = null;

      for (let p = 1; p <= pe.numPages; p++) {
        window.setProgress?.(true, `Rendering Page ${p} / ${pe.numPages}...`, Math.round((p / pe.numPages) * 90));
        const entry = pe.sourceType === "pdf" ? await loadPdfPage(p) : pe.pageCache[1];
        const clean = renderCleanPageCanvas(entry, p);
        const wMm = entry.widthMm || 210;
        const hMm = entry.heightMm || 297;
        const orient = wMm > hMm ? "l" : "p";

        if (!pdf) {
          pdf = new jsPDF({ orientation: orient, unit: "mm", format: [wMm, hMm], compress: true });
        } else {
          pdf.addPage([wMm, hMm], orient);
        }
        pdf.addImage(clean.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, wMm, hMm, undefined, "FAST");
      }

      pdf.save(`${pe.fileName}-edited.pdf`);
      window.trackFeatureUsage?.("pdfeditor", "export_pdf", 0, `${pe.numPages} page(s)`);
      window.setProgress?.(false);
      window.showToast?.("High-quality PDF saved!");
    } catch (err) {
      window.setProgress?.(false);
      alert("PDF export failed: " + (err.message || "Error"));
    }
  };

  window.pePrintPage = () => {
    const entry = pe.pageCache[pe.currentPage];
    if (!entry) return;
    const clean = renderCleanPageCanvas(entry, pe.currentPage);
    window.triggerPrint?.([clean.toDataURL("image/jpeg", 0.96)]);
    window.trackFeatureUsage?.("pdfeditor", "print", 0);
  };
})();
