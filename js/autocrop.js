(function () {
  function isImageFile(f) {
    if (!f) return false;
    if (!f.type) return true;
    if (f.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
  }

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

  function imgToTinyBase64(img, maxDim = 512) {
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(64, Math.round(img.width * sc));
    c.height = Math.max(64, Math.round(img.height * sc));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.74).split(',')[1];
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
    const scale = Math.min(1, 560 / Math.max(W, H));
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
    const maxShiftOut = Math.max(6, Math.round(Math.min(aw, ah) * 0.035));
    const maxShiftIn = Math.max(6, Math.round(Math.min(aw, ah) * 0.028));

    for (let e = 0; e < 4; e++) {
      const p1 = q[e], p2 = q[(e + 1) % 4];
      const ex = p2.x - p1.x, ey = p2.y - p1.y;
      const len = Math.hypot(ex, ey);
      if (len < 20) { snappedLines.push([p1, p2]); continue; }

      let nx = -ey / len, ny = ex / len;
      if (nx * (cx - (p1.x + p2.x) / 2) + ny * (cy - (p1.y + p2.y) / 2) < 0) { nx = -nx; ny = -ny; }

      let bestOffset = 0, bestScore = -1;
      for (let d = -maxShiftOut; d <= maxShiftIn; d++) {
        const grads = [];
        for (let s = 0; s < 24; s++) {
          const t = 0.10 + (s / 23) * 0.80;
          const sx = p1.x + ex * t + nx * d;
          const sy = p1.y + ey * t + ny * d;
          if (sx < 2 || sx >= aw - 2 || sy < 2 || sy >= ah - 2) continue;
          grads.push(Math.abs(sampleGray(sx + nx * 1.5, sy + ny * 1.5) - sampleGray(sx - nx * 1.5, sy - ny * 1.5)));
        }
        if (grads.length < 10) continue;
        grads.sort((a, b) => a - b);
        const med = grads[Math.floor(grads.length * 0.55)];
        const score = med * (0.8 + 0.2 * (1 - Math.abs(d) / (maxShiftOut + maxShiftIn + 10)));
        if (score > bestScore) { bestScore = score; bestOffset = d; }
      }

      const shift = bestScore >= 12 ? bestOffset + 0.6 : 0;
      snappedLines.push([
        { x: p1.x + nx * shift, y: p1.y + ny * shift },
        { x: p2.x + nx * shift, y: p2.y + ny * shift }
      ]);
    }

    const refined = [];
    for (let i = 0; i < 4; i++) {
      const pt = intersectLines(snappedLines[(i + 3) % 4][0], snappedLines[(i + 3) % 4][1], snappedLines[i][0], snappedLines[i][1]);
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return corners;
      refined.push({
        x: Math.max(0, Math.min(W, pt.x / scale)),
        y: Math.max(0, Math.min(H, pt.y / scale))
      });
    }

    const origA = polyArea(corners), refA = polyArea(refined);
    if (refA < origA * 0.7 || refA > origA * 1.3) return corners;
    return orderQuad(refined);
  }

  function parseGeminiQuad(data, W, H) {
    if (!data || !data.ok || !data.found) return null;
    const toPt = (arr) => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      const y = Number(arr[0]), x = Number(arr[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x: Math.max(0, Math.min(W, (x / 1000) * W)), y: Math.max(0, Math.min(H, (y / 1000) * H)) };
    };

    const pts = [toPt(data.tl), toPt(data.tr), toPt(data.br), toPt(data.bl)];
    if (pts.every(Boolean)) {
      const ordered = orderQuad(pts);
      const area = polyArea(ordered);
      if (area >= W * H * 0.08 && area <= W * H * 0.995) return ordered;
    }

    if (Array.isArray(data.box_2d) && data.box_2d.length === 4) {
      const [ymin, xmin, ymax, xmax] = data.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].every(Number.isFinite) && xmax > xmin + 40 && ymax > ymin + 40) {
        return [
          { x: (xmin / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymax / 1000) * H },
          { x: (xmin / 1000) * W, y: (ymax / 1000) * H }
        ];
      }
    }
    return null;
  }

  async function detectSmartCorners(img, mode = 'card', forceGemini = false) {
    const aiChecked = forceGemini || (
      mode === 'document'
        ? Boolean(document.getElementById('multiAiCropCheck')?.checked)
        : Boolean(document.getElementById('aiAutoCropCheck')?.checked)
    );

    if (aiChecked) {
      try {
        const base64 = imgToTinyBase64(img, 512);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);

        const res = await fetch('/api/auto-crop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({ mode, image: { mimeType: 'image/jpeg', data: base64 } })
        });
        clearTimeout(timer);

        if (res.ok) {
          const data = await res.json().catch(() => null);
          const rawQuad = parseGeminiQuad(data, img.width, img.height);
          if (rawQuad) {
            return { corners: snapQuadToSharpEdges(img, rawQuad), source: 'gemini' };
          }
        }
      } catch (err) {
        console.warn('Gemini auto-crop fast fallback:', err?.message || err);
      }
    }

    // Instant (~20ms) local Web-Worker detector + edge snapper
    const det = await detectCardCornersAsync(img);
    const baseCorners = det?.corners || getDefaultCorners(img, 0.02);
    return { corners: snapQuadToSharpEdges(img, baseCorners), source: 'local' };
  }

  async function handleAadhaarSmartFiles(files, inputEl = null) {
    const imgs = Array.from(files || []).filter(isImageFile).slice(0, 2);
    if (!imgs.length) {
      if (inputEl) inputEl.value = '';
      return;
    }

    const autoSet = document.getElementById('autoSetCheck')?.checked !== false;
    const useAi = Boolean(document.getElementById('aiAutoCropCheck')?.checked);

    try {
      const loadedImgs = [];
      for (const f of imgs) {
        loadedImgs.push(await readFileToResizedImg(f, 1400));
      }

      for (let i = 0; i < loadedImgs.length; i++) {
        const img = loadedImgs[i];
        const target = state.nextTarget || 'front';
        setNextTarget(target === 'front' ? 'back' : 'front');
        state[target].rawImg = img;

        if (useAi) setProgress(true, `✨ Gemini AI cropping ${target.toUpperCase()}...`, 45);
        const det = await detectSmartCorners(img, 'card', false);
        state[target].corners = det.corners;

        if (autoSet) {
          state[target].warpedCanvas = await warpPerspectiveAsync(img, det.corners);
          await processAadhaarSide(target);
          renderA4();
          showToast(
            det.source === 'gemini'
              ? `✨ ${target.toUpperCase()} AI tight-cropped!`
              : `⚡ ${target.toUpperCase()} tight-cropped!`
          );
        } else {
          setProgress(false);
          openCropModal({ mode: 'aadhaar', side: target }, img, false, det.corners);
        }
      }
    } catch (err) {
      console.error('Aadhaar upload error:', err);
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
        const det = await detectSmartCorners(state[side].rawImg, 'card', true);
        state[side].corners = det.corners;
        state[side].warpedCanvas = await warpPerspectiveAsync(state[side].rawImg, det.corners);
        await processAadhaarSide(side);
      }
      renderA4();
      showToast('✨ AI Tight Crop done!');
    } catch (err) {
      console.error(err);
      showToast('AI Re-Crop failed');
    } finally {
      setProgress(false);
    }
  }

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
        setProgress(true, `Cropping page ${i + 1} / ${batch.length}...`, Math.round(((i + 1) / batch.length) * 100));
        const img = await readFileToResizedImg(batch[i], 1350);

        const rawC = document.createElement('canvas');
        rawC.width = img.width; rawC.height = img.height;
        rawC.getContext('2d').drawImage(img, 0, 0);
        const rawBlob = await canvasToBlob(rawC, 'image/jpeg', 0.91);
        rawC.width = 0; rawC.height = 0;

        const det = await detectSmartCorners(img, 'document', false);
        const warped = await warpPerspectiveAsync(img, det.corners);
        const warpedBlob = await canvasToBlob(warped, 'image/jpeg', 0.91);
        const clean = await applyScanFilterAsync(warped, state.multiFilter || 'magic', 1.15);
        const cleanBlob = await canvasToBlob(clean, 'image/jpeg', 0.89);
        const thumbUrl = await createThumbUrlFromCanvas(clean, 220);

        warped.width = 0; warped.height = 0;
        clean.width = 0; clean.height = 0;

        state.docs.push({
          id: Date.now() + Math.random(),
          rawBlob, warpedBlob, cleanBlob, thumbUrl,
          corners: det.corners,
          isAadhaarSheet: false
        });
      }
      const badge = document.getElementById('pageCountBadge');
      if (badge) badge.innerText = `${state.docs.length}/50`;
      if (window.renderMultiGrid) window.renderMultiGrid();
      showToast(`⚡ ${batch.length} page(s) cropped!`);
    } catch (err) {
      console.error(err);
      showToast('Multi-page crop failed');
    } finally {
      if (inputEl) inputEl.value = '';
      setProgress(false);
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
      aiLbl.title = 'OFF = Instant local crop • ON = Cloud Gemini AI on upload';
      aiLbl.innerHTML = `<input type="checkbox" id="aiAutoCropCheck" /> ✨ AI`;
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
      lbl.innerHTML = `<input type="checkbox" id="multiAiCropCheck" /> ✨ AI`;
      multiAutoLbl.insertAdjacentElement('afterend', lbl);
    }

    window.runAutoDetect = async function () {
      if (!state.cropImg) return;
      try {
        setProgress(true, '✨ Gemini AI locking corners...', 55);
        const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
        const det = await detectSmartCorners(state.cropImg, mode, true);
        state.corners = det.corners;
        zoomToCropBox();
        showToast(det.source === 'gemini' ? '✨ Gemini AI corners locked!' : '⚡ Tight corners locked!');
      } catch (err) {
        console.error(err);
      } finally {
        setProgress(false);
      }
    };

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

    const multiInput = document.getElementById('multiFileInput');
    if (multiInput) {
      multiInput.addEventListener('change', (e) => {
        if (!document.getElementById('multiAutoCropCheck')?.checked || !e.target.files?.length) return;
        e.stopImmediatePropagation();
        handleMultiSmartFiles(Array.from(e.target.files), multiInput);
      }, true);
    }

    const multiDrop = document.getElementById('multiDropZone');
    if (multiDrop) {
      multiDrop.addEventListener('drop', (e) => {
        if (!document.getElementById('multiAutoCropCheck')?.checked || !e.dataTransfer?.files?.length) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        multiDrop.classList.remove('dragover');
        handleMultiSmartFiles(Array.from(e.dataTransfer.files), null);
      }, true);
    }
  }

  window.aiDetectCardCorners = (img, mode) => detectSmartCorners(img, mode, true);
  window.aiRecropLoadedAadhaar = aiRecropLoadedAadhaar;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(initGeminiAutoCrop, 80));
  } else {
    setTimeout(initGeminiAutoCrop, 80);
  }
})();
