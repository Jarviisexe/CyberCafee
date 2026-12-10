(function () {
  function imgToTinyBase64(img, maxDim = 448) {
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

  function normalizeRotation(val) {
    const n = ((Math.round(Number(val) / 90) * 90) % 360 + 360) % 360;
    return [0, 90, 180, 270].includes(n) ? n : 0;
  }

  function parseSingleCardItem(item, W, H) {
    if (!item || typeof item !== 'object') return null;
    const toPt = (arr) => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      const y = Number(arr[0]), x = Number(arr[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x: Math.max(0, Math.min(W, (x / 1000) * W)), y: Math.max(0, Math.min(H, (y / 1000) * H)) };
    };

    let quad = null;
    const pts = [toPt(item.tl), toPt(item.tr), toPt(item.br), toPt(item.bl)];
    if (pts.every(Boolean)) {
      const ordered = orderQuad(pts);
      const area = polyArea(ordered);
      if (area >= W * H * 0.04 && area <= W * H * 0.998) quad = ordered;
    }

    if (!quad && Array.isArray(item.box_2d) && item.box_2d.length === 4) {
      const [ymin, xmin, ymax, xmax] = item.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].every(Number.isFinite) && xmax > xmin + 30 && ymax > ymin + 30) {
        quad = [
          { x: (xmin / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymax / 1000) * H },
          { x: (xmin / 1000) * W, y: (ymax / 1000) * H }
        ];
      }
    }
    if (!quad) return null;

    const rawSide = String(item.side || '').toLowerCase();
    const side = rawSide === 'front' ? 'front' : (rawSide === 'back' ? 'back' : 'unknown');
    return {
      corners: quad,
      side,
      rotation: normalizeRotation(item.rotation)
    };
  }

  // Exact mathematical clockwise rotation of both Image & its 4 Corners
  function rotateImgAndCorners(img, corners, degCW) {
    const deg = normalizeRotation(degCW);
    if (!deg) return Promise.resolve({ img, corners });

    const W = img.width, H = img.height;
    const off = document.createElement('canvas');
    off.width = deg === 90 || deg === 270 ? H : W;
    off.height = deg === 90 || deg === 270 ? W : H;
    const ctx = off.getContext('2d');
    ctx.translate(off.width / 2, off.height / 2);
    ctx.rotate((deg * Math.PI) / 180);
    ctx.drawImage(img, -W / 2, -H / 2);

    const rotCorners = orderQuad(
      corners.map((p) => {
        if (deg === 90) return { x: H - p.y, y: p.x };
        if (deg === 180) return { x: W - p.x, y: H - p.y };
        return { x: p.y, y: W - p.x }; // 270 CW
      })
    );

    return new Promise((resolve) => {
      const out = new Image();
      out.onload = () => {
        off.width = 0; off.height = 0;
        resolve({ img: out, corners: rotCorners });
      };
      out.onerror = () => {
        off.width = 0; off.height = 0;
        resolve({ img, corners });
      };
      out.src = off.toDataURL('image/jpeg', 0.94);
    });
  }

  // Pure Gemini AI Multi-Card Detector (returns 1 or 2 cards with exact side + rotation + tight corners)
  async function aiCropDetectMulti(img, mode = 'card', allowMulti = true) {
    try {
      const base64 = imgToTinyBase64(img, 448);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);

      const res = await fetch('/api/auto-crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          mode,
          allowMulti,
          image: { mimeType: 'image/jpeg', data: base64 }
        })
      });
      clearTimeout(timer);

      if (res.status === 404) {
        return {
          cards: [{ corners: getDefaultCorners(img, 0.01), side: 'unknown', rotation: 0, source: 'full' }],
          errorMsg: 'Update root worker.js for AI Auto-Crop'
        };
      }

      const data = await res.json().catch(() => null);
      if (data && data.ok && data.found) {
        const rawList = Array.isArray(data.cards) && data.cards.length ? data.cards : [data];
        const parsed = [];
        for (const item of rawList.slice(0, allowMulti ? 2 : 1)) {
          const c = parseSingleCardItem(item, img.width, img.height);
          if (c) {
            c.corners = snapQuadToSharpEdges(img, c.corners);
            c.source = 'gemini';
            parsed.push(c);
          }
        }
        if (parsed.length) return { cards: parsed };
      }
    } catch (err) {
      console.warn('Gemini AI auto-crop fallback:', err?.message || err);
    }

    return {
      cards: [{ corners: getDefaultCorners(img, 0.01), side: 'unknown', rotation: 0, source: 'full' }]
    };
  }

  async function aiCropDetect(img, mode = 'card') {
    const res = await aiCropDetectMulti(img, mode, false);
    return { ...res.cards[0], errorMsg: res.errorMsg };
  }

  // Crop Modal "Auto" button -> Gemini AI tight crop + auto-upright rotation!
  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      setProgress(true, '✨ Gemini AI locking corners & rotation...', 55);
      const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
      const det = await aiCropDetect(state.cropImg, mode);
      if (det.rotation && det.source === 'gemini') {
        const rotated = await rotateImgAndCorners(state.cropImg, det.corners, det.rotation);
        state.cropImg = rotated.img;
        if (state.cropTarget?.mode === 'aadhaar') state[state.cropTarget.side].rawImg = rotated.img;
        state.corners = rotated.corners;
      } else {
        state.corners = det.corners;
      }
      zoomToCropBox();
      showToast(
        det.source === 'gemini'
          ? (det.rotation ? `✨ AI auto-rotated ${det.rotation}° & locked!` : '✨ Gemini AI corners locked!')
          : (det.errorMsg || 'Full frame set')
      );
    } catch (err) {
      console.error(err);
    } finally {
      setProgress(false);
    }
  };

  window.aiCropDetectMulti = aiCropDetectMulti;
  window.aiCropDetect = aiCropDetect;
  window.rotateImgAndCorners = rotateImgAndCorners;
})();
