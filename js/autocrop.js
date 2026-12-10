(function () {
  function isImageFile(f) {
    if (!f) return false;
    if (!f.type) return true; // Android gallery/content URIs often have empty MIME
    if (f.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
  }

  function getAuthToken() {
    try {
      return (
        localStorage.getItem('docstudio_token') ||
        sessionStorage.getItem('docstudio_token') ||
        ''
      );
    } catch {
      return '';
    }
  }

  // Safe FileReader loader (fixes Android file-clear / hang bug)
  function readFileToResizedImg(file, maxDim = 1400) {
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

  function imgToTinyBase64(img, maxDim = 768) {
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(64, Math.round(img.width * sc));
    c.height = Math.max(64, Math.round(img.height * sc));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82).split(',')[1];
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

  // Layer 2: Sub-pixel Median-Gradient Edge Snapper (pulls Gemini corners tight onto real card edge)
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
    return orderQuad(refined);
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
      const ordered = orderQuad(pts);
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
    const useAi = mode === 'document'
      ? (document.getElementById('multiAiCropCheck')?.checked !== false)
      : (document.getElementById('aiAutoCropCheck')?.checked !== false);

    if (useAi) {
      try {
        const base64 = imgToTinyBase64(img, 768);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 9000);

        const headers = { 'Content-Type': 'application/json' };
        const token = getAuthToken();
        if (token) headers['Authorization'] = 'Bearer ' + token;

        const res = await fetch('/api/auto-crop', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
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
        console.warn('Gemini auto-crop fallback to local:', err?.message || err);
      }
    }

    // Automatic local Web-Worker fallback (from core.js)
    if (typeof detectCardCornersAsync === 'function') {
      const det = await detectCardCornersAsync(img);
      if (det?.corners) return { corners: det.corners, source: 'local' };
    }
    return { corners: getDefaultCorners(img, 0.02), source: 'default' };
  }

  // ---------------- AADHAAR (A4) SMART UPLOAD & RE-CROP ----------------
  async function handleAadhaarSmartFiles(files, inputEl = null) {
    const imgs = Array.from(files || []).filter(isImageFile).slice(0, 2);
    if (!imgs.length) {
      if (inputEl) inputEl.value = '';
      return;
    }

    const autoSet = document.getElementById('autoSetCheck')?.checked !== false;

    try {
      setProgress(true, 'Reading photo...', 15);
      const loadedImgs = [];
      for (const f of imgs) {
        loadedImgs.push(await readFileToResizedImg(f, 1400));
      }

      for (let i = 0; i < loadedImgs.length; i++) {
        const img = loadedImgs[i];
        const target = state.nextTarget || 'front';
        setNextTarget(target === 'front' ? 'back' : 'front');
        state[target].rawImg = img;

        setProgress(true, `✨ Gemini AI locking ${target.toUpperCase()} card...`, 40 + i * 25);
        const det = await aiDetectCardCorners(img, 'card');
        state[target].corners = det.corners;

        if (autoSet) {
          setProgress(true, `Straightening ${target.toUpperCase()}...`, 85);
          state[target].warpedCanvas = await warpPerspectiveAsync(img, det.corners);
          await processAadhaarSide(target);
          renderA4();
          showToast(
            det.source === 'gemini'
              ? `✨ ${target.toUpperCase()} tight-fit locked by Gemini AI!`
              : `${target.toUpperCase()} added`
          );
        } else {
          setProgress(false);
          openCropModal({ mode: 'aadhaar', side: target }, img, false, det.corners);
        }
      }
    } catch (err) {
      console.error('Aadhaar upload/crop error:', err);
      showToast('Upload error — please try again');
    } finally {
      if (inputEl) inputEl.value = '';
      setProgress(false);
    }
  }

  async function aiRecropLoadedAadhaar() {
    if (!state.front.rawImg && !state.back.rawImg) {
      showToast('Upload Front or Back photo first');
      return;
    }
    try {
      for (const side of ['front', 'back']) {
        if (!state[side].rawImg) continue;
        setProgress(true, `✨ Gemini AI tight-cropping ${side.toUpperCase()}...`, side === 'front' ? 40 : 80);
        const det = await aiDetectCardCorners(state[side].rawImg, 'card');
        state[side].corners = det.corners;
        state[side].warpedCanvas = await warpPerspectiveAsync(state[side].rawImg, det.corners);
        await processAadhaarSide(side);
      }
      renderA4();
      showToast('✨ AI Tight Crop applied!');
    } catch (err) {
      console.error(err);
      showToast('AI Re-Crop failed');
    } finally {
      setProgress(false);
    }
  }

  // ---------------- MULTI-PAGE SMART AI UPLOAD ----------------
  async function handleMultiSmartFiles(files, inputEl = null) {
    const imageFiles = Array.from(files || []).filter(isImageFile);
    if (!imageFiles.length) {
      if (inputEl) inputEl.value = '';
      return;
    }

    const avail = MAX_PAGES - state.docs.length;
    if (avail <= 0) {
      if (inputEl) inputEl.value = '';
      return alert(`Max ${MAX_PAGES} pages reached.`);
    }
    const batch = imageFiles.slice(0, avail);

    try {
      for (let i = 0; i < batch.length; i++) {
        setProgress(true, `✨ Gemini AI cropping page ${i + 1} / ${batch.length}...`, Math.round(((i + 1) / batch.length) * 100));
        const img = await readFileToResizedImg(batch[i], 1400);

        const rawC = document.createElement('canvas');
        rawC.width = img.width; rawC.height = img.height;
        rawC.getContext('2d').drawImage(img, 0, 0);
        const rawBlob = await canvasToBlob(rawC, 'image/jpeg', 0.92);
        rawC.width = 0; rawC.height = 0;

        const det = await aiDetectCardCorners(img, 'document');
        const warped = await warpPerspectiveAsync(img, det.corners);
        const warpedBlob = await canvasToBlob(warped, 'image/jpeg', 0.92);
        const clean = await applyScanFilterAsync(warped, state.multiFilter || 'magic', 1.15);
        const cleanBlob = await canvasToBlob(clean, 'image/jpeg', 0.90);
        const thumbUrl = await createThumbUrlFromCanvas(clean, 220);

        warped.width = 0; warped.height = 0;
        clean.width = 0; clean.height = 0;

        state.docs.push({
          id: Date.now() + Math.random(),
          rawBlob,
          warpedBlob,
          cleanBlob,
          thumbUrl,
          corners: det.corners,
          isAadhaarSheet: false
        });
      }
      const badge = document.getElementById('pageCountBadge');
      if (badge) badge.innerText = `${state.docs.length}/50`;
      if (window.renderMultiGrid) window.renderMultiGrid();
      showToast(`✨ ${batch.length} page(s) AI tight-cropped!`);
    } catch (err) {
      console.error(err);
      showToast('Multi-page AI crop failed');
    } finally {
      if (inputEl) inputEl.value = '';
      setProgress(false);
    }
  }

  // ---------------- SAFE INITIALIZATION ----------------
  function initGeminiAutoCrop() {
    // 1. Add "✨ AI Crop" toggle next to Auto-Set A4 & "✨ AI Tight Crop" button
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

    // 2. Add "✨ AI Crop" toggle in Multi-Page controls
    const multiAutoLbl = document.getElementById('multiAutoCropCheck')?.closest('label');
    if (multiAutoLbl && !document.getElementById('multiAiCropCheck')) {
      const lbl = document.createElement('label');
      lbl.className = 'inline-check';
      lbl.innerHTML = `<input type="checkbox" id="multiAiCropCheck" checked /> ✨ AI Crop`;
      multiAutoLbl.insertAdjacentElement('afterend', lbl);
    }

    // 3. Upgrade Crop Modal "Auto" button to use Gemini Vision AI
    window.runAutoDetect = async function () {
      if (!state.cropImg) return;
      try {
        setProgress(true, '✨ Gemini AI detecting exact 4 corners...', 55);
        const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
        const det = await aiDetectCardCorners(state.cropImg, mode);
        state.corners = det.corners;
        zoomToCropBox();
        showToast(det.source === 'gemini' ? '✨ Gemini AI corners locked!' : 'Local auto-crop applied');
      } catch (err) {
        console.error(err);
      } finally {
        setProgress(false);
      }
    };

    // 4. Intercept Aadhaar Upload, Drop & Paste safely (also fixes Android FileReader issue)
    window.handleAadhaarFiles = (files) => handleAadhaarSmartFiles(files, null);

    const aadhaarInput = document.getElementById('aadhaarFileInput');
    if (aadhaarInput) {
      aadhaarInput.addEventListener('change', (e) => {
        if (!e.target.files?.length) return;
        e.stopImmediatePropagation();
        handleAadhaarSmartFiles(Array.from(e.target.files), aadhaarInput);
      }, true);
    }

    const aadhaarDrop = document.getElementById('aadhaarDropZone');
    if (aadhaarDrop) {
      aadhaarDrop.addEventListener('drop', (e) => {
        if (!e.dataTransfer?.files?.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        aadhaarDrop.classList.remove('dragover');
        handleAadhaarSmartFiles(Array.from(e.dataTransfer.files), null);
      }, true);
    }

    // 5. Intercept Multi-Page Upload when both Auto-Crop & ✨ AI Crop are checked
    const shouldAiMulti = () =>
      Boolean(document.getElementById('multiAutoCropCheck')?.checked && document.getElementById('multiAiCropCheck')?.checked);

    const multiInput = document.getElementById('multiFileInput');
    if (multiInput) {
      multiInput.addEventListener('change', (e) => {
        if (!shouldAiMulti() || !e.target.files?.length) return;
        e.stopImmediatePropagation();
        handleMultiSmartFiles(Array.from(e.target.files), multiInput);
      }, true);
    }

    const multiDrop = document.getElementById('multiDropZone');
    if (multiDrop) {
      multiDrop.addEventListener('drop', (e) => {
        if (!shouldAiMulti() || !e.dataTransfer?.files?.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        multiDrop.classList.remove('dragover');
        handleMultiSmartFiles(Array.from(e.dataTransfer.files), null);
      }, true);
    }
  }

  window.aiDetectCardCorners = aiDetectCardCorners;
  window.aiRecropLoadedAadhaar = aiRecropLoadedAadhaar;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initGeminiAutoCrop, 100));
  } else {
    setTimeout(initGeminiAutoCrop, 100);
  }
})();
