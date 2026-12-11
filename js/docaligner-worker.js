// Dedicated Background Web Worker for DocAligner ONNX AI (Zero UI Freeze!)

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

  // 1. Check Cache API first (instant offline load on repeat visits!)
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

  // 2. Download from Cloudflare Static Assets with live % progress
  postStatus('downloading', '📥 Downloading DocAligner AI (0%)...', 5, 0, 4.55);
  const res = await fetch(modelUrl);
  if (!res.ok) {
    throw new Error(res.status === 404 ? 'MODEL_404' : `HTTP ${res.status}`);
  }

  const totalBytes = Number(res.headers.get('content-length')) || 4767987;
  const totalMB = +(totalBytes / (1024 * 1024)).toFixed(2);
  let bytes;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    let lastReport = 0;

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
          pct,
          loadedMB,
          totalMB
        );
      }
    }

    bytes = new Uint8Array(received);
    let offset = 0;
    for (const ch of chunks) {
      bytes.set(ch, offset);
      offset += ch.length;
    }
  } else {
    bytes = new Uint8Array(await res.arrayBuffer());
  }

  // Save into browser Cache API for instant offline reuse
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

function buildInputTensor(rgba256, useBgr) {
  const plane = INPUT_SIZE * INPUT_SIZE;
  const floatData = new Float32Array(3 * plane);
  const inv255 = 1 / 255;
  for (let i = 0; i < plane; i++) {
    const p = i * 4;
    const r = rgba256[p] * inv255;
    const g = rgba256[p + 1] * inv255;
    const b = rgba256[p + 2] * inv255;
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
  return new self.ort.Tensor('float32', floatData, [1, 3, INPUT_SIZE, INPUT_SIZE]);
}

function decodeHeatmaps(outTensor, origW, origH) {
  const dims = outTensor.dims;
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

    const thresh = Math.max(0.10, Math.min(0.30, maxVal * 0.45));
    const visited = new Uint8Array(plane);
    const queue = [peakIdx];
    visited[peakIdx] = 1;

    let head = 0, wSum = 0, xSum = 0, ySum = 0;
    while (head < queue.length) {
      const idx = queue[head++];
      const val = data[base + idx];
      const px = idx % hmW;
      const py = (idx / hmW) | 0;

      wSum += val;
      xSum += px * val;
      ySum += py * val;

      if (px > 0 && !visited[idx - 1] && data[base + idx - 1] >= thresh) { visited[idx - 1] = 1; queue.push(idx - 1); }
      if (px + 1 < hmW && !visited[idx + 1] && data[base + idx + 1] >= thresh) { visited[idx + 1] = 1; queue.push(idx + 1); }
      if (py > 0 && !visited[idx - hmW] && data[base + idx - hmW] >= thresh) { visited[idx - hmW] = 1; queue.push(idx - hmW); }
      if (py + 1 < hmH && !visited[idx + hmW] && data[base + idx + hmW] >= thresh) { visited[idx + hmW] = 1; queue.push(idx + hmW); }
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

function polishEdgesInWorker(rgba, aw, ah, origW, origH, corners) {
  const sxScale = aw / origW;
  const syScale = ah / origH;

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
    try {
      const sess = await ensureSession();
      const t0 = performance.now();
      const inputName = sess.inputNames[0];
      const outputName = sess.outputNames[0];
      const px256 = new Uint8ClampedArray(rgba256);

      const resBgr = await sess.run({ [inputName]: buildInputTensor(px256, true) });
      let best = decodeHeatmaps(resBgr[outputName], origW, origH);

      if (!best || best.minConf < 0.35) {
        const resRgb = await sess.run({ [inputName]: buildInputTensor(px256, false) });
        const cand = decodeHeatmaps(resRgb[outputName], origW, origH);
        if (cand && (!best || cand.avgConf > best.avgConf)) best = cand;
      }

      if (best && best.corners) {
        let finalCorners = best.corners;
        if (rgbaPolish && polishW && polishH) {
          finalCorners = polishEdgesInWorker(
            new Uint8ClampedArray(rgbaPolish), polishW, polishH, origW, origH, best.corners
          );
        }
        self.postMessage({
          type: 'result',
          id,
          ok: true,
          corners: finalCorners,
          confidence: best.avgConf,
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
