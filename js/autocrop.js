(function () {
  function getAppState() {
    try {
      if (typeof state !== 'undefined' && state) return state;
    } catch {}
    return window.state || null;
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

  function isImageFile(f) {
    if (!f) return false;
    if (!f.type) return true; // Android gallery/content URIs often have empty MIME type
    if (f.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
  }

  // Battle-tested FileReader loader (works on all Android/iOS/Desktop browsers)
  function readFileToResizedImg(file, maxDim = 1550) {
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
            out.onload = () => resolve(out);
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

  function imgToTinyBase64(img, maxDim = 768) {
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(64, Math.round(img.width * sc));
    c.height = Math.max(64, Math.round(img.height * sc));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82).split(',')[1];
  }

  function orderCorners(pts) {
    const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
    const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
    const sorted = pts.slice().sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    let tlIdx = 0, minSum = Infinity;
    sorted.forEach((p, i) => {
      if (p.x + p.y < minSum) { minSum = p.x + p.y; tlIdx = i; }
    });
    return [sorted[tlIdx], sorted[(tlIdx + 1) % 4], sorted[(tlIdx + 2) % 4], sorted[(tlIdx + 3) % 4]];
  }

  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      a += q[i].x * q[j].y - q[j].x * q[i].y;
    }
    return Math.abs(a) / 2;
  }

  function intersectLines(p1, p2, p3, p4) {
    const a1 = p2.y - p1.y, b1 = p1.x - p2.x, c1 = a1 * p1.x + b1 * p1.y;
    const a2 = p4.y - p3.y, b2 = p3.x - p4.x, c2 = a2 * p3.x + b2 * p3.y;
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (b2 * c1 - b1 * c2) / det, y: (a1 * c2 - a2 * c1) / det };
  }

  function snapQuadToSharpEdges(img, corners) {
    const W = img.width, H = img.height;
    const scale = Math.min(1, 640 / Math.max(W, H));
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, aw, ah);
    const data = ctx.getImageData(0, 0, aw, ah).data;

    const gray = new Float32Array(aw * ah);
    for (let i = 0; i < aw * ah; i++) {
      const p = i * 4;
      gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    const sampleGray = (x, y) => {
      const ix = Math.max(0, Math.min(aw - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(ah - 1, Math.round(y)));
      return gray[iy * aw + ix];
    };

    const q = corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;

    const snappedLines = [];
    const maxShiftOut = Math.max(6, Math.round(Math.min(aw, ah) * 0.032));
    const maxShiftIn = Math.max(6, Math.round(Math.min(aw, ah) * 0.026));

    for (let e = 0; e < 4; e++) {
      const p1 = q[e];
      const p2 = q[(e + 1) % 4];
      const ex = p2.x - p1.x;
      const ey = p2.y - p1.y;
      const len = Math.hypot(ex, ey);
      if (len < 20) {
        snappedLines.push([p1, p2]);
        continue;
      }

      let nx = -ey / len;
      let ny = ex / len;
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      if (nx * (cx - midX) + ny * (cy - midY) < 0) {
        nx = -nx; ny = -ny;
      }

      let bestOffset = 0;
      let bestScore = -1;
      const samples = 26;

      for (let d = -maxShiftOut; d <= maxShiftIn; d++) {
        const grads = [];
        for (let s = 0; s < samples; s++) {
          const t = 0.10 + (s / (samples - 1)) * 0.80;
          const sx = p1.x + ex * t + nx * d;
          const sy = p1.y + ey * t + ny * d;
          if (sx < 2 || sx >= aw - 2 || sy < 2 || sy >= ah - 2) continue;
          const gIn = sampleGray(sx + nx * 1.5, sy + ny * 1.5);
          const gOut = sampleGray(sx - nx * 1.5, sy - ny * 1.5);
          grads.push(Math.abs(gIn - gOut));
        }
        if (grads.length < 10) continue;
        grads.sort((a, b) => a - b);
        const med = grads[Math.floor(grads.length * 0.55)];
        const distPenalty = 1 - Math.abs(d) / (maxShiftOut + maxShiftIn + 12);
        const score = med * (0.78 + 0.22 * distPenalty);

        if (score > bestScore) {
          bestScore = score;
          bestOffset = d;
        }
      }

      const finalShift = bestScore >= 13 ? bestOffset + 0.6 : 0;
      snappedLines.push([
        { x: p1.x + nx * finalShift, y: p1.y + ny * finalShift },
        { x: p2.x + nx * finalShift, y: p2.y + ny * finalShift }
      ]);
    }

    const refined = [];
    for (let i = 0; i < 4; i++) {
      const prevLine = snappedLines[(i + 3) % 4];
      const currLine = snappedLines[i];
      const pt = intersectLines(prevLine[0], prevLine[1], currLine[0], currLine[1]);
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return corners;
      refined.push({
        x: Math.max(0, Math.min(W, pt.x / scale)),
        y: Math.max(0, Math.min(H, pt.y / scale))
      });
    }

    const origArea = polyArea(corners);
    const refArea = polyArea(refined);
    if (refArea < origArea * 0.72 || refArea > origArea * 1.28) return corners;
    return orderCorners(refined);
  }

  function parseGeminiQuad(data, W, H) {
    if (!data || !data.ok || !data.found) return null;

    const toPt = (arr) => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      const y = Number(arr[0]);
      const x = Number(arr[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return {
        x: Math.max(0, Math.min(W, (x / 1000) * W)),
        y: Math.max(0, Math.min(H, (y / 1000) * H))
      };
    };

    const pts = [toPt(data.tl), toPt(data.tr), toPt(data.br), toPt(data.bl)];
    let quad = null;

    if (pts.every(Boolean)) {
      const ordered = orderCorners(pts);
      const area = polyArea(ordered);
      if (area >= W * H * 0.08 && area <= W * H * 0.995) quad = ordered;
    }

    if (!quad && Array.isArray(data.box_2d) && data.box_2d.length === 4) {
      const [ymin, xmin, ymax, xmax] = data.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].every(Number.isFinite) && xmax > xmin + 40 && ymax > ymin + 40) {
        quad = [
          { x: (xmin / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymax / 1000) * H },
          { x: (xmin / 1000) * W, y: (ymax / 1000) * H }
        ];
      }
    }
    return quad;
  }

  async function aiDetectCardCorners(img, mode = 'card') {
    try {
      const base64 = imgToTinyBase64(img, 768);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8500);

      const res = await fetch('/api/auto-crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          mode,
          image: { mimeType: 'image/jpeg', data: base64 }
        })
      });
      clearTimeout(timer);

      const data = await res.json().catch(() => null);
      const rawQuad = parseGeminiQuad(data, img.width, img.height);
      if (rawQuad) {
        const tightQuad = snapQuadToSharpEdges(img, rawQuad);
        return { corners: tightQuad, source: 'gemini' };
      }
    } catch (err) {
      console.warn('Gemini auto-crop fallback:', err?.message || err);
    }

    if (typeof window.detectCardCorners === 'function') {
      const local = window.detectCardCorners(img);
      if (local?.corners) return { corners: local.corners, source: 'local' };
    }
    const px = img.width * 0.02, py = img.height * 0.02;
    return {
      corners: [
        { x: px, y: py },
        { x: img.width - px, y: py },
        { x: img.width - px, y: img.height - py },
        { x: px, y: img.height - py }
      ],
      source: 'default'
    };
  }

  function refreshAadhaarSide(st, side) {
    if (typeof window.processAadhaarSide === 'function') {
      window.processAadhaarSide(side);
      return;
    }
    const warped = st[side]?.warpedCanvas;
    if (!warped) return;
    const contrast = (Number(document.getElementById('contrastSlider')?.value) || 115) / 100;
    if (typeof window.applyScanFilter === 'function') {
      st[side].cleanCanvas = window.applyScanFilter(warped, st.filter || 'magic', contrast);
    } else {
      st[side].cleanCanvas = warped;
    }
    if (typeof window.updateAadhaarSlotUI === 'function') {
      window.updateAadhaarSlotUI(side);
    } else {
      const box = document.getElementById(side + 'PreviewBox');
      const status = document.getElementById(side + 'Status');
      if (box && st[side].cleanCanvas) {
        box.innerHTML = `<img src="${st[side].cleanCanvas.toDataURL('image/jpeg', 0.8)}" alt="${side}" />`;
      }
      if (status) {
        status.innerText = 'Ready';
        status.style.color = '#10b981';
      }
    }
  }

  async function handleAadhaarAiFiles(files, inputEl = null) {
    const st = getAppState();
    const imgs = Array.from(files).filter(isImageFile).slice(0, 2);
    if (!imgs.length || !st?.front) {
      if (inputEl) inputEl.value = '';
      return;
    }

    const autoSet = document.getElementById('autoSetCheck')?.checked !== false;

    try {
      // Read ALL files into memory FIRST before clearing inputEl!
      uiProgress(true, 'Loading photo...', 15);
      const loadedImgs = [];
      for (const f of imgs) {
        loadedImgs.push(await readFileToResizedImg(f, 1550));
      }

      for (let i = 0; i < loadedImgs.length; i++) {
        const img = loadedImgs[i];
        const target = st.nextTarget || 'front';
        if (typeof window.setNextTarget === 'function') {
          window.setNextTarget(target === 'front' ? 'back' : 'front');
        } else {
          st.nextTarget = target === 'front' ? 'back' : 'front';
        }

        st[target].rawImg = img;
        uiProgress(true, `✨ Gemini AI locking ${target.toUpperCase()} card...`, 40 + i * 25);

        const det = await aiDetectCardCorners(img, 'card');
        st[target].corners = det.corners;

        if (autoSet) {
          uiProgress(true, `Straightening ${target.toUpperCase()}...`, 85);
          st[target].warpedCanvas = window.warpPerspectivePreservingRatio(img, det.corners);
          refreshAadhaarSide(st, target);
          window.renderA4?.();
          uiToast(
            det.source === 'gemini'
              ? `✨ ${target.toUpperCase()} tight-fit locked by Gemini AI!`
              : `${target.toUpperCase()} added`
          );
        } else {
          uiProgress(false);
          window.openCropModal?.({ mode: 'aadhaar', side: target }, img, false);
        }
      }
    } catch (err) {
      console.error('AI Aadhaar crop error:', err);
      uiToast('Upload error — try again');
    } finally {
      if (inputEl) inputEl.value = '';
      uiProgress(false);
    }
  }

  async function aiRecropLoadedAadhaar() {
    const st = getAppState();
    if (!st?.front?.rawImg && !st?.back?.rawImg) {
      uiToast('Upload Front or Back photo first');
      return;
    }
    try {
      for (const side of ['front', 'back']) {
        if (!st[side]?.rawImg) continue;
        uiProgress(true, `✨ Gemini AI tight-cropping ${side.toUpperCase()}...`, side === 'front' ? 40 : 80);
        const det = await aiDetectCardCorners(st[side].rawImg, 'card');
        st[side].corners = det.corners;
        st[side].warpedCanvas = window.warpPerspectivePreservingRatio(st[side].rawImg, det.corners);
        refreshAadhaarSide(st, side);
      }
      window.renderA4?.();
      uiToast('✨ AI Tight Crop applied!');
    } finally {
      uiProgress(false);
    }
  }

  async function handleMultiAiFiles(files, inputEl = null) {
    const st = getAppState();
    const imageFiles = Array.from(files).filter(isImageFile);
    if (!imageFiles.length || !st || !Array.isArray(st.docs)) {
      if (inputEl) inputEl.value = '';
      return;
    }

    const avail = 50 - st.docs.length;
    if (avail <= 0) {
      if (inputEl) inputEl.value = '';
      return alert('Max 50 pages reached.');
    }
    const batch = imageFiles.slice(0, avail);

    try {
      for (let i = 0; i < batch.length; i++) {
        uiProgress(true, `✨ Gemini AI cropping page ${i + 1} / ${batch.length}...`, Math.round(((i + 1) / batch.length) * 100));
        const img = await readFileToResizedImg(batch[i], 1450);
        const rawC = document.createElement('canvas');
        rawC.width = img.width; rawC.height = img.height;
        rawC.getContext('2d').drawImage(img, 0, 0);

        const det = await aiDetectCardCorners(img, 'document');
        const warped = window.warpPerspectivePreservingRatio(img, det.corners);
        const clean = window.applyScanFilter(warped, st.multiFilter || 'magic', 1.15);

        const thumb = typeof window.createThumbFromCanvas === 'function'
          ? window.createThumbFromCanvas(clean, 240)
          : clean.toDataURL('image/jpeg', 0.72);

        st.docs.push({
          id: Date.now() + Math.random(),
          rawSrc: rawC.toDataURL('image/jpeg', 0.92),
          warpedSrc: warped.toDataURL('image/jpeg', 0.92),
          cleanSrc: clean.toDataURL('image/jpeg', 0.90),
          thumbSrc: thumb,
          corners: det.corners,
          isAadhaarSheet: false
        });
      }
      window.renderMultiGrid?.();
      uiToast(`✨ ${batch.length} page(s) AI tight-cropped!`);
    } catch (err) {
      console.error(err);
      uiToast('Multi-page AI crop failed');
    } finally {
      if (inputEl) inputEl.value = '';
      uiProgress(false);
    }
  }

  function initGeminiAutoCrop() {
    const autoSetLabel = document.getElementById('autoSetCheck')?.closest('label');
    if (autoSetLabel && !document.getElementById('aiAutoCropCheck')) {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;align-items:center;gap:10px;';
      autoSetLabel.parentNode.insertBefore(wrap, autoSetLabel);
      wrap.appendChild(autoSetLabel);

      const aiLbl = document.createElement('label');
      aiLbl.className = 'inline-check';
      aiLbl.innerHTML = `<input type="checkbox" id="aiAutoCropCheck" checked /> ✨ AI Crop`;
      wrap.appendChild(aiLbl);
    }

    const aadhaarQuickRow = document.querySelector('#aadhaarTab .quick-row');
    if (aadhaarQuickRow && !document.getElementById('aiRecropAadhaarBtn')) {
      const btn = document.createElement('button');
      btn.id = 'aiRecropAadhaarBtn';
      btn.className = 'mini-btn';
      btn.textContent = '✨ AI Tight Crop';
      btn.onclick = aiRecropLoadedAadhaar;
      aadhaarQuickRow.insertBefore(btn, aadhaarQuickRow.lastElementChild);
    }

    const multiAutoLbl = document.getElementById('multiAutoCropCheck')?.closest('label');
    if (multiAutoLbl && !document.getElementById('multiAiCropCheck')) {
      const lbl = document.createElement('label');
      lbl.className = 'inline-check';
      lbl.innerHTML = `<input type="checkbox" id="multiAiCropCheck" checked /> ✨ AI Crop`;
      multiAutoLbl.insertAdjacentElement('afterend', lbl);
    }

    const origRunAuto = window.runAutoDetect;
    window.runAutoDetect = async function () {
      const st = getAppState();
      if (!st?.cropImg) {
        if (typeof origRunAuto === 'function') return origRunAuto();
        return;
      }
      try {
        uiProgress(true, '✨ Gemini AI detecting exact 4 corners...', 55);
        const mode = st.cropTarget?.mode === 'multi' ? 'document' : 'card';
        const det = await aiDetectCardCorners(st.cropImg, mode);
        st.corners = det.corners;
        window.drawCropCanvas?.();
        if (typeof window.zoomToCropBox === 'function') window.zoomToCropBox();
        uiToast(det.source === 'gemini' ? '✨ Gemini AI corners locked!' : 'Local auto-crop applied');
      } catch {
        if (typeof origRunAuto === 'function') origRunAuto();
      } finally {
        uiProgress(false);
      }
    };

    const canHandleAadhaar = () => {
      const st = getAppState();
      return Boolean(
        document.getElementById('aiAutoCropCheck')?.checked &&
        st?.front &&
        typeof window.warpPerspectivePreservingRatio === 'function'
      );
    };

    const aadhaarInput = document.getElementById('aadhaarFileInput');
    if (aadhaarInput) {
      aadhaarInput.addEventListener('change', (e) => {
        if (!canHandleAadhaar() || !e.target.files?.length) return;
        e.stopImmediatePropagation();
        handleAadhaarAiFiles(Array.from(e.target.files), aadhaarInput);
      }, true);
    }

    const aadhaarDrop = document.getElementById('aadhaarDropZone');
    if (aadhaarDrop) {
      aadhaarDrop.addEventListener('drop', (e) => {
        if (!canHandleAadhaar() || !e.dataTransfer?.files?.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        aadhaarDrop.classList.remove('dragover');
        handleAadhaarAiFiles(Array.from(e.dataTransfer.files), null);
      }, true);
    }

    const canHandleMulti = () => {
      const st = getAppState();
      return Boolean(
        document.getElementById('multiAutoCropCheck')?.checked &&
        document.getElementById('multiAiCropCheck')?.checked &&
        st && Array.isArray(st.docs) &&
        typeof window.warpPerspectivePreservingRatio === 'function' &&
        typeof window.applyScanFilter === 'function'
      );
    };

    const multiInput = document.getElementById('multiFileInput');
    if (multiInput) {
      multiInput.addEventListener('change', (e) => {
        if (!canHandleMulti() || !e.target.files?.length) return;
        e.stopImmediatePropagation();
        handleMultiAiFiles(Array.from(e.target.files), multiInput);
      }, true);
    }

    const multiDrop = document.getElementById('multiDropZone');
    if (multiDrop) {
      multiDrop.addEventListener('drop', (e) => {
        if (!canHandleMulti() || !e.dataTransfer?.files?.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        multiDrop.classList.remove('dragover');
        handleMultiAiFiles(Array.from(e.dataTransfer.files), null);
      }, true);
    }
  }

  window.aiDetectCardCorners = aiDetectCardCorners;
  window.aiRecropLoadedAadhaar = aiRecropLoadedAadhaar;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initGeminiAutoCrop, 150));
  } else {
    setTimeout(initGeminiAutoCrop, 150);
  }
})();
