// Dedicated Background Web Worker:
// 1) DocAligner ONNX Neural AI (with 3-Corner Recovery + Auto-Padding)
// 2) Smart Paper-vs-Table Line-Fit Extractor (handles full-width edge-touching A4 forms!)

const MODEL_PATH = '/models/docaligner-lcnet100.onnx';
const ORT_CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const CACHE_NAME = 'docstudio-docaligner-v1';
const INPUT_SIZE = 256;

let ortLoaded = false;
let session = null;
let initPromise = null;

function postStatus(state, text, pct = 0, loadedMB = 0, totalMB = 4.55) {
  self.postMessage({ type: 'status', state, text, pct, loadedMB, totalMB });
}

async function fetchModelWithProgress() {
  const modelUrl = self.location.origin + MODEL_PATH;

  try {
    if (self.caches) {
      const cache = await self.caches.open(CACHE_NAME);
      const cached = await cache.match(modelUrl);
      if (cached) {
        postStatus('init', '⚡ Loading cached DocAligner AI...', 95, 4.55, 4.55);
        return new Uint8Array(await cached.arrayBuffer());
      }
    }
  } catch {}

  postStatus('downloading', '📥 Downloading DocAligner AI (0%)...', 5, 0, 4.55);
  const res = await fetch(modelUrl);
  if (!res.ok) throw new Error(res.status === 404 ? 'MODEL_404' : `HTTP ${res.status}`);

  const totalBytes = Number(res.headers.get('content-length')) || 4767987;
  const totalMB = +(totalBytes / (1024 * 1024)).toFixed(2);
  let bytes;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0, lastReport = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;

      const now = Date.now();
      if (now - lastReport > 70 || received >= totalBytes) {
        lastReport = now;
        const pct = Math.min(94, Math.max(5, Math.round((received / totalBytes) * 94)));
        const loadedMB = +(received / (1024 * 1024)).toFixed(2);
        postStatus(
          'downloading',
          `📥 Downloading DocAligner AI... ${Math.min(100, Math.round((received / totalBytes) * 100))}% (${loadedMB} / ${totalMB} MB)`,
          pct, loadedMB, totalMB
        );
      }
    }

    bytes = new Uint8Array(received);
    let offset = 0;
    for (const ch of chunks) { bytes.set(ch, offset); offset += ch.length; }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  try {
    if (self.caches) {
      const cache = await self.caches.open(CACHE_NAME);
      await cache.put(
        modelUrl,
        new Response(bytes.slice().buffer, { headers: { 'Content-Type': 'application/octet-stream' } })
      );
    }
  } catch {}

  return bytes;
}

async function ensureSession() {
  if (session) return session;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      if (!ortLoaded) {
        postStatus('downloading', '📥 Loading AI Runtime Engine...', 4, 0, 4.55);
        self.importScripts(ORT_CDN + 'ort.min.js');
        ortLoaded = true;
      }

      self.ort.env.wasm.wasmPaths = ORT_CDN;
      self.ort.env.wasm.numThreads = 1;
      self.ort.env.wasm.simd = true;
      self.ort.env.wasm.proxy = false;
      self.ort.env.logLevel = 'error';

      const modelBytes = await fetchModelWithProgress();
      postStatus('init', '⚙️ Compiling DocAligner AI (Background)...', 97, 4.55, 4.55);

      session = await self.ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all'
      });

      postStatus('ready', '⚡ DocAligner AI Ready (Offline Cached)', 100, 4.55, 4.55);
      return session;
    } catch (err) {
      initPromise = null;
      const msg = err?.message === 'MODEL_404'
        ? '⚠️ Missing models/docaligner-lcnet100.onnx on GitHub'
        : `⚠️ AI Load Error: ${err?.message || 'Unknown error'}`;
      postStatus('error', msg, 0, 0, 4.55);
      throw err;
    }
  })();

  return initPromise;
}

