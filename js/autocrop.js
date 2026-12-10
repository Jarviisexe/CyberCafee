(function () {
  let _workerFailed = false;

  function isImageFile(f) {
    if (!f) return false;
    if (!f.type) return true;
    if (f.type.startsWith('image/')) return true;
    return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || '');
  }

  function getAuthToken() {
    try {
      return localStorage.getItem('docstudio_token') || sessionStorage.getItem('docstudio_token') || '';
    } catch {
      return '';
    }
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
    return c.toDataURL('image/jpeg', 0.72).split(',')[1];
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

  // ---------------- SELF-CONTAINED FAST FALLBACK WARP & FILTER (NEVER STICKS) ----------------
  function solveHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const sx = src[i].x, sy = src[i].y, dx = dst[i].x, dy = dst[i].y;
      A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]); b.push(dx);
      A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]); b.push(dy);
    }
    const n = 8;
    for (let i = 0; i < n; i++) {
      let maxR = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[maxR][i])) maxR = r;
      [A[i], A[maxR]] = [A[maxR], A[i]];
      [b[i], b[maxR]] = [b[maxR], b[i]];
      const piv = A[i][i] || 1e-10;
      for (let c = i; c < n; c++) A[i][c] /= piv;
      b[i] /= piv;
      for (let r = 0; r < n; r++) {
        if (r === i) continue;
        const f = A[r][i];
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
  }

  function fastLocalWarp(img, corners, targetW = null, targetH = null) {
    const [tl, tr, br, bl] = corners;
    const avgW = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) / 2;
    const avgH = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) / 2;
    const ratio = avgW / Math.max(1, avgH);

    let dstW = targetW, dstH = targetH;
    if (!dstW || !dstH) {
      if (ratio >= 1) { dstW = 1050; dstH = Math.max(120, Math.round(1050 / ratio)); }
      else { dstH = 1050; dstW = Math.max(120, Math.round(1050 * ratio)); }
    }

    const srcC = document.createElement('canvas');
    srcC.width = img.width; srcC.height = img.height;
    srcC.getContext('2d').drawImage(img, 0, 0);
    const srcD = srcC.getContext('2d').getImageData(0, 0, img.width, img.height).data;
    const sw = img.width, sh = img.height;
    srcC.width = 0; srcC.height = 0;

    const dstC = document.createElement('canvas');
    dstC.width = dstW; dstC.height = dstH;
    const dctx = dstC.getContext('2d');
    const outImg = dctx.createImageData(dstW, dstH);
    const dstD = outImg.data;

    const H = solveHomography(
      [{ x: 0, y: 0 }, { x: dstW - 1, y: 0 }, { x: dstW - 1, y: dstH - 1 }, { x: 0, y: dstH - 1 }],
      corners
    );

    for (let y = 0; y < dstH; y++) {
      for (let x = 0; x < dstW; x++) {
        const w = H[6] * x + H[7] * y + 1;
        const sx = (H[0] * x + H[1] * y + H[2]) / w;
        const sy = (H[3] * x + H[4] * y + H[5]) / w;
        const di = (y * dstW + x) * 4;
        if (sx >= 0 && sx < sw - 1 && sy >= 0 && sy < sh - 1) {
          const x0 = sx | 0, y0 = sy | 0;
          const fx = sx - x0, fy = sy - y0;
          const i00 = (y0 * sw + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + sw * 4;
          const i11 = i01 + 4;
          const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
          dstD[di]     = srcD[i00] * w00 + srcD[i10] * w10 + srcD[i01] * w01 + srcD[i11] * w11;
          dstD[di + 1] = srcD[i00 + 1] * w00 + srcD[i10 + 1] * w10 + srcD[i01 + 1] * w01 + srcD[i11 + 1] * w11;
          dstD[di + 2] = srcD[i00 + 2] * w00 + srcD[i10 + 2] * w10 + srcD[i01 + 2] * w01 + srcD[i11 + 2] * w11;
          dstD[di + 3] = 255;
        } else {
          dstD[di] = dstD[di + 1] = dstD[di + 2] = 255;
          dstD[di + 3] = 255;
        }
      }
    }
    dctx.putImageData(outImg, 0, 0);
    return dstC;
  }

  function fastLocalFilter(warpedCanvas, filterMode, contrast = 1.15) {
    const w = warpedCanvas.width, h = warpedCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d');
    ctx.drawImage(warpedCanvas, 0, 0);
    if (filterMode === 'original') return out;

    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2];
      if (filterMode === 'bw') {
        let v = (0.299 * r + 0.587 * g + 0.114 * b);
        v = (v - 128) * (contrast * 1.45) + 142;
        v = v > 215 ? 255 : Math.max(0, Math.min(255, v));
        d[i] = d[i + 1] = d[i + 2] = v;
      } else if (filterMode === 'bright') {
        d[i]     = Math.max(0, Math.min(255, (r - 128) * contrast + 148));
        d[i + 1] = Math.max(0, Math.min(255, (g - 128) * contrast + 148));
        d[i + 2] = Math.max(0, Math.min(255, (b - 128) * contrast + 148));
      } else {
        // magic / CamScanner crisp clean
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const boost = lum > 175 ? 1.12 : 1.03;
        d[i]     = Math.max(0, Math.min(255, ((r - 122) * contrast + 132) * boost));
        d[i + 1] = Math.max(0, Math.min(255, ((g - 122) * contrast + 132) * boost));
        d[i + 2] = Math.max(0, Math.min(255, ((b - 122) * contrast + 132) * boost));
      }
    }
    ctx.putImageData(imgData, 0, 0);
    return out;
  }

  function withTimeout(promise, ms) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('TIMEOUT')), ms);
      promise.then(
        (v) => { clearTimeout(t); resolve(v); },
        (e) => { clearTimeout(t); reject(e); }
      );
    });
  }

  async function safeWarp(img, corners, targetW = null, targetH = null) {
    if (!_workerFailed && typeof window._origWarpAsync === 'function') {
      try {
        return await withTimeout(window._origWarpAsync(img, corners, targetW, targetH), 1400);
      } catch {
        _workerFailed = true;
      }
    }
    return fastLocalWarp(img, corners, targetW, targetH);
  }

  async function safeFilter(warpedCanvas, filterMode, contrast) {
    if (!_workerFailed && typeof window._origFilterAsync === 'function') {
      try {
        return await withTimeout(window._origFilterAsync(warpedCanvas, filterMode, contrast), 1400);
      } catch {
        _workerFailed = true;
      }
    }
    return fastLocalFilter(warpedCanvas, filterMode, contrast);
  }

  // ---------------- INSTANT (<30ms) DUAL-CUE STRONG CARD DETECTOR ----------------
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

  function instantStrongLocalDetect(img) {
    const W = img.width, H = img.height;
    const scale = Math.min(1, 220 / Math.max(W, H));
    const aw = Math.max(48, Math.round(W * scale));
    const ah = Math.max(48, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, aw, ah);
    const data = ctx.getImageData(0, 0, aw, ah).data;

    // Sample outer perimeter to learn background color
    const bgR = [], bgG = [], bgB = [];
    const addSample = (x, y) => {
      const i = (y * aw + x) * 4;
      bgR.push(data[i]); bgG.push(data[i + 1]); bgB.push(data[i + 2]);
    };
    for (let x = 0; x < aw; x += 3) { addSample(x, 1); addSample(x, ah - 2); }
    for (let y = 0; y < ah; y += 3) { addSample(1, y); addSample(aw - 2, y); }
    bgR.sort((a, b) => a - b); bgG.sort((a, b) => a - b); bgB.sort((a, b) => a - b);
    const mR = bgR[bgR.length >> 1], mG = bgG[bgG.length >> 1], mB = bgB[bgB.length >> 1];

    // Measure background color spread
    let spreadSum = 0;
    for (let k = 0; k < bgR.length; k++) {
      spreadSum += Math.abs(bgR[k] - mR) + Math.abs(bgG[k] - mG) + Math.abs(bgB[k] - mB);
    }
    const bgSpread = spreadSum / Math.max(1, bgR.length);
    const thresh = Math.max(38, Math.min(115, bgSpread * 1.65 + 24));

    // Mark foreground pixels (different from background OR bright paper when background is dark)
    const mask = new Uint8Array(aw * ah);
    const bgLum = 0.299 * mR + 0.587 * mG + 0.114 * mB;
    for (let y = 2; y < ah - 2; y++) {
      for (let x = 2; x < aw - 2; x++) {
        const i = (y * aw + x) * 4;
        const diff = Math.abs(data[i] - mR) + Math.abs(data[i + 1] - mG) + Math.abs(data[i + 2] - mB);
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (diff > thresh || (bgLum < 120 && lum > bgLum + 45)) {
          mask[y * aw + x] = 1;
        }
      }
    }

    // Flood-fill largest foreground blob near center
    const visited = new Uint8Array(aw * ah);
    let bestBlob = null, bestScore = 0;
    const cx = aw >> 1, cy = ah >> 1;

    for (let sy = Math.floor(ah * 0.2); sy < Math.floor(ah * 0.8); sy += 4) {
      for (let sx = Math.floor(aw * 0.2); sx < Math.floor(aw * 0.8); sx += 4) {
        const idx0 = sy * aw + sx;
        if (!mask[idx0] || visited[idx0]) continue;

        const q = [idx0];
        visited[idx0] = 1;
        const pts = [];
        let head = 0, touchesCenter = 0;

        while (head < q.length) {
          const cur = q[head++];
          const px = cur % aw, py = (cur / aw) | 0;
          pts.push([px, py]);
          if (Math.abs(px - cx) < aw * 0.18 && Math.abs(py - cy) < ah * 0.18) touchesCenter = 1;

          const nbs = [cur - 1, cur + 1, cur - aw, cur + aw];
          for (let k = 0; k < 4; k++) {
            const ni = nbs[k];
            if (ni >= 0 && ni < aw * ah && mask[ni] && !visited[ni]) {
              const nx = ni % aw;
              if (Math.abs(nx - px) <= 1) {
                visited[ni] = 1;
                q.push(ni);
              }
            }
          }
        }

        const score = pts.length * (touchesCenter ? 2 : 0.6);
        if (score > bestScore && pts.length > aw * ah * 0.10) {
          bestScore = score;
          bestBlob = pts;
        }
      }
    }

    if (bestBlob && bestBlob.length < aw * ah * 0.94) {
      let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
      let tl = [0, 0], br = [aw - 1, ah - 1], tr = [aw - 1, 0], bl = [0, ah - 1];
      for (let i = 0; i < bestBlob.length; i++) {
        const [x, y] = bestBlob[i];
        const s = x + y, d = x - y;
        if (s < minSum) { minSum = s; tl = [x, y]; }
        if (s > maxSum) { maxSum = s; br = [x, y]; }
        if (d > maxDiff) { maxDiff = d; tr = [x, y]; }
        if (d < minDiff) { minDiff = d; bl = [x, y]; }
      }

      const rawQuad = orderQuad([
        { x: tl[0] / scale, y: tl[1] / scale },
        { x: tr[0] / scale, y: tr[1] / scale },
        { x: br[0] / scale, y: br[1] / scale },
        { x: bl[0] / scale, y: bl[1] / scale }
      ]);

      const area = polyArea(rawQuad);
      if (area >= W * H * 0.12 && area <= W * H * 0.97) {
        return snapQuadToSharpEdges(img, rawQuad);
      }
    }

    return getDefaultCorners(img, 0.015);
  }

  // ---------------- GEMINI AI 4-CORNER DETECTION (FAST 4.5s TIMEOUT) ----------------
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
        const timer = setTimeout(() => controller.abort(), 4500);

        const headers = { 'Content-Type': 'application/json' };
        const token = getAuthToken();
        if (token) headers['Authorization'] = 'Bearer ' + token;

        const res = await fetch('/api/auto-crop', {
          method: 'POST',
          credentials: 'same-origin',
          headers,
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

    // Instant (~25ms) strong local detector + edge snapper
    return { corners: instantStrongLocalDetect(img), source: 'local' };
  }

  // ---------------- AADHAAR (A4) INSTANT UPLOAD & AI RE-CROP ----------------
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
          state[target].warpedCanvas = await safeWarp(img, det.corners);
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
        state[side].warpedCanvas = await safeWarp(state[side].rawImg, det.corners);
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

  // ---------------- MULTI-PAGE INSTANT + OPTIONAL AI UPLOAD ----------------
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
        const img = await readFileToResizedImg(batch[i], 1400);

        const rawC = document.createElement('canvas');
        rawC.width = img.width; rawC.height = img.height;
        rawC.getContext('2d').drawImage(img, 0, 0);
        const rawBlob = await canvasToBlob(rawC, 'image/jpeg', 0.92);
        rawC.width = 0; rawC.height = 0;

        const det = await detectSmartCorners(img, 'document', false);
        const warped = await safeWarp(img, det.corners);
        const warpedBlob = await canvasToBlob(warped, 'image/jpeg', 0.92);
        const clean = await safeFilter(warped, state.multiFilter || 'magic', 1.15);
        const cleanBlob = await canvasToBlob(clean, 'image/jpeg', 0.90);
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

  // ---------------- SAFE HOOKS & WATCHDOG ----------------
  function initGeminiAutoCrop() {
    // Wrap core.js Web-Worker functions with 1.4s never-stuck watchdog!
    if (typeof window.warpPerspectiveAsync === 'function' && !window._origWarpAsync) {
      window._origWarpAsync = window.warpPerspectiveAsync;
      window.warpPerspectiveAsync = (img, corners, tw, th) => safeWarp(img, corners, tw, th);
    }
    if (typeof window.applyScanFilterAsync === 'function' && !window._origFilterAsync) {
      window._origFilterAsync = window.applyScanFilterAsync;
      window.applyScanFilterAsync = (c, mode, contrast) => safeFilter(c, mode, contrast);
    }
    if (typeof window.detectCardCornersAsync === 'function' && !window._origDetectAsync) {
      window._origDetectAsync = window.detectCardCornersAsync;
      window.detectCardCornersAsync = async (img) => ({ corners: instantStrongLocalDetect(img) });
    }

    // Add optional "✨ AI" toggle (unchecked by default so uploads are INSTANT!) + "✨ AI Tight Crop" button
    const autoSetLabel = document.getElementById('autoSetCheck')?.closest('label');
    if (autoSetLabel && !document.getElementById('aiAutoCropCheck')) {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;align-items:center;gap:10px;';
      autoSetLabel.parentNode.insertBefore(wrap, autoSetLabel);
      wrap.appendChild(autoSetLabel);

      const aiLbl = document.createElement('label');
      aiLbl.className = 'inline-check';
      aiLbl.title = 'Turn ON for cloud Gemini AI on upload (OFF = instant local crop)';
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

    // Crop Modal "Auto" button runs Gemini AI with fast 4.5s timeout + instant fallback
    window.runAutoDetect = async function () {
      if (!state.cropImg) return;
      try {
        setProgress(true, '✨ Gemini AI locking corners...', 55);
        const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
        const det = await detectSmartCorners(state.cropImg, mode, true);
        state.corners = det.corners;
        zoomToCropBox();
        showToast(det.source === 'gemini' ? '✨ Gemini AI corners locked!' : '⚡ Smart tight corners locked!');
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
