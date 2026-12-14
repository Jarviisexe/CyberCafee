(function () {
  const MEDIAPIPE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
  const MEDIAPIPE_ESM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm';
  const BLAZEFACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

  const pxState = {
    sourceCanvas: null,
    bgRemovedCanvas: null,
    fileName: 'id-photo',
    cropBox: null,        // { cx, cy, halfW, halfH } in sourceCanvas coordinates
    angleDeg: 0,
    zoom: 1,
    filter: 'original',   // 'original' | 'studio' | 'bright' | 'bw'
    bgMode: 'original',   // 'original' | '#ffffff' | '#dbeafe' | 'transparent'
    brightness: 100,
    sharpness: 100,
    interacting: false,   // True while dragging/pinching -> fast 60 FPS preview!
    rafPending: false,
    hdTimer: null,
    mouseDrag: null,
    touchDrag: null,
    pinch: null,
    detector: null,
    detectorPromise: null,
    removeBgFn: null
  };

  const uiToast = (msg) => window.showToast?.(msg);
  const uiProgress = (open, text = '', pct = 0) => window.setProgress?.(open, text, pct);

  function setStatusPill(text, color = '#38bdf8') {
    const el = document.getElementById('pxStatusBadge');
    if (el) { el.textContent = text; el.style.color = color; }
  }

  // ---------------- MEDIAPIPE BLAZEFACE LAZY LOADER + BACKGROUND PRE-WARM ----------------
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
        console.warn('MediaPipe FaceDetector fallback:', err);
        return null;
      }
    })();

    return pxState.detectorPromise;
  }

  // Silently pre-warm FaceDetector as soon as user clicks ID Photo Extractor card!
  document.addEventListener('click', (e) => {
    if (e.target.closest('[onclick*="photoExtractTab"]')) {
      setTimeout(() => { ensureFaceDetector().catch(() => {}); }, 120);
    }
  }, true);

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

  // ---------------- FAST STAGE 1: PDF (WITH PASSWORD) OR IMAGE LOADER ----------------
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

    uiProgress(true, 'Rendering PDF...', 55);
    const page = await pdfDoc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    // Optimal 1800px cap: 2x faster PDF render while keeping extracted face razor sharp!
    const scale = Math.min(3.0, Math.max(1.8, 1800 / Math.max(vp1.width, vp1.height)));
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
    const maxDim = 1800;
    // Ultra-fast native GPU decode (3x faster than FileReader + base64!)
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(file);
        const sc = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(bmp.width * sc));
        c.height = Math.max(1, Math.round(bmp.height * sc));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close?.();
        return c;
      } catch {}
    }

    const dataUrl = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = (ev) => resolve(ev.target.result);
      r.onerror = () => reject(new Error('File read failed'));
      r.readAsDataURL(file);
    });
    const img = await loadImageFromSrc(dataUrl);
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

  // ---------------- ULTRA-FAST STAGE 2: 512px PROXY MEDIAPIPE FACE + EYE AI (~20ms!) ----------------
  async function detectWithMediaPipe(srcCanvas) {
    const detector = await ensureFaceDetector();
    if (!detector) return null;

    // Downscale to crisp 512px proxy -> 8x faster than running on full 1800px canvas!
    const proxyScale = Math.min(1, 512 / Math.max(srcCanvas.width, srcCanvas.height));
    const proxy = document.createElement('canvas');
    proxy.width = Math.max(64, Math.round(srcCanvas.width * proxyScale));
    proxy.height = Math.max(64, Math.round(srcCanvas.height * proxyScale));
    proxy.getContext('2d').drawImage(srcCanvas, 0, 0, proxy.width, proxy.height);

    const angles = [0, 90, 270, 180];
    for (const rot of angles) {
      const testProxy = rot === 0 ? proxy : rotateCanvasCW(proxy, rot);
      const res = detector.detect(testProxy);
      const dets = res?.detections || [];
      if (dets.length) {
        dets.sort((a, b) => {
          const sa = (a.categories?.[0]?.score || 0) * (a.boundingBox.width * a.boundingBox.height);
          const sb = (b.categories?.[0]?.score || 0) * (b.boundingBox.width * b.boundingBox.height);
          return sb - sa;
        });

        const best = dets[0];
        const bb = best.boundingBox;
        const kps = best.keypoints || [];

        let fineTiltDeg = 0;
        if (kps.length >= 2) {
          const p0 = { x: kps[0].x * testProxy.width, y: kps[0].y * testProxy.height };
          const p1 = { x: kps[1].x * testProxy.width, y: kps[1].y * testProxy.height };
          const leftEye = p0.x < p1.x ? p0 : p1;
          const rightEye = p0.x < p1.x ? p1 : p0;
          const deg = (Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * 180) / Math.PI;
          if (Math.abs(deg) <= 22) fineTiltDeg = -deg;
        }

        const finalSrc = rot === 0 ? srcCanvas : rotateCanvasCW(srcCanvas, rot);
        const sx = finalSrc.width / testProxy.width;
        const sy = finalSrc.height / testProxy.height;

        const cx = (bb.originX + bb.width * 0.5) * sx;
        const cy = (bb.originY + bb.height * 0.54) * sy;
        const targetW = Math.max(bb.width * sx * 1.62, bb.height * sy * 1.32);
        const targetH = targetW * 1.25;

        proxy.width = 0; proxy.height = 0;
        if (testProxy !== proxy) { testProxy.width = 0; testProxy.height = 0; }

        return {
          sourceCanvas: finalSrc,
          rotatedBy: rot,
          cropBox: { cx, cy, halfW: targetW / 2, halfH: targetH / 2 },
          angleDeg: Math.round(fineTiltDeg * 10) / 10,
          engine: 'mediapipe'
        };
      }
      if (testProxy !== proxy) { testProxy.width = 0; testProxy.height = 0; }
    }

    proxy.width = 0; proxy.height = 0;
    return null;
  }

  // ---------------- STAGE 3: GEMINI VISION DEEP BACKUP (FADED PHOTOCOPIES!) ----------------
  async function detectWithGeminiDeep(srcCanvas) {
    const sc = Math.min(1, 800 / Math.max(srcCanvas.width, srcCanvas.height));
    const tiny = document.createElement('canvas');
    tiny.width = Math.max(64, Math.round(srcCanvas.width * sc));
    tiny.height = Math.max(64, Math.round(srcCanvas.height * sc));
    tiny.getContext('2d').drawImage(srcCanvas, 0, 0, tiny.width, tiny.height);
    const b64 = tiny.toDataURL('image/jpeg', 0.80).split(',')[1];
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
    const W = srcCanvas.width, H = srcCanvas.height;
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

  // ---------------- RENDER PIPELINE (60 FPS INTERACTIVE + 720x900 HD FINAL) ----------------
  function applyStudioEnhancement(canvas, filterMode, brightPct, sharpPct) {
    if (filterMode === 'original' && brightPct === 100 && sharpPct === 100) return;

    const w = canvas.width, h = canvas.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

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

  function getFastCssFilter() {
    const b = pxState.brightness / 100;
    if (pxState.filter === 'bw') return `grayscale(1) contrast(1.15) brightness(${b})`;
    if (pxState.filter === 'bright') return `brightness(${(b * 1.1).toFixed(2)}) contrast(1.08)`;
    if (pxState.filter === 'studio') return `brightness(${(b * 1.06).toFixed(2)}) contrast(1.12) saturate(1.12)`;
    return b !== 1 ? `brightness(${b})` : 'none';
  }

  function drawPortraitDirect(canvas, fastMode = false) {
    const outW = fastMode ? 360 : 720;
    const outH = fastMode ? 450 : 900;
    if (canvas.width !== outW || canvas.height !== outH) {
      canvas.width = outW;
      canvas.height = outH;
    }

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, outW, outH);

    if (pxState.bgMode !== 'transparent') {
      ctx.fillStyle = pxState.bgMode === 'original' ? '#ffffff' : pxState.bgMode;
      ctx.fillRect(0, 0, outW, outH);
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = fastMode ? 'medium' : 'high';

    if (pxState.bgMode !== 'original' && pxState.bgRemovedCanvas) {
      ctx.save();
      if (fastMode) ctx.filter = getFastCssFilter();
      ctx.drawImage(pxState.bgRemovedCanvas, 0, 0, outW, outH);
      ctx.restore();
      if (!fastMode) applyStudioEnhancement(canvas, pxState.filter, pxState.brightness, pxState.sharpness);
      return;
    }

    if (!pxState.sourceCanvas || !pxState.cropBox) return;

    const { cx, cy, halfW } = pxState.cropBox;
    const effHalfW = halfW / pxState.zoom;
    const scale = outW / (effHalfW * 2);

    ctx.save();
    if (fastMode) ctx.filter = getFastCssFilter();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((pxState.angleDeg * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(pxState.sourceCanvas, -cx, -cy);
    ctx.restore();

    if (!fastMode) applyStudioEnhancement(canvas, pxState.filter, pxState.brightness, pxState.sharpness);
  }

  function buildExportCanvas(outW = 720, outH = 900) {
    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    drawPortraitDirect(out, false);
    return out;
  }

  function renderPortraitPreview(fastMode = false) {
    const canvas = document.getElementById('pxPreviewCanvas');
    const empty = document.getElementById('pxEmptyState');
    if (!canvas) return;

    if (!pxState.sourceCanvas) {
      canvas.style.display = 'none';
      if (empty) empty.style.display = 'flex';
      return;
    }

    drawPortraitDirect(canvas, fastMode);
    canvas.style.display = 'block';
    if (empty) empty.style.display = 'none';
  }

  // Smooth 60 FPS RAF scheduler during 2-finger pinch / drag + crisp HD settle on release!
  function schedulePreviewRender(interactive = false) {
    pxState.interacting = interactive;
    if (pxState.rafPending) return;
    pxState.rafPending = true;
    requestAnimationFrame(() => {
      pxState.rafPending = false;
      renderPortraitPreview(pxState.interacting);
    });
    clearTimeout(pxState.hdTimer);
    if (interactive) {
      pxState.hdTimer = setTimeout(() => {
        pxState.interacting = false;
        renderPortraitPreview(false);
      }, 130);
    }
  }

  function clearBgCutoutOnReframe() {
    if (pxState.bgRemovedCanvas) {
      pxState.bgRemovedCanvas = null;
      if (pxState.bgMode !== 'original') {
        pxState.bgMode = 'original';
        document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) =>
          b.classList.toggle('active', b.dataset.pxbg === 'original')
        );
      }
    }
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
    if (zSl) zSl.value = Math.min(3, Math.max(0.5, pxState.zoom)).toFixed(2);
    if (zVal) zVal.textContent = Math.round(pxState.zoom * 100) + '%';
    if (aSl) aSl.value = pxState.angleDeg.toFixed(1);
    if (aVal) aVal.textContent = `${pxState.angleDeg > 0 ? '+' : ''}${pxState.angleDeg.toFixed(1)}°`;
  }

  // Helper: convert screen-pixel delta (dx, dy) into rotated sourceCanvas delta
  function panCropBoxByScreenPx(dxScreen, dyScreen, rectWidth) {
    if (!pxState.cropBox || !rectWidth) return;
    const effW = (pxState.cropBox.halfW * 2) / pxState.zoom;
    const s = effW / rectWidth;
    const rad = (-pxState.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const rx = dxScreen * cos - dyScreen * sin;
    const ry = dxScreen * sin + dyScreen * cos;
    pxState.cropBox.cx -= rx * s;
    pxState.cropBox.cy -= ry * s;
  }

  // Helper: zoom smoothly around a specific screen point (clientX, clientY)
  function zoomAroundClientPoint(newZoom, clientX, clientY, rect) {
    if (!pxState.cropBox || !rect.width) return;
    const clamped = Math.max(0.35, Math.min(4.5, newZoom));
    const oldZoom = pxState.zoom;
    if (Math.abs(clamped - oldZoom) < 1e-4) return;

    const oxScreen = (clientX - rect.left) - rect.width / 2;
    const oyScreen = (clientY - rect.top) - rect.height / 2;
    const oldEffW = (pxState.cropBox.halfW * 2) / oldZoom;
    const newEffW = (pxState.cropBox.halfW * 2) / clamped;
    const diffScale = (oldEffW - newEffW) / rect.width;

    const rad = (-pxState.angleDeg * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const rx = oxScreen * cos - oyScreen * sin;
    const ry = oxScreen * sin + oyScreen * cos;

    pxState.cropBox.cx += rx * diffScale;
    pxState.cropBox.cy += ry * diffScale;
    pxState.zoom = clamped;
  }

  // ---------------- MAIN FAST UPLOAD HANDLER ----------------
  async function handlePhotoExtractUpload(file, inputEl = null) {
    if (!file) { if (inputEl) inputEl.value = ''; return; }
    const isPdf = file.type === 'application/pdf' || (file.name || '').toLowerCase().endsWith('.pdf');
    const isImg = !isPdf && (!file.type || file.type.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic)$/i.test(file.name || ''));
    if (!isPdf && !isImg) {
      if (inputEl) inputEl.value = '';
      return uiToast('Upload Aadhaar PDF, Photo, PAN, or Marksheet');
    }

    const t0 = performance.now();
    pxState.fileName = (file.name || 'id-photo').replace(/\.[^/.]+$/, '');
    pxState.bgRemovedCanvas = null;
    pxState.bgMode = 'original';
    document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) => b.classList.toggle('active', b.dataset.pxbg === 'original'));

    try {
      // Kick off MediaPipe loader in parallel while decoding file!
      const detectorReady = ensureFaceDetector();

      uiProgress(true, isPdf ? 'Reading PDF...' : 'Loading photo...', 15);
      let baseCanvas = isPdf ? await loadPdfToCanvas(file) : await loadImageToCanvas(file);
      if (inputEl) inputEl.value = '';
      if (!baseCanvas) return;

      // Optional Stage 1: Straighten angled phone card via DocAligner (DIRECT canvas, zero JPEG re-encode!)
      const autoFlatten = document.getElementById('pxFlattenCheck')?.checked !== false;
      if (!isPdf && autoFlatten && typeof window.docAlignerDetect === 'function' && typeof window.warpPerspectiveAsync === 'function') {
        uiProgress(true, '⚡ Straightening card (DocAligner)...', 38);
        const det = await window.docAlignerDetect(baseCanvas, false);
        if (det?.source === 'docaligner' && det.corners) {
          baseCanvas = await window.warpPerspectiveAsync(baseCanvas, det.corners);
        }
      }

      pxState.sourceCanvas = baseCanvas;
      pxState.zoom = 1;
      pxState.angleDeg = 0;

      // Stage 2: Fast 512px Proxy MediaPipe Face + Eye-Level Detection
      uiProgress(true, '🧠 Detecting face & aligning eyes...', 65);
      await detectorReady;
      let found = await detectWithMediaPipe(baseCanvas);

      // Stage 3: Automatic Gemini Vision Deep Backup if MediaPipe missed (faded B&W photocopy)
      if (!found) {
        uiProgress(true, '✨ Running Gemini AI Deep Detect...', 80);
        try {
          found = await detectWithGeminiDeep(baseCanvas);
        } catch (err) {
          console.warn('Gemini backup:', err);
        }
      }

      const ms = Math.round(performance.now() - t0);
      if (found) {
        pxState.sourceCanvas = found.sourceCanvas;
        pxState.cropBox = found.cropBox;
        pxState.angleDeg = found.angleDeg || 0;
        setStatusPill(
          found.engine === 'mediapipe' ? `⚡ Aligned (${ms}ms) • Pinch to Zoom` : '✨ Gemini Deep AI • Pinch to Zoom',
          '#34d399'
        );
        uiToast(found.engine === 'mediapipe' ? `⚡ Portrait ready (${ms}ms)! Pinch with 2 fingers to zoom` : '✨ Portrait extracted by Gemini AI!');
      } else {
        const s = Math.min(baseCanvas.width, baseCanvas.height) * 0.35;
        pxState.cropBox = { cx: baseCanvas.width / 2, cy: baseCanvas.height / 2, halfW: s * 0.8, halfH: s };
        setStatusPill('Pinch & Drag to Adjust', '#fbbf24');
        uiToast('Pinch with 2 fingers to zoom or click ✨ Gemini Deep Detect');
      }

      const srcPrev = document.getElementById('pxSourceThumb');
      if (srcPrev) {
        srcPrev.src = pxState.sourceCanvas.toDataURL('image/jpeg', 0.65);
        srcPrev.style.display = 'block';
      }

      syncControlsUI();
      renderPortraitPreview(false);
      window.trackFeatureUsage?.('photoextract', 'extract', 1, isPdf ? 'pdf' : 'image');
    } catch (err) {
      console.error('PhotoExtract error:', err);
      uiToast('Error: ' + (err.message || 'Could not process document'));
    } finally {
      if (inputEl) inputEl.value = '';
      uiProgress(false);
    }
  }

  // ---------------- CONTROLS & BACKGROUND REMOVAL ----------------
  window.pxRunGeminiDeep = async () => {
    if (!pxState.sourceCanvas) return;
    try {
      uiProgress(true, '✨ Gemini AI scanning for portrait...', 55);
      const found = await detectWithGeminiDeep(pxState.sourceCanvas);
      pxState.sourceCanvas = found.sourceCanvas;
      pxState.cropBox = found.cropBox;
      pxState.angleDeg = 0;
      pxState.zoom = 1;
      pxState.bgRemovedCanvas = null;
      setStatusPill('✨ Gemini Deep AI • Pinch to Zoom', '#34d399');
      syncControlsUI();
      renderPortraitPreview(false);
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
    renderPortraitPreview(false);
  };

  window.pxSetFilter = (mode, btn) => {
    pxState.filter = mode;
    document.querySelectorAll('#pxFilterGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    renderPortraitPreview(false);
  };

  window.pxSetBackground = async (bgVal, btn) => {
    if (!pxState.sourceCanvas) return;
    document.querySelectorAll('#pxBgGroup .pill-btn').forEach((b) => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    pxState.bgMode = bgVal;

    if (bgVal === 'original' || pxState.bgRemovedCanvas) {
      renderPortraitPreview(false);
      return;
    }

    try {
      uiProgress(true, '🪄 Loading AI Background Remover...', 12);
      if (!pxState.removeBgFn) {
        const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
        pxState.removeBgFn = mod.removeBackground || mod.default;
      }

      const prevMode = pxState.bgMode;
      pxState.bgMode = 'original';
      const cropCanvas = buildExportCanvas(720, 900);
      pxState.bgMode = prevMode;

      const blobIn = await canvasToBlob(cropCanvas, 'image/jpeg', 0.94);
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
      renderPortraitPreview(false);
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
    clearBgCutoutOnReframe();
    syncControlsUI();
    schedulePreviewRender(true);
  };

  window.pxOnAngleSlide = (val) => {
    pxState.angleDeg = parseFloat(val) || 0;
    clearBgCutoutOnReframe();
    syncControlsUI();
    schedulePreviewRender(true);
  };

  window.pxOnBrightSlide = (val) => {
    pxState.brightness = Number(val) || 100;
    const el = document.getElementById('pxBrightVal');
    if (el) el.textContent = pxState.brightness + '%';
    schedulePreviewRender(true);
  };

  window.pxOnSharpSlide = (val) => {
    pxState.sharpness = Number(val) || 100;
    const el = document.getElementById('pxSharpVal');
    if (el) el.textContent = pxState.sharpness + '%';
    schedulePreviewRender(true);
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
    renderPortraitPreview(false);
  };

  // ---------------- EXPORTS & SEND TO PASSPORT STUDIO ----------------
  window.pxDownload = async (format = 'jpg') => {
    if (!pxState.sourceCanvas) return;
    const out = buildExportCanvas(720, 900);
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
    const out = buildExportCanvas(420, 525);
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
    const out = buildExportCanvas(720, 900);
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

  // ---------------- 2-FINGER PINCH-TO-ZOOM + 1-FINGER PAN + MOUSE WHEEL ----------------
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
    canvas.style.userSelect = 'none';
    canvas.style.cursor = 'grab';

    // Update hint text under toolbar
    const metaEl = document.querySelector('#photoExtractTab .studio-meta');
    if (metaEl) metaEl.textContent = '1-Finger Drag to Move • 2-Finger Pinch (or Scroll) to Zoom • 720×900 HD';

    // --- TOUCH EVENTS: 1-FINGER DRAG + 2-FINGER PINCH-TO-ZOOM & PAN ---
    canvas.addEventListener('touchstart', (e) => {
      if (!pxState.sourceCanvas || !pxState.cropBox) return;
      e.preventDefault();
      clearBgCutoutOnReframe();

      if (e.touches.length === 1) {
        pxState.pinch = null;
        pxState.touchDrag = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      } else if (e.touches.length === 2) {
        pxState.touchDrag = null;
        const t0 = e.touches[0], t1 = e.touches[1];
        pxState.pinch = {
          dist: Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
          midX: (t0.clientX + t1.clientX) / 2,
          midY: (t0.clientY + t1.clientY) / 2
        };
      }
    }, { passive: false });

    canvas.addEventListener('touchmove', (e) => {
      if (!pxState.sourceCanvas || !pxState.cropBox) return;
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();

      if (e.touches.length === 1 && pxState.touchDrag) {
        const tx = e.touches[0].clientX;
        const ty = e.touches[0].clientY;
        panCropBoxByScreenPx(tx - pxState.touchDrag.x, ty - pxState.touchDrag.y, rect.width);
        pxState.touchDrag.x = tx;
        pxState.touchDrag.y = ty;
        schedulePreviewRender(true);
      } else if (e.touches.length === 2 && pxState.pinch) {
        const t0 = e.touches[0], t1 = e.touches[1];
        const curDist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const curMidX = (t0.clientX + t1.clientX) / 2;
        const curMidY = (t0.clientY + t1.clientY) / 2;

        // 1) Pan by 2-finger midpoint shift
        panCropBoxByScreenPx(curMidX - pxState.pinch.midX, curMidY - pxState.pinch.midY, rect.width);

        // 2) Zoom around the exact 2-finger midpoint
        const newZoom = pxState.zoom * (curDist / pxState.pinch.dist);
        zoomAroundClientPoint(newZoom, curMidX, curMidY, rect);

        pxState.pinch.dist = curDist;
        pxState.pinch.midX = curMidX;
        pxState.pinch.midY = curMidY;

        syncControlsUI();
        schedulePreviewRender(true);
      }
    }, { passive: false });

    canvas.addEventListener('touchend', (e) => {
      if (e.touches.length === 1) {
        pxState.pinch = null;
        pxState.touchDrag = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      } else if (e.touches.length === 0) {
        pxState.touchDrag = null;
        pxState.pinch = null;
        pxState.interacting = false;
        clearTimeout(pxState.hdTimer);
        renderPortraitPreview(false); // Settle to crisp 720x900 HD!
      }
    }, { passive: false });

    canvas.addEventListener('touchcancel', () => {
      pxState.touchDrag = null;
      pxState.pinch = null;
      pxState.interacting = false;
      renderPortraitPreview(false);
    });

    // --- DESKTOP MOUSE DRAG & SCROLL WHEEL ZOOM ---
    canvas.addEventListener('mousedown', (e) => {
      if (!pxState.sourceCanvas || !pxState.cropBox || e.button !== 0) return;
      clearBgCutoutOnReframe();
      pxState.mouseDrag = { x: e.clientX, y: e.clientY };
      canvas.style.cursor = 'grabbing';
    });

    window.addEventListener('mousemove', (e) => {
      if (!pxState.mouseDrag || !pxState.cropBox) return;
      const rect = canvas.getBoundingClientRect();
      panCropBoxByScreenPx(e.clientX - pxState.mouseDrag.x, e.clientY - pxState.mouseDrag.y, rect.width);
      pxState.mouseDrag.x = e.clientX;
      pxState.mouseDrag.y = e.clientY;
      schedulePreviewRender(true);
    });

    window.addEventListener('mouseup', () => {
      if (!pxState.mouseDrag) return;
      pxState.mouseDrag = null;
      canvas.style.cursor = 'grab';
      pxState.interacting = false;
      clearTimeout(pxState.hdTimer);
      renderPortraitPreview(false);
    });

    canvas.addEventListener('wheel', (e) => {
      if (!pxState.sourceCanvas || !pxState.cropBox) return;
      e.preventDefault();
      clearBgCutoutOnReframe();
      const rect = canvas.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      zoomAroundClientPoint(pxState.zoom * factor, e.clientX, e.clientY, rect);
      syncControlsUI();
      schedulePreviewRender(true);
    }, { passive: false });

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
