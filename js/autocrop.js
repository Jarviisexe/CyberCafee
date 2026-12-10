(function () {
  const MODEL_URL = '/models/docaligner-lcnet100.onnx';
  const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
  const CACHE_NAME = 'docstudio-docaligner-v1';
  const INPUT_SIZE = 256;

  let _ortSession = null;
  let _loadingPromise = null;
  let _modelMissing = false;

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (window.ort) return resolve();
      const existing = document.querySelector(`script[src="${src}"]`);
      if (existing) {
        existing.addEventListener('load', resolve);
        existing.addEventListener('error', reject);
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Failed to load ONNX Runtime'));
      document.head.appendChild(s);
    });
  }

  async function fetchModelBytes(onProgress) {
    // 1. Check browser Cache API first (instant 0ms load after first visit!)
    try {
      if ('caches' in window) {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(MODEL_URL);
        if (cached) {
          return new Uint8Array(await cached.arrayBuffer());
        }
      }
    } catch {}

    // 2. Download from your own Cloudflare static assets (/models/docaligner-lcnet100.onnx)
    const res = await fetch(MODEL_URL);
    if (!res.ok) {
      if (res.status === 404) _modelMissing = true;
      throw new Error(res.status === 404 ? 'MODEL_404' : `HTTP ${res.status}`);
    }

    const total = Number(res.headers.get('content-length')) || 4767987;
    let bytes;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (onProgress) onProgress(Math.min(95, Math.round((received / total) * 100)));
      }
      bytes = new Uint8Array(received);
      let off = 0;
      for (const ch of chunks) { bytes.set(ch, off); off += ch.length; }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
    }

    // Save into Cache API so next time it opens offline in 0ms!
    try {
      if ('caches' in window) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(MODEL_URL, new Response(bytes.slice().buffer, {
          headers: { 'Content-Type': 'application/octet-stream' }
        }));
      }
    } catch {}

    return bytes;
  }

  async function ensureDocAlignerSession(showLoader = false) {
    if (_ortSession) return _ortSession;
    if (_loadingPromise) return _loadingPromise;

    _loadingPromise = (async () => {
      try {
        if (showLoader) setProgress(true, '⚡ Loading DocAligner AI (One-time 4.5 MB)...', 15);
        await loadScriptOnce(ORT_CDN + 'ort.min.js');

        // Single-threaded SIMD WASM: 100% compatible with Android, iOS Safari & Desktop without COOP headers
        window.ort.env.wasm.wasmPaths = ORT_CDN;
        window.ort.env.wasm.numThreads = 1;
        window.ort.env.wasm.simd = true;
        window.ort.env.logLevel = 'error';

        const modelBytes = await fetchModelBytes((pct) => {
          if (showLoader) setProgress(true, `📥 Caching DocAligner AI (${pct}%)...`, Math.max(15, pct));
        });

        if (showLoader) setProgress(true, '⚡ Initializing DocAligner Neural Engine...', 96);
        _ortSession = await window.ort.InferenceSession.create(modelBytes, {
          executionProviders: ['wasm'],
          graphOptimizationLevel: 'all'
        });
        _modelMissing = false;
        return _ortSession;
      } catch (err) {
        _loadingPromise = null;
        throw err;
      }
    })();

    return _loadingPromise;
  }

  // Preprocess: resize to 256x256, NCHW Float32 normalized by /255.0
  function buildInputTensor(img, useBgr = true) {
    const c = document.createElement('canvas');
    c.width = INPUT_SIZE;
    c.height = INPUT_SIZE;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, INPUT_SIZE, INPUT_SIZE);
    const rgba = ctx.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
    c.width = 0; c.height = 0;

    const plane = INPUT_SIZE * INPUT_SIZE;
    const floatData = new Float32Array(3 * plane);
    const inv255 = 1 / 255;

    for (let i = 0; i < plane; i++) {
      const p = i * 4;
      const r = rgba[p] * inv255;
      const g = rgba[p + 1] * inv255;
      const b = rgba[p + 2] * inv255;
      if (useBgr) {
        floatData[i] = b;
        floatData[plane + i] = g;
        floatData[2 * plane + i] = r;
      } else {
        floatData[i] = r;
        floatData[plane + i] = g;
        floatData[2 * plane + i] = b;
      }
    }
    return new window.ort.Tensor('float32', floatData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
  }

  // Sub-pixel connected-component centroid decoding for DocAligner 4-channel heatmaps
  function decodeHeatmaps(outTensor, origW, origH) {
    const dims = outTensor.dims; // [1, 4, H, W]
    if (!dims || dims.length !== 4 || dims[1] < 4) return null;

    const hmH = dims[2];
    const hmW = dims[3];
    const plane = hmH * hmW;
    const data = outTensor.data;

    const pts = [];
    let minConf = 1;
    let sumConf = 0;

    for (let ch = 0; ch < 4; ch++) {
      const base = ch * plane;
      let maxVal = -Infinity;
      let peakIdx = 0;

      for (let i = 0; i < plane; i++) {
        const v = data[base + i];
        if (v > maxVal) { maxVal = v; peakIdx = i; }
      }

      if (maxVal < 0.14) return null;
      minConf = Math.min(minConf, maxVal);
      sumConf += maxVal;

      // BFS around peak to compute intensity-weighted sub-pixel centroid of corner blob
      const thresh = Math.max(0.10, Math.min(0.30, maxVal * 0.45));
      const visited = new Uint8Array(plane);
      const queue = [peakIdx];
      visited[peakIdx] = 1;

      let head = 0;
      let wSum = 0, xSum = 0, ySum = 0;

      while (head < queue.length) {
        const idx = queue[head++];
        const val = data[base + idx];
        const px = idx % hmW;
        const py = (idx / hmW) | 0;

        wSum += val;
        xSum += px * val;
        ySum += py * val;

        if (px > 0 && !visited[idx - 1] && data[base + idx - 1] >= thresh) {
          visited[idx - 1] = 1; queue.push(idx - 1);
        }
        if (px + 1 < hmW && !visited[idx + 1] && data[base + idx + 1] >= thresh) {
          visited[idx + 1] = 1; queue.push(idx + 1);
        }
        if (py > 0 && !visited[idx - hmW] && data[base + idx - hmW] >= thresh) {
          visited[idx - hmW] = 1; queue.push(idx - hmW);
        }
        if (py + 1 < hmH && !visited[idx + hmW] && data[base + idx + hmW] >= thresh) {
          visited[idx + hmW] = 1; queue.push(idx + hmW);
        }
      }

      const cx = wSum > 0 ? xSum / wSum : (peakIdx % hmW);
      const cy = wSum > 0 ? ySum / wSum : ((peakIdx / hmW) | 0);

      pts.push({
        x: Math.max(0, Math.min(origW, ((cx + 0.5) / hmW) * origW)),
        y: Math.max(0, Math.min(origH, ((cy + 0.5) / hmH) * origH))
      });
    }

    const ordered = orderQuad(pts);
    const area = polyArea(ordered);
    if (area < origW * origH * 0.04 || area > origW * origH * 0.998) return null;

    return { corners: ordered, minConf, avgConf: sumConf / 4 };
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

  // Gentle ±2% micro-snapper to trim thin lamination plastic rim / dark border halo cleanly
  function polishDocAlignerEdges(img, corners) {
    const W = img.width, H = img.height;
    const scale = Math.min(1, 640 / Math.max(W, H));
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, aw, ah);
    const data = ctx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    const sampleLum = (x, y) => {
      const ix = Math.max(0, Math.min(aw - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(ah - 1, Math.round(y)));
      const p = (iy * aw + ix) * 4;
      return 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    };

    const q = corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;

    const snappedLines = [];
    const maxShiftOut = Math.max(4, Math.round(Math.min(aw, ah) * 0.015));
    const maxShiftIn = Math.max(6, Math.round(Math.min(aw, ah) * 0.024));

    for (let e = 0; e < 4; e++) {
      const p1 = q[e], p2 = q[(e + 1) % 4];
      const ex = p2.x - p1.x, ey = p2.y - p1.y;
      const len = Math.hypot(ex, ey);
      if (len < 24) { snappedLines.push([p1, p2]); continue; }

      let nx = -ey / len, ny = ex / len;
      if (nx * (cx - (p1.x + p2.x) / 2) + ny * (cy - (p1.y + p2.y) / 2) < 0) {
        nx = -nx; ny = -ny;
      }

      let bestOffset = 0, bestScore = -1;
      for (let d = -maxShiftOut; d <= maxShiftIn; d++) {
        const grads = [];
        let darkIn = 0;
        for (let s = 0; s < 24; s++) {
          const t = 0.10 + (s / 23) * 0.80;
          const sx = p1.x + ex * t + nx * d;
          const sy = p1.y + ey * t + ny * d;
          if (sx < 3 || sx >= aw - 3 || sy < 3 || sy >= ah - 3) continue;
          const lIn = sampleLum(sx + nx * 2, sy + ny * 2);
          const lOut = sampleLum(sx - nx * 2, sy - ny * 2);
          if (lIn < 100) darkIn++;
          grads.push(Math.abs(lIn - lOut) * (lIn > lOut + 10 && lIn > 150 ? 1.18 : 1.0));
        }
        if (grads.length < 10) continue;
        if (d > 2 && darkIn / grads.length > 0.30) break;
        grads.sort((a, b) => a - b);
        const med = grads[Math.floor(grads.length * 0.56)];
        const score = med * (0.82 + 0.18 * (1 - Math.abs(d) / (maxShiftOut + maxShiftIn + 10)));
        if (score > bestScore) { bestScore = score; bestOffset = d; }
      }

      const shift = bestScore >= 16 ? bestOffset + 0.5 : 0;
      snappedLines.push([
        { x: p1.x + nx * shift, y: p1.y + ny * shift },
        { x: p2.x + nx * shift, y: p2.y + ny * shift }
      ]);
    }

    const refined = [];
    for (let i = 0; i < 4; i++) {
      const pt = intersectLines(
        snappedLines[(i + 3) % 4][0], snappedLines[(i + 3) % 4][1],
        snappedLines[i][0], snappedLines[i][1]
      );
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return corners;
      refined.push({
        x: Math.max(0, Math.min(W, pt.x / scale)),
        y: Math.max(0, Math.min(H, pt.y / scale))
      });
    }

    const a0 = polyArea(corners), a1 = polyArea(refined);
    if (a1 < a0 * 0.80 || a1 > a0 * 1.18) return corners;
    return orderQuad(refined);
  }

  // Main Public Function: Instant (~0.05s) Offline DocAligner ONNX Corner Detection!
  async function docAlignerDetect(img, showFirstLoad = true) {
    try {
      const session = await ensureDocAlignerSession(showFirstLoad);
      const inputName = session.inputNames[0];
      const outputName = session.outputNames[0];

      // Run with BGR (official DocAligner OpenCV format)
      const tensorBgr = buildInputTensor(img, true);
      const resBgr = await session.run({ [inputName]: tensorBgr });
      let best = decodeHeatmaps(resBgr[outputName], img.width, img.height);

      // Self-check RGB only if BGR confidence is weak (< 0.35)
      if (!best || best.minConf < 0.35) {
        const tensorRgb = buildInputTensor(img, false);
        const resRgb = await session.run({ [inputName]: tensorRgb });
        const cand = decodeHeatmaps(resRgb[outputName], img.width, img.height);
        if (cand && (!best || cand.avgConf > best.avgConf)) best = cand;
      }

      if (best && best.corners) {
        const polished = polishDocAlignerEdges(img, best.corners);
        return { corners: polished, source: 'docaligner', confidence: best.avgConf };
      }
    } catch (err) {
      console.warn('DocAligner error:', err?.message || err);
      if (err?.message === 'MODEL_404' || _modelMissing) {
        return {
          corners: getDefaultCorners(img, 0.01),
          source: 'missing',
          errorMsg: '⚠️ Upload models/docaligner-lcnet100.onnx to GitHub!'
        };
      }
    }

    // Fallback to local Web-Worker detector if document wasn't detected
    if (typeof detectCardCornersAsync === 'function') {
      try {
        const loc = await detectCardCornersAsync(img);
        if (loc?.corners) return { corners: loc.corners, source: 'fallback' };
      } catch {}
    }

    return { corners: getDefaultCorners(img, 0.01), source: 'full' };
  }

  // Upgrade Crop Modal "Auto" button to use Instant DocAligner AI!
  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      const det = await docAlignerDetect(state.cropImg, true);
      state.corners = det.corners;
      zoomToCropBox();
      if (det.source === 'docaligner') {
        showToast('⚡ DocAligner AI corners locked!');
      } else if (det.errorMsg) {
        showToast(det.errorMsg);
      } else {
        showToast('Auto-crop applied');
      }
    } catch (err) {
      console.error(err);
    } finally {
      setProgress(false);
    }
  };

  // Also upgrade Multi-Page tab's detectCardCornersAsync seamlessly to DocAligner!
  const _origDetectAsync = window.detectCardCornersAsync;
  window.detectCardCornersAsync = async function (img) {
    if (!_modelMissing) {
      const det = await docAlignerDetect(img, false);
      if (det?.source === 'docaligner' && det.corners) {
        return { corners: det.corners };
      }
    }
    return typeof _origDetectAsync === 'function' ? _origDetectAsync(img) : { corners: getDefaultCorners(img, 0.02) };
  };

  // Pre-warm DocAligner silently in background when user opens Aadhaar or Multi-Page tab!
  function prewarmDocAligner() {
    if (_ortSession || _loadingPromise || _modelMissing) return;
    ensureDocAlignerSession(false).catch(() => {});
  }

  document.addEventListener('click', (e) => {
    const card = e.target.closest('[onclick*="aadhaarTab"], [onclick*="multiTab"]');
    if (card) setTimeout(prewarmDocAligner, 250);
  }, true);

  window.docAlignerDetect = docAlignerDetect;
  window.prewarmDocAligner = prewarmDocAligner;
})();