function orderQuad(pts) {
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

function makePadded256(srcRgba256, pad = 26) {
  const rArr = [], gArr = [], bArr = [];
  for (let y = 0; y < 8; y += 2) {
    for (let x = 0; x < 256; x += 4) {
      let i = (y * 256 + x) * 4;
      rArr.push(srcRgba256[i]); gArr.push(srcRgba256[i + 1]); bArr.push(srcRgba256[i + 2]);
      i = ((255 - y) * 256 + x) * 4;
      rArr.push(srcRgba256[i]); gArr.push(srcRgba256[i + 1]); bArr.push(srcRgba256[i + 2]);
    }
  }
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1] || 40; };
  let bgR = med(rArr), bgG = med(gArr), bgB = med(bArr);
  if (0.299 * bgR + 0.587 * bgG + 0.114 * bgB > 185) { bgR = 38; bgG = 42; bgB = 50; }

  const out = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    const p = i * 4;
    out[p] = bgR; out[p + 1] = bgG; out[p + 2] = bgB; out[p + 3] = 255;
  }

  const inner = 256 - pad * 2;
  for (let y = 0; y < inner; y++) {
    const sy = Math.min(255, Math.floor((y / inner) * 256));
    for (let x = 0; x < inner; x++) {
      const sx = Math.min(255, Math.floor((x / inner) * 256));
      const si = (sy * 256 + sx) * 4;
      const di = ((y + pad) * 256 + (x + pad)) * 4;
      out[di] = srcRgba256[si]; out[di + 1] = srcRgba256[si + 1]; out[di + 2] = srcRgba256[si + 2]; out[di + 3] = 255;
    }
  }
  return out;
}

function buildInputTensor(rgba256, useBgr) {
  const plane = INPUT_SIZE * INPUT_SIZE;
  const floatData = new Float32Array(3 * plane);
  const inv255 = 1 / 255;
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    const r = rgba256[p] * inv255, g = rgba256[p + 1] * inv255, b = rgba256[p + 2] * inv255;
    if (useBgr) { floatData[i] = b; floatData[plane + i] = g; floatData[2 * plane + i] = r; }
    else { floatData[i] = r; floatData[plane + i] = g; floatData[2 * plane + i] = b; }
  }
  return new self.ort.Tensor('float32', floatData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
}

// Heatmap Decoder with 3-Corner Parallelogram Reconstruction (rescues 1 clipped corner!)
function decodeHeatmaps(outTensor, origW, origH, padPx = 0) {
  const dims = outTensor.dims;
  if (!dims || dims.length !== 4 || dims[1] < 4) return null;

  const hmH = dims[2], hmW = dims[3], plane = hmH * hmW;
  const data = outTensor.data;
  const inner = INPUT_SIZE - padPx * 2;

  const pts = [null, null, null, null];
  const confs = [0, 0, 0, 0];
  let validCount = 0;

  for (let ch = 0; ch < 4; ch++) {
    const base = ch * plane;
    let maxVal = -Infinity, peakIdx = 0;
    for (let i = 0; i < plane; i++) {
      const v = data[base + i];
      if (v > maxVal) { maxVal = v; peakIdx = i; }
    }
    confs[ch] = maxVal;
    if (maxVal < 0.12) continue;

    const thresh = Math.max(0.08, Math.min(0.30, maxVal * 0.45));
    const visited = new Uint8Array(plane);
    const queue = [peakIdx];
    visited[peakIdx] = 1;

    let head = 0, wSum = 0, xSum = 0, ySum = 0;
    while (head < queue.length) {
      const idx = queue[head++];
      const val = data[base + idx];
      const px = idx % hmW, py = (idx / hmW) | 0;
      wSum += val; xSum += px * val; ySum += py * val;
      if (px > 0 && !visited[idx - 1] && data[base + idx - 1] >= thresh) { visited[idx - 1] = 1; queue.push(idx - 1); }
      if (px + 1 < hmW && !visited[idx + 1] && data[base + idx + 1] >= thresh) { visited[idx + 1] = 1; queue.push(idx + 1); }
      if (py > 0 && !visited[idx - hmW] && data[base + idx - hmW] >= thresh) { visited[idx - hmW] = 1; queue.push(idx - hmW); }
      if (py + 1 < hmH && !visited[idx + hmW] && data[base + idx + hmW] >= thresh) { visited[idx + hmW] = 1; queue.push(idx + hmW); }
    }

    const cx = wSum > 0 ? xSum / wSum : (peakIdx % hmW);
    const cy = wSum > 0 ? ySum / wSum : ((peakIdx / hmW) | 0);

    let nx, ny;
    if (padPx > 0) {
      nx = Math.max(0, Math.min(1, (((cx + 0.5) / hmW) * INPUT_SIZE - padPx) / inner));
      ny = Math.max(0, Math.min(1, (((cy + 0.5) / hmH) * INPUT_SIZE - padPx) / inner));
    } else {
      nx = Math.max(0, Math.min(1, (cx + 0.5) / hmW));
      ny = Math.max(0, Math.min(1, (cy + 0.5) / hmH));
    }

    pts[ch] = { x: nx * origW, y: ny * origH };
    validCount++;
  }

  if (validCount < 3) return null;

  // If exactly 1 corner was clipped off-frame, reconstruct it from the other 3 corners!
  if (validCount === 3) {
    const m = pts.findIndex((p) => !p);
    const pA = pts[(m + 1) % 4], pOpp = pts[(m + 2) % 4], pB = pts[(m + 3) % 4];
    pts[m] = {
      x: Math.max(0, Math.min(origW, pA.x + pB.x - pOpp.x)),
      y: Math.max(0, Math.min(origH, pA.y + pB.y - pOpp.y))
    };
  }

  const ordered = orderQuad(pts);
  const areaRatio = polyArea(ordered) / (origW * origH);
  if (areaRatio < 0.04 || areaRatio > 0.996) return null;

  const minConf = Math.min(...confs.filter((c) => c >= 0.12));
  const avgConf = confs.reduce((s, c) => s + Math.max(0, c), 0) / 4;
  return { corners: ordered, minConf, avgConf, areaRatio };
}

