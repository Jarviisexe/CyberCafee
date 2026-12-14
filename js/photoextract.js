(function () {
  const MEDIAPIPE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
  const MEDIAPIPE_ESM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm';
  const BLAZEFACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

  const pxState = {
    sourceCanvas: null,       // Full straightened card / PDF page canvas
    workingCanvas: null,      // Current portrait base (either original or bg-removed)
    bgRemovedCanvas: null,    // Transparent foreground cutout from @imgly
    fileName: 'id-photo',
    cropBox: null,            // { cx, cy, halfW, halfH } in sourceCanvas coords (4:5 passport ratio)
    angleDeg: 0,              // Auto eye-level + manual straighten angle
    zoom: 1,
    filter: 'original',       // 'original' | 'studio' | 'bright' | 'bw'
    bgMode: 'original',       // 'original' | '#ffffff' | '#dbeafe' | 'transparent'
    brightness: 100,
    sharpness: 100,
    drag: null,
    detector: null,
    detectorPromise: null,
    removeBgFn: null
  };

  function uiToast(msg) {
    window.showToast?.(msg);
  }

  function uiProgress(open, text = '', pct = 0) {
    window.setProgress?.(open, text, pct);
  }

  function setStatusPill(text, color = '#38bdf8') {
    const el = document.getElementById('pxStatusBadge');
    if (el) {
      el.textContent = text;
      el.style.color = color;
    }
  }

  // ---------------- MEDIAPIPE BLAZEFACE LAZY LOADER (~220 KB, 0.05s) ----------------
  async function ensureFaceDetector() {
    if (pxState.detector) return pxState.detector;
    if (pxState.detectorPromise) return pxState.detectorPromise;

    pxState.detectorPromise = (async () => {
      try {
        const vision = await import(MEDIAPIPE_ESM);
        const { FaceDetector, FilesetResolver } = vision;
        const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE_WASM);
        pxState.detector = await FaceDetector.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: BLAZEFACE_MODEL },
          runningMode: 'IMAGE',
          minDetectionConfidence: 0.35
        });
        return pxState.detector;
      } catch (err) {
        pxState.detectorPromise = null;
        console.warn('MediaPipe FaceDetector load fallback:', err);
        return null;
      }
    })();

    return pxState.detectorPromise;
  }

  // ---------------- ROTATE CANVAS HELPER ----------------
  function rotateCanvasCW(src, degCW) {
    const deg = ((Math.round(degCW / 90) * 90) % 360 + 360) % 360;
    if (!deg) return src;
    const out = document.createElement('canvas');
    out.width = deg === 90 || deg === 270 ? src.height : src.width;
    out.height = deg === 90 || deg === 270 ? src.width : src.height;
    const ctx = out.getContext('2d');
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return out;
  }

  // ---------------- STAGE 1: LOAD PDF (WITH PASSWORD) OR IMAGE ----------------
  async function loadPdfToCanvas(file) {
    await ensurePdfJs();
    const rawBuf = await file.arrayBuffer();
    let pdfDoc = null;
    let password = '';

    while (!pdfDoc) {
      try {
        uiProgress(true, 'Opening PDF...', 30);
        const params = { data: rawBuf.slice(0) };
        if (password) params.password = password;
        pdfDoc = await window.pdfjsLib.getDocument(params).promise;
      } catch (err) {
        if (err && (err.name === 'PasswordException' || String(err.message || '').toLowerCase().includes('password'))) {
          uiProgress(false);
          const msg = err.code === 2
            ? 'Wrong password! Try again (e-Aadhaar tip: FIRST 4 CAPS + YEAR e.g. AYUS2002):'
            : 'This PDF is password protected. Enter password (e-Aadhaar tip: FIRST 4 CAPS + YEAR):';
          const entered = prompt(msg);
          if (entered === null) return null;
          password = entered.trim();
        } else {
          throw err;
        }
      }
    }

    uiProgress(true, 'Rendering PDF at 300 DPI...', 55);
    const page = await pdfDoc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.min(3.5, Math.max(2.2, 2400 / Math.max(vp1.width, vp1.height)));
    const vp = page.getViewport({ scale });

    const c = document.createElement('canvas');
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return c;
  }

  async function loadImageToCanvas(file) {
    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = (ev) => resolve(ev.target.result);
      r.onerror = () => reject(new Error('File read failed'));
      r.readAsDataURL(file);
    });
    const img = await loadImageFromSrc(dataUrl);
    const maxDim = 2200;
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * sc);
    c.height = Math.round(img.height * sc);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  // ---------------- STAGE 2: MEDIAPIPE FACE + EYE-LEVEL STRAIGHTENING ----------------
  async function detectWithMediaPipe(srcCanvas) {
    const detector = await ensureFaceDetector();
    if (!detector) return null;

    // Try 0°, 90°, 270°, 180° if upright fails (handles rotated mobile photos automatically!)
    const angles = [0, 90, 270, 180];
    for (const rot of angles) {
      const testC = rot === 0 ? srcCanvas : rotateCanvasCW(srcCanvas, rot);
      const res = detector.detect(testC);
      const dets = res?.detections || [];
      if (dets.length) {
        // Pick the highest-confidence / largest face
        dets.sort((a, b) => {
          const sa = (a.categories?.[0]?.score || 0) * (a.boundingBox.width * a.boundingBox.height);
          const sb = (b.categories?.[0]?.score || 0) * (b.boundingBox.width * b.boundingBox.height);
          return sb - sa;
        });
        const best = dets[0];
        const bb = best.boundingBox;
        const kps = best.keypoints || [];

        // Eye-level fine tilt correction using keypoints 0 (right eye) & 1 (left eye)
        let fineTiltDeg = 0;
        if (kps.length >= 2) {
          const p0 = { x: kps[0].x * testC.width, y: kps[0].y * testC.height };
          const p1 = { x: kps[1].x * testC.width, y: kps[1].y * testC.height };
          const leftEye = p0.x < p1.x ? p0 : p1;
          const rightEye = p0.x < p1.x ? p1 : p0;
          const deg = (Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * 180) / Math.PI;
          if (Math.abs(deg) <= 22) fineTiltDeg = -deg;
        }

        // Convert face box to crisp 4:5 (1.2"x1.5") Passport Portrait Box (Head + Shoulders)
        const cx = bb.originX + bb.width * 0.5;
        const cy = bb.originY + bb.height * 0.54;
        const targetW = Math.max(bb.width * 1.62, bb.height * 1.32);
        const targetH = targetW * 1.25; // exact 4:5 passport ratio

        return {
          sourceCanvas: testC,
          rotatedBy: rot,
          cropBox: { cx, cy, halfW: targetW / 2, halfH: targetH / 2 },
          angleDeg: Math.round(fineTiltDeg * 10) / 10,
          engine: 'mediapipe'
        };
      }
    }
    return null;
  }

  // ---------------- STAGE 3: GEMINI VISION DEEP BACKUP (FADED PHOTOCOPIES!) ----------------
  async function detectWithGeminiDeep(srcCanvas) {
    const sc = Math.min(1, 900 / Math.max(srcCanvas.width, srcCanvas.height));
    const tiny = document.createElement('canvas');
    tiny.width = Math.max(64, Math.round(srcCanvas.width * sc));
    tiny.height = Math.max(64, Math.round(srcCanvas.height * sc));
    tiny.getContext('2d').drawImage(srcCanvas, 0, 0, tiny.width, tiny.height);
    const b64 = tiny.toDataURL('image/jpeg', 0.84).split(',')[1];
    tiny.width = 0; tiny.height = 0;

    const res = await fetch('/api/extract-face-box', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: { mimeType: 'image/jpeg', data: b64 } })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !Array.isArray(data.box_2d) || data.box_2d.length !== 4) {
      throw new Error(data?.error || 'Gemini could not locate portrait photo');
    }

    const edge = String(data.top_edge || 'top').toLowerCase();
    const rotDeg = edge === 'left' ? 90 : edge === 'bottom' ? 180 : edge === 'right' ? 270 : 0;

    const [ymin, xmin, ymax, xmax] = data.box_2d.map(Number);
    let W = srcCanvas.width, H = srcCanvas.height;
    let x1 = (xmin / 1000) * W, y1 = (ymin / 1000) * H;
    let x2 = (xmax / 1000) * W, y2 = (ymax / 1000) * H;

    let finalCanvas = srcCanvas;
    if (rotDeg) {
      finalCanvas = rotateCanvasCW(srcCanvas, rotDeg);
      const rotPt = (x, y) => {
        if (rotDeg === 90) return { x: H - y, y: x };
        if (rotDeg === 180) return { x: W - x, y: H - y };
        return { x: y, y: W - x };
      };
      const pts = [rotPt(x1, y1), rotPt(x2, y1), rotPt(x2, y2), rotPt(x1, y2)];
      x1 = Math.min(...pts.map((p) => p.x));
      x2 = Math.max(...pts.map((p) => p.x));
      y1 = Math.min(...pts.map((p) => p.y));
      y2 = Math.max(...pts.map((p) => p.y));
    }

    const bw = Math.max(40, x2 - x1);
    const bh = Math.max(40, y2 - y1);
    // Fit cleanly to 4:5 passport ratio
    let halfW = bw / 2, halfH = bh / 2;
    if (halfH / halfW > 1.25) halfW = halfH / 1.25;
    else halfH = halfW * 1.25;

    return {
      sourceCanvas: finalCanvas,
      rotatedBy: rotDeg,
      cropBox: { cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, halfW, halfH },
      angleDeg: 0,
      engine: 'gemini'
    };
  }

  // ---------------- RENDER HIGH-RES EXTRACTED PORTRAIT (720 x 900) ----------------
  function applyStudioEnhancement(canvas, filterMode, brightPct, sharpPct) {
    if (filterMode === 'original' && brightPct === 100 && sharpPct === 100) return;

    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    // 1. Tone / Studio Auto-Levels + Brightness
    const bFactor = brightPct / 100;
    if (filterMode === 'studio') {
      const hist = new Uint32Array(256);
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 20) continue;
        hist[Math.min(255, Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]))]++;
      }
      const total = w * h;
      let lo = 0, hi = 255, acc = 0;
      for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.02) { lo = i; break; } }
      acc = 0;
      for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.02) { hi = i; break; } }
      const span = Math.max(40, hi - lo);

      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) continue;
        for (let c = 0; c < 3; c++) {
          let v = ((d[i + c] - lo) / span) * 244 + 6;
          v = 255 * Math.pow(Math.max(0, Math.min(1, v / 255)), 0.90) * bFactor;
          d[i + c] = Math.max(0, Math.min(255, v));
        }
        // Subtle natural skin saturation boost
        const avg = (d[i] + d[i + 1] + d[i + 2]) / 3;
        d[i] = Math.max(0, Math.min(255, avg + (d[i] - avg) * 1.12));
        d[i + 1] = Math.max(0, Math.min(255, avg + (d[i + 1] - avg) * 1.12));
        d[i + 2] = Math.max(0, Math.min(255, avg + (d[i + 2] - avg) * 1.12));
      }
    } else if (filterMode === 'bright') {
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) continue;
        for (let c = 0; c < 3; c++) {
          d[i + c] = Math.max(0, Math.min(255, ((d[i + c] - 128) * 1.08 + 142) * bFactor));
        }
      }
    } else if (filterMode === 'bw') {
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) continue;
        let v = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * bFactor;
        v = Math.max(0, Math.min(255, (v - 128) * 1.15 + 132));
        d[i] = d[i + 1] = d[i + 2] = v;
      }
    } else if (brightPct !== 100) {
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] < 10) continue;
        d[i] = Math.min(255, d[i] * bFactor);
        d[i + 1] = Math.min(255, d[i + 1] * bFactor);
        d[i + 2] = Math.min(255, d[i + 2] * bFactor);
      }
    }

    // 2. Crisp Unsharp Mask (for studio mode or sharpness slider > 100)
    const sharpAmt = filterMode === 'studio' ? Math.max(0.55, (sharpPct - 100) / 100 + 0.45) : (sharpPct - 100) / 100;
    if (sharpAmt > 0.05) {
      const copy = new Uint8ClampedArray(d);
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          if (copy[i + 3] < 20) continue;
          for (let c = 0; c < 3; c++) {
            const blur = (copy[i - 4 + c] + copy[i + 4 + c] + copy[i - w * 4 + c] + copy[i + w * 4 + c]) * 0.25;
            d[i + c] = Math.max(0, Math.min(255, copy[i + c] + (copy[i + c] - blur) * sharpAmt));
          }
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  function buildPortraitCanvas(outW = 720, outH = 900) {
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');

    if (pxState.bgMode !== 'transparent') {
      ctx.fillStyle = pxState.bgMode === 'original' ? '#ffffff' : pxState.bgMode;
      ctx.fillRect(0, 0, outW, outH);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (pxState.bgMode !== 'original' && pxState.bgRemovedCanvas) {
      ctx.drawImage(pxState.bgRemovedCanvas, 0, 0, outW, outH);
      applyStudioEnhancement(out, pxState.filter, pxState.brightness, pxState.sharpness);
      return out;
    }

    if (!pxState.sourceCanvas || !pxState.cropBox) return out;

    const { cx, cy, halfW } = pxState.cropBox;
    const effHalfW = halfW / pxState.zoom;
    const scale = outW / (effHalfW * 2);

    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((pxState.angleDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(pxState.sourceCanvas, -cx, -cy);
    ctx.restore();

    applyStudioEnhancement(out, pxState.filter, pxState.brightness, pxState.sharpness);
    return out;
  }

  function renderPortraitPreview() {
    const canvas = document.getElementById('pxPreviewCanvas');
    const empty = document.getElementById('pxEmptyState');
    if (!canvas) return;

    if (!pxState.sourceCanvas) {
      canvas.style.display = 'none';
      if (empty) empty.style.display = 'flex';
      return;
    }

    const hi = buildPortraitCanvas(720, 900);
    canvas.width = 720;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 720, 900);
    ctx.drawImage(hi, 0, 0);
    hi.width = 0; hi.height = 0;

    canvas.style.display = 'block';
    if (empty) empty.style.display = 'none';
  }

  function syncControlsUI() {
    const loaded = Boolean(pxState.sourceCanvas);
    ['pxDlJpgBtn', 'pxDlPngBtn', 'pxDl50kbBtn', 'pxSendPassportBtn', 'pxGeminiBtn', 'pxClearBtn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.disabled = !loaded;
    });
    const zSl = document.getElementById('pxZoomSlider');
    const zVal = document.getElementById('pxZoomVal');
    const aSl = document.getElementById('pxAngleSlider');
    const aVal = document.getElementById('pxAngleVal');
    if (zSl) zSl.value = pxState.zoom.toFixed(2);
    if (zVal) zVal.textContent = Math.round(pxState.zoom * 100) + '%';
    if (aSl) aSl.value = pxState.angleDeg.toFixed(1);
    if (aVal) aVal.textContent = `${pxState.angleDeg > 0 ? '+' : ''}${pxState.angleDeg.toFixed(1)}°`;
  }

  // ---------------- MAIN UPLOAD HANDLER ----------------
  async function handlePhotoExtractUpload(file, inputEl = null) {
    if (!file) { if (inputEl) inputEl.value = ''; return; }
    const isPdf = file.type === 'application/pdf' || (file.name || '').toLowerCase().endsWith('.pdf');
    const isImg = !isPdf && (!file.type || file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp)$/i.test(file.name || ''));
    if (!isPdf && !isImg) {
      if (inputEl) inputEl.value = '';
      return uiToast('Upload Aadhaar PDF, Photo, PAN, or Marksheet');
    }

    pxState.fileName = (file.name || 'id-photo').replace(/\.[^/.]+$/, '');
    pxState.bgRemovedCanvas = null;
    pxState.bgMode = 'original';
    document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.pxbg === 'original'));

    try {
      uiProgress(true, isPdf ? 'Reading PDF...' : 'Reading document photo...', 15);
      let baseCanvas = isPdf ? await loadPdfToCanvas(file) : await loadImageToCanvas(file);
      if (inputEl) inputEl.value = '';
      if (!baseCanvas) return;

      // Optional Stage 1: Straighten angled phone card photo via existing DocAligner AI!
      const autoFlatten = document.getElementById('pxFlattenCheck')?.checked !== false;
      if (!isPdf && autoFlatten && typeof window.docAlignerDetect === 'function' && typeof window.warpPerspectiveAsync === 'function') {
        uiProgress(true, '⚡ Straightening card with DocAligner AI...', 35);
        const tmpImg = await loadImageFromSrc(baseCanvas.toDataURL('image/jpeg', 0.94));
        const det = await window.docAlignerDetect(tmpImg, false);
        if (det?.source === 'docaligner' && det.corners) {
          baseCanvas = await window.warpPerspectiveAsync(tmpImg, det.corners);
        }
      }

      pxState.sourceCanvas = baseCanvas;
      pxState.zoom = 1;
      pxState.angleDeg = 0;

      // Stage 2: Instant MediaPipe Face + Eye-Level Detection (~0.05s)
      uiProgress(true, '🧠 Detecting face & straightening eyes...', 62);
      let found = await detectWithMediaPipe(baseCanvas);

      // Stage 3: Automatic Gemini Vision Deep Backup if MediaPipe missed (e.g. faded B&W photocopy!)
      if (!found) {
        uiProgress(true, '✨ Faded/Hard doc — running Gemini AI Deep Detect...', 78);
        try {
          found = await detectWithGeminiDeep(baseCanvas);
        } catch (err) {
          console.warn('Gemini backup:', err);
        }
      }

      if (found) {
        pxState.sourceCanvas = found.sourceCanvas;
        pxState.cropBox = found.cropBox;
        pxState.angleDeg = found.angleDeg || 0;
        setStatusPill(
          found.engine === 'mediapipe' ? '⚡ Face & Eyes Auto-Aligned!' : '✨ Extracted by Gemini Deep AI!',
          '#34d399'
        );
        uiToast(found.engine === 'mediapipe' ? '⚡ Portrait extracted & straightened!' : '✨ Portrait extracted by Gemini AI!');
      } else {
        // Safe center fallback so user can manually zoom/pan
        const s = Math.min(baseCanvas.width, baseCanvas.height) * 0.35;
        pxState.cropBox = { cx: baseCanvas.width / 2, cy: baseCanvas.height / 2, halfW: s * 0.8, halfH: s };
        setStatusPill('Manual Adjust Mode', '#fbbf24');
        uiToast('Auto-detect missed — drag/zoom or click ✨ Gemini Deep Detect');
      }

      const srcPrev = document.getElementById('pxSourceThumb');
      if (srcPrev) {
        srcPrev.src = pxState.sourceCanvas.toDataURL('image/jpeg', 0.72);
        srcPrev.style.display = 'block';
      }

      syncControlsUI();
      renderPortraitPreview();
      window.trackFeatureUsage?.('photoextract', 'extract', 1, isPdf ? 'pdf' : 'image');
    } catch (err) {
      console.error('PhotoExtract error:', err);
      uiToast('Error: ' + (err.message || 'Could not process document'));
    } finally {
      if (inputEl) inputEl.value = '';
      uiProgress(false);
    }
  }

  // ---------------- MANUAL CONTROLS & BACKGROUND REMOVAL ----------------
  window.pxRunGeminiDeep = async () => {
    if (!pxState.sourceCanvas) return;
    try {
      uiProgress(true, '✨ Gemini AI scanning document for portrait...', 55);
      const found = await detectWithGeminiDeep(pxState.sourceCanvas);
      pxState.sourceCanvas = found.sourceCanvas;
      pxState.cropBox = found.cropBox;
      pxState.angleDeg = 0;
      pxState.zoom = 1;
      pxState.bgRemovedCanvas = null;
      setStatusPill('✨ Extracted by Gemini Deep AI!', '#34d399');
      syncControlsUI();
      renderPortraitPreview();
      uiToast('✨ Gemini AI locked onto portrait!');
    } catch (err) {
      uiToast('Gemini Deep Detect: ' + (err.message || 'Failed'));
    } finally {
      uiProgress(false);
    }
  };

  window.pxRotate90 = () => {
    if (!pxState.sourceCanvas) return;
    pxState.sourceCanvas = rotateCanvasCW(pxState.sourceCanvas, 90);
    pxState.bgRemovedCanvas = null;
    pxState.angleDeg = 0;
    const s = Math.min(pxState.sourceCanvas.width, pxState.sourceCanvas.height) * 0.32;
    pxState.cropBox = { cx: pxState.sourceCanvas.width / 2, cy: pxState.sourceCanvas.height / 2, halfW: s * 0.8, halfH: s };
    syncControlsUI();
    renderPortraitPreview();
  };

  window.pxSetFilter = (mode, btn) => {
    pxState.filter = mode;
    document.querySelectorAll('#pxFilterGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    renderPortraitPreview();
  };

  window.pxSetBackground = async (bgVal, btn) => {
    if (!pxState.sourceCanvas) return;
    document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    pxState.bgMode = bgVal;

    if (bgVal === 'original') {
      renderPortraitPreview();
      return;
    }

    if (pxState.bgRemovedCanvas) {
      renderPortraitPreview();
      return;
    }

    try {
      uiProgress(true, '🪄 Loading AI Background Remover...', 12);
      if (!pxState.removeBgFn) {
        const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
        pxState.removeBgFn = mod.removeBackground || mod.default;
      }

      // Extract current framed portrait before removing BG
      const prevMode = pxState.bgMode;
      pxState.bgMode = 'original';
      const cropCanvas = buildPortraitCanvas(720, 900);
      pxState.bgMode = prevMode;

      const blobIn = await canvasToBlob(cropCanvas, 'image/jpeg', 0.95);
      cropCanvas.width = 0; cropCanvas.height = 0;

      const fgBlob = await pxState.removeBgFn(blobIn, {
        model: 'isnet_fp16',
        output: { format: 'image/png', type: 'foreground' },
        progress: (key, cur, tot) => {
          if (tot > 0) {
            const pct = Math.min(96, Math.max(15, Math.round((cur / tot) * 100)));
            uiProgress(true, key.includes('fetch') ? `📥 Downloading BG AI (${pct}%)...` : `🪄 Removing background (${pct}%)...`, pct);
          }
        }
      });

      const fgImg = await blobToImage(fgBlob);
      const fgC = document.createElement('canvas');
      fgC.width = 720; fgC.height = 900;
      fgC.getContext('2d').drawImage(fgImg, 0, 0, 720, 900);
      pxState.bgRemovedCanvas = fgC;
      renderPortraitPreview();
      uiToast('✨ Background updated!');
    } catch (err) {
      console.error(err);
      pxState.bgMode = 'original';
      document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.pxbg === 'original'));
      uiToast('BG Remover failed — try again');
    } finally {
      uiProgress(false);
    }
  };

  window.pxOnZoomSlide = (val) => {
    pxState.zoom = parseFloat(val) || 1;
    pxState.bgRemovedCanvas = null;
    syncControlsUI();
    renderPortraitPreview();
  };

  window.pxOnAngleSlide = (val) => {
    pxState.angleDeg = parseFloat(val) || 0;
    pxState.bgRemovedCanvas = null;
    syncControlsUI();
    renderPortraitPreview();
  };

  window.pxOnBrightSlide = (val) => {
    pxState.brightness = Number(val) || 100;
    const el = document.getElementById('pxBrightVal');
    if (el) el.textContent = pxState.brightness + '%';
    renderPortraitPreview();
  };

  window.pxOnSharpSlide = (val) => {
    pxState.sharpness = Number(val) || 100;
    const el = document.getElementById('pxSharpVal');
    if (el) el.textContent = pxState.sharpness + '%';
    renderPortraitPreview();
  };

  window.pxClearAll = () => {
    pxState.sourceCanvas = null;
    pxState.bgRemovedCanvas = null;
    pxState.cropBox = null;
    pxState.zoom = 1;
    pxState.angleDeg = 0;
    const srcPrev = document.getElementById('pxSourceThumb');
    if (srcPrev) { srcPrev.src = ''; srcPrev.style.display = 'none'; }
    setStatusPill('Ready', '#38bdf8');
    syncControlsUI();
    renderPortraitPreview();
  };

  // ---------------- EXPORTS & SEND TO PASSPORT STUDIO ----------------
  window.pxDownload = async (format = 'jpg') => {
    if (!pxState.sourceCanvas) return;
    const out = buildPortraitCanvas(720, 900);
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const blob = await canvasToBlob(out, mime, 0.96);
    out.width = 0; out.height = 0;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pxState.fileName}-portrait.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    window.trackFeatureUsage?.('photoextract', 'download_' + format, 1);
    uiToast(`Downloaded HD ${format.toUpperCase()}!`);
  };

  window.pxDownload50KB = async () => {
    if (!pxState.sourceCanvas) return;
    const out = buildPortraitCanvas(420, 525);
    const target = 48 * 1024;
    let lo = 0.25, hi = 0.95, best = null;
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      const b = await canvasToBlob(out, 'image/jpeg', mid);
      if (b.size <= target) { best = b; lo = mid; }
      else hi = mid;
    }
    if (!best) best = await canvasToBlob(out, 'image/jpeg', 0.25);
    out.width = 0; out.height = 0;

    const url = URL.createObjectURL(best);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pxState.fileName}-form-50kb.jpg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    window.trackFeatureUsage?.('photoextract', 'download_50kb', 1);
    uiToast(`Downloaded ${(best.size / 1024).toFixed(1)} KB Form Photo!`);
  };

  window.pxSendToPassport = async () => {
    if (!pxState.sourceCanvas) return;
    const out = buildPortraitCanvas(720, 900);
    const blob = await canvasToBlob(out, 'image/jpeg', 0.96);
    out.width = 0; out.height = 0;
    const file = new File([blob], `${pxState.fileName}-portrait.jpg`, { type: 'image/jpeg' });

    window.switchTab?.('passportTab');
    const t0 = Date.now();
    while (typeof window.handlePassportPaste !== 'function' && Date.now() - t0 < 4000) {
      await new Promise((r) => setTimeout(r, 60));
    }
    if (typeof window.handlePassportPaste === 'function') {
      window.handlePassportPaste(file);
      uiToast('📸 Sent to Passport Photo Studio!');
    } else {
      uiToast('Passport Studio loading — try again');
    }
  };

  // ---------------- POINTER PAN ON PREVIEW CANVAS ----------------
  function initPhotoExtractEvents() {
    const drop = document.getElementById('pxDropZone');
    const input = document.getElementById('pxFileInput');
    const canvas = document.getElementById('pxPreviewCanvas');
    if (!drop || !input || !canvas) return;

    drop.addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => {
      if (e.target.files?.[0]) handlePhotoExtractUpload(e.target.files[0], input);
    });
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      if (e.dataTransfer?.files?.[0]) handlePhotoExtractUpload(e.dataTransfer.files[0], null);
    });

    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';

    canvas.addEventListener('pointerdown', (e) => {
      if (!pxState.sourceCanvas || !pxState.cropBox) return;
      pxState.drag = { x: e.clientX, y: e.clientY, cx: pxState.cropBox.cx, cy: pxState.cropBox.cy };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pxState.drag || !pxState.cropBox) return;
      const rect = canvas.getBoundingClientRect();
      const effW = (pxState.cropBox.halfW * 2) / pxState.zoom;
      const dx = ((e.clientX - pxState.drag.x) / rect.width) * effW;
      const dy = ((e.clientY - pxState.drag.y) / rect.width) * effW;
      pxState.cropBox.cx = pxState.drag.cx - dx;
      pxState.cropBox.cy = pxState.drag.cy - dy;
      pxState.bgRemovedCanvas = null;
      renderPortraitPreview();
    });

    canvas.addEventListener('pointerup', () => { pxState.drag = null; canvas.style.cursor = 'grab'; });
    canvas.addEventListener('pointercancel', () => { pxState.drag = null; canvas.style.cursor = 'grab'; });

    // Paste support when Photo Extractor tab is active
    window.addEventListener('paste', (e) => {
      if (!document.getElementById('photoExtractTab')?.classList.contains('active')) return;
      const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items || [];
      for (const item of items) {
        if (item.type.startsWith('image/') || item.type === 'application/pdf') {
          const f = item.getAsFile();
          if (f) { handlePhotoExtractUpload(f, null); break; }
        }
      }
    });

    syncControlsUI();
  }

  window.handlePhotoExtractUpload = (f) => handlePhotoExtractUpload(f, null);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPhotoExtractEvents);
  } else {
    initPhotoExtractEvents();
  }
})();