// ---------------- ENGINE 2: SMART PAPER-VS-TABLE LINE-FIT EXTRACTOR ----------------
// Handles full-width white/printed A4 forms on wooden tables / bedsheets where corners touch frame edge!
function fitRobustLine(xs, ys) {
  const n = xs.length;
  if (n < 6) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i]; }
  let den = n * sxx - sx * sx;
  let m = Math.abs(den) < 1e-6 ? 0 : (n * sxy - sx * sy) / den;
  let b = (sy - m * sx) / n;

  // 2nd IRLS pass to drop outliers (fingers / shadows / edge notches)
  const errs = ys.map((y, i) => Math.abs(y - (m * xs[i] + b)));
  const sortedE = errs.slice().sort((a, b2) => a - b2);
  const cutoff = Math.max(3, sortedE[Math.floor(n * 0.65)] * 1.8);

  let sx2 = 0, sy2 = 0, sxx2 = 0, sxy2 = 0, c2 = 0;
  for (let i = 0; i < n; i++) {
    if (errs[i] <= cutoff) {
      sx2 += xs[i]; sy2 += ys[i]; sxx2 += xs[i] * xs[i]; sxy2 += xs[i] * ys[i]; c2++;
    }
  }
  if (c2 >= 5) {
    den = c2 * sxx2 - sx2 * sx2;
    m = Math.abs(den) < 1e-6 ? 0 : (c2 * sxy2 - sx2 * sy2) / den;
    b = (sy2 - m * sx2) / c2;
  }
  return { m, b };
}

function detectPaperSheetQuad(rgba, aw, ah, origW, origH) {
  // 1. Sample all 4 outer strips and identify the NON-WHITE background (wood/table/bedsheet/dark desk)
  const bgSamples = [];
  const addPx = (x, y) => {
    const i = (y * aw + x) * 4;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    bgSamples.push({ r, g, b, lum, chroma });
  };
  for (let x = 0; x < aw; x += 3) {
    for (let y = 0; y < 8; y += 2) { addPx(x, y); addPx(x, ah - 1 - y); }
  }
  for (let y = 0; y < ah; y += 3) {
    for (let x = 0; x < 6; x += 2) { addPx(x, y); addPx(aw - 1 - x, y); }
  }

  // Prefer colored / dark border pixels as background (ignores white paper touching left/right edges!)
  const nonWhite = bgSamples.filter((p) => p.chroma > 24 || p.lum < 155);
  if (nonWhite.length < bgSamples.length * 0.12) return null; // No clear background border at all

  const med = (arr) => { const s = arr.slice().sort((a, b) => a - b); return s[s.length >> 1]; };
  const bgR = med(nonWhite.map((p) => p.r));
  const bgG = med(nonWhite.map((p) => p.g));
  const bgB = med(nonWhite.map((p) => p.b));
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  const bgChroma = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);

  // 2. Build foreground paper mask
  const mask = new Uint8Array(aw * ah);
  for (let i = 0; i < aw * ah; i++) {
    const p = i * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const dist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);

    const isPaperColor = lum > 142 && chroma < Math.max(36, bgChroma * 0.62) && (bgChroma > 24 || bgLum < 135);
    const isStrongDiff = dist > 78 && lum > 110;
    const isBrightOnDark = bgLum < 115 && lum > bgLum + 42;
    if (isPaperColor || isStrongDiff || isBrightOnDark) mask[i] = 1;
  }

  // 3. Fast 1-pass dilate+erode to close text/photo gaps inside paper
  const closeMask = new Uint8Array(aw * ah);
  for (let y = 2; y < ah - 2; y++) {
    for (let x = 2; x < aw - 2; x++) {
      let c = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const row = (y + dy) * aw;
        for (let dx = -2; dx <= 2; dx++) c += mask[row + x + dx];
      }
      if (c >= 9) closeMask[y * aw + x] = 1;
    }
  }

  // 4. Find largest connected component touching center zone
  const visited = new Uint8Array(aw * ah);
  const queue = new Int32Array(aw * ah);
  let bestPixels = null, bestScore = 0;
  const cxMid = aw >> 1, cyMid = ah >> 1;

  for (let sy = Math.floor(ah * 0.2); sy < Math.floor(ah * 0.8); sy += 4) {
    for (let sx = Math.floor(aw * 0.2); sx < Math.floor(aw * 0.8); sx += 4) {
      const i0 = sy * aw + sx;
      if (!closeMask[i0] || visited[i0]) continue;
      let head = 0, tail = 0, hitsCenter = 0;
      queue[tail++] = i0; visited[i0] = 1;
      while (head < tail) {
        const cur = queue[head++];
        const px = cur % aw, py = (cur / aw) | 0;
        if (Math.abs(px - cxMid) < aw * 0.2 && Math.abs(py - cyMid) < ah * 0.2) hitsCenter = 1;
        if (px > 0 && closeMask[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
        if (px + 1 < aw && closeMask[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
        if (py > 0 && closeMask[cur - aw] && !visited[cur - aw]) { visited[cur - aw] = 1; queue[tail++] = cur - aw; }
        if (py + 1 < ah && closeMask[cur + aw] && !visited[cur + aw]) { visited[cur + aw] = 1; queue[tail++] = cur + aw; }
      }
      const sc = tail * (hitsCenter ? 2 : 0.5);
      if (sc > bestScore && tail > aw * ah * 0.14) {
        bestScore = sc;
        bestPixels = queue.slice(0, tail);
      }
    }
  }

  if (!bestPixels || bestPixels.length > aw * ah * 0.96) return null;

  // 5. Compute top/bottom/left/right boundary profiles of the paper blob
  const minYByX = new Int32Array(aw).fill(ah);
  const maxYByX = new Int32Array(aw).fill(-1);
  const minXByY = new Int32Array(ah).fill(aw);
  const maxXByY = new Int32Array(ah).fill(-1);

  for (let k = 0; k < bestPixels.length; k++) {
    const idx = bestPixels[k];
    const x = idx % aw, y = (idx / aw) | 0;
    if (y < minYByX[x]) minYByX[x] = y;
    if (y > maxYByX[x]) maxYByX[x] = y;
    if (x < minXByY[y]) minXByY[y] = x;
    if (x > maxXByY[y]) maxXByY[y] = x;
  }

  const topX = [], topY = [], botX = [], botY = [];
  for (let x = Math.floor(aw * 0.08); x < Math.floor(aw * 0.92); x += 2) {
    if (minYByX[x] < ah && maxYByX[x] > minYByX[x] + 20) {
      topX.push(x); topY.push(minYByX[x]);
      botX.push(x); botY.push(maxYByX[x]);
    }
  }

  const leftY = [], leftX = [], rightY = [], rightX = [];
  const yStart = Math.max(4, med(topY) + Math.floor(ah * 0.06));
  const yEnd = Math.min(ah - 5, med(botY) - Math.floor(ah * 0.06));
  for (let y = yStart; y < yEnd; y += 2) {
    if (minXByY[y] < aw && maxXByY[y] > minXByY[y] + 20) {
      leftY.push(y); leftX.push(minXByY[y]);
      rightY.push(y); rightX.push(maxXByY[y]);
    }
  }

  const topL = fitRobustLine(topX, topY);
  const botL = fitRobustLine(botX, botY);
  const leftL = fitRobustLine(leftY, leftX);
  const rightL = fitRobustLine(rightY, rightX);
  if (!topL || !botL || !leftL || !rightL) return null;

  const t1 = { x: 0, y: topL.b }, t2 = { x: aw, y: topL.m * aw + topL.b };
  const b1 = { x: 0, y: botL.b }, b2 = { x: aw, y: botL.m * aw + botL.b };
  const l1 = { x: leftL.b, y: 0 }, l2 = { x: leftL.m * ah + leftL.b, y: ah };
  const r1 = { x: rightL.b, y: 0 }, r2 = { x: rightL.m * ah + rightL.b, y: ah };

  const tl = intersectLines(t1, t2, l1, l2);
  const tr = intersectLines(t1, t2, r1, r2);
  const br = intersectLines(b1, b2, r1, r2);
  const bl = intersectLines(b1, b2, l1, l2);
  if (!tl || !tr || !br || !bl) return null;

  const sx = origW / aw, sy = origH / ah;
  const quad = orderQuad([tl, tr, br, bl].map((p) => ({
    x: Math.max(0, Math.min(origW, p.x * sx)),
    y: Math.max(0, Math.min(origH, p.y * sy))
  })));

  const ratio = polyArea(quad) / (origW * origH);
  if (ratio < 0.14 || ratio > 0.96) return null;
  return quad;
}

function polishEdgesInWorker(rgba, aw, ah, origW, origH, corners) {
  const sxScale = aw / origW, syScale = ah / origH;
  const sampleLum = (x, y) => {
    const ix = Math.max(0, Math.min(aw - 1, Math.round(x)));
    const iy = Math.max(0, Math.min(ah - 1, Math.round(y)));
    const p = (iy * aw + ix) * 4;
    return 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  };

  const q = corners.map((p) => ({ x: p.x * sxScale, y: p.y * syScale }));
  const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
  const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;

  const snappedLines = [];
  const maxShiftOut = Math.max(4, Math.round(Math.min(aw, ah) * 0.015));
  const maxShiftIn = Math.max(6, Math.round(Math.min(aw, ah) * 0.024));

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
      x: Math.max(0, Math.min(origW, pt.x / sxScale)),
      y: Math.max(0, Math.min(origH, pt.y / syScale))
    });
  }

  const a0 = polyArea(corners), a1 = polyArea(refined);
  if (a1 < a0 * 0.80 || a1 > a0 * 1.18) return corners;
  return orderQuad(refined);
}

self.onmessage = async function (e) {
  const msg = e.data;
  if (!msg) return;

  if (msg.type === 'prewarm') {
    try { await ensureSession(); } catch {}
    return;
  }

  if (msg.type === 'detect') {
    const { id, rgba256, rgbaPolish, polishW, polishH, origW, origH } = msg;
    const polishPix = rgbaPolish ? new Uint8ClampedArray(rgbaPolish) : null;

    try {
      const sess = await ensureSession();
      const t0 = performance.now();
      const inputName = sess.inputNames[0];
      const outputName = sess.outputNames[0];
      const px256 = new Uint8ClampedArray(rgba256);

      // Engine 1A: Direct DocAligner AI (fast pass — works great on Aadhaar & ID cards)
      const resDirect = await sess.run({ [inputName]: buildInputTensor(px256, true) });
      let best = decodeHeatmaps(resDirect[outputName], origW, origH, 0);

      // Engine 1B: Padded DocAligner pass (if corners were near edges or full frame)
      if (!best || best.minConf < 0.45 || best.areaRatio > 0.93) {
        const padPx = 26;
        const padded256 = makePadded256(px256, padPx);
        const resPad = await sess.run({ [inputName]: buildInputTensor(padded256, true) });
        const cand = decodeHeatmaps(resPad[outputName], origW, origH, padPx);
        if (cand && (!best || cand.avgConf > best.avgConf || (best.areaRatio > 0.93 && cand.areaRatio < 0.92))) {
          best = cand;
        }
      }

      let finalCorners = best?.corners || null;

      // Engine 2: Smart Paper-vs-Table Line-Fit (catches full-width white A4 forms on wooden tables when DocAligner misses!)
      if ((!finalCorners || (best && best.areaRatio > 0.93)) && polishPix && polishW && polishH) {
        const paperQuad = detectPaperSheetQuad(polishPix, polishW, polishH, origW, origH);
        if (paperQuad) {
          finalCorners = paperQuad;
        }
      }

      if (finalCorners) {
        if (polishPix && polishW && polishH) {
          finalCorners = polishEdgesInWorker(polishPix, polishW, polishH, origW, origH, finalCorners);
        }
        self.postMessage({
          type: 'result',
          id,
          ok: true,
          corners: finalCorners,
          confidence: best?.avgConf || 0.85,
          ms: Math.round(performance.now() - t0)
        });
      } else {
        self.postMessage({ type: 'result', id, ok: false, error: 'NO_CARD' });
      }
    } catch (err) {
      self.postMessage({ type: 'result', id, ok: false, error: err?.message || 'AI_ERROR' });
    }
  }
};
