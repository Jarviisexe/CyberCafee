(function () {
  function canvasRegionToBase64(src, rx, ry, rw, rh, maxDim = 896, quality = 0.84) {
    const sc = Math.min(1, maxDim / Math.max(rw, rh));
    const c = document.createElement('canvas');
    c.width = Math.max(64, Math.round(rw * sc));
    c.height = Math.max(64, Math.round(rh * sc));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, rx, ry, rw, rh, 0, 0, c.width, c.height);
    const b64 = c.toDataURL('image/jpeg', quality).split(',')[1];
    c.width = 0; c.height = 0;
    return b64;
  }

  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      a += q[i].x * q[j].y - q[j].x * q[i].y;
    }
    return Math.abs(a) / 2;
  }

  function getQuadBounds(q) {
    const xs = q.map((p) => p.x);
    const ys = q.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  function boxOverlapRatio(q1, q2) {
    const b1 = getQuadBounds(q1), b2 = getQuadBounds(q2);
    const ix = Math.max(0, Math.min(b1.maxX, b2.maxX) - Math.max(b1.minX, b2.minX));
    const iy = Math.max(0, Math.min(b1.maxY, b2.maxY) - Math.max(b1.minY, b2.minY));
    const inter = ix * iy;
    const minA = Math.max(1, Math.min(b1.w * b1.h, b2.w * b2.h));
    return inter / minA;
  }

  function intersectLines(p1, p2, p3, p4) {
    const a1 = p2.y - p1.y, b1 = p1.x - p2.x, c1 = a1 * p1.x + b1 * p1.y;
    const a2 = p4.y - p3.y, b2 = p3.x - p4.x, c2 = a2 * p3.x + b2 * p3.y;
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (b2 * c1 - b1 * c2) / det, y: (a1 * c2 - a2 * c1) / det };
  }

  // Stage 3: Dual-Metric Paper-Boundary + Median-Gradient Edge Snapper
  // Steps cleanly past lamination rims & dark margins without cutting text inside the card
  function snapQuadToSharpEdges(img, corners) {
    const W = img.width, H = img.height;
    const scale = Math.min(1, 680 / Math.max(W, H));
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, aw, ah);
    const data = ctx.getImageData(0, 0, aw, ah).data;
    off.width = 0; off.height = 0;

    const sampleRGB = (x, y) => {
      const ix = Math.max(0, Math.min(aw - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(ah - 1, Math.round(y)));
      const p = (iy * aw + ix) * 4;
      const r = data[p], g = data[p + 1], b = data[p + 2];
      return { r, g, b, lum: 0.299 * r + 0.587 * g + 0.114 * b };
    };

    const q = corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;

    const snappedLines = [];
    const bounds = getQuadBounds(q);
    const refSpan = Math.min(bounds.w, bounds.h);
    const maxShiftOut = Math.max(6, Math.round(refSpan * 0.036));
    const maxShiftIn = Math.max(8, Math.round(refSpan * 0.055));

    for (let e = 0; e < 4; e++) {
      const p1 = q[e], p2 = q[(e + 1) % 4];
      const ex = p2.x - p1.x, ey = p2.y - p1.y;
      const len = Math.hypot(ex, ey);
      if (len < 24) { snappedLines.push([p1, p2]); continue; }

      let nx = -ey / len, ny = ex / len;
      if (nx * (cx - (p1.x + p2.x) / 2) + ny * (cy - (p1.y + p2.y) / 2) < 0) {
        nx = -nx; ny = -ny;
      }

      let bestOffset = 0;
      let bestScore = -1;
      const samples = 28;

      for (let d = -maxShiftOut; d <= maxShiftIn; d++) {
        const edgeStrengths = [];
        let darkInsideCount = 0;
        let brightInsideCount = 0;

        for (let s = 0; s < samples; s++) {
          const t = 0.09 + (s / (samples - 1)) * 0.82;
          const sx = p1.x + ex * t + nx * d;
          const sy = p1.y + ey * t + ny * d;
          if (sx < 3 || sx >= aw - 3 || sy < 3 || sy >= ah - 3) continue;

          const pIn = sampleRGB(sx + nx * 2.5, sy + ny * 2.5);
          const pOut = sampleRGB(sx - nx * 2.5, sy - ny * 2.5);
          const colorDist = (Math.abs(pIn.r - pOut.r) + Math.abs(pIn.g - pOut.g) + Math.abs(pIn.b - pOut.b)) / 3;
          const lumDiff = Math.abs(pIn.lum - pOut.lum);

          if (pIn.lum < 105) darkInsideCount++;
          if (pIn.lum > 155) brightInsideCount++;

          // Bonus when stepping from darker/colored background onto clean brighter paper inside
          const paperBonus = pIn.lum > pOut.lum + 12 && pIn.lum > 145 ? 1.22 : 1.0;
          edgeStrengths.push((lumDiff * 0.65 + colorDist * 0.45) * paperBonus);
        }

        if (edgeStrengths.length < 10) continue;
        // Safety guard: do NOT step inward into printed text / dark photo inside the card
        if (d > 2 && darkInsideCount / edgeStrengths.length > 0.32) break;

        edgeStrengths.sort((a, b) => a - b);
        const med = edgeStrengths[Math.floor(edgeStrengths.length * 0.56)];
        const paperRatio = brightInsideCount / edgeStrengths.length;
        const distWeight = 1 - Math.abs(d) / (maxShiftOut + maxShiftIn + 14);
        const score = med * (0.76 + 0.24 * distWeight) * (0.9 + 0.15 * paperRatio);

        if (score > bestScore) {
          bestScore = score;
          bestOffset = d;
        }
      }

      // Apply snap if edge contrast is clear, plus micro-trim (+0.9px inward) to remove background hairline
      const shift = bestScore >= 14 ? bestOffset + 0.9 : 0.6;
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

    const origA = polyArea(corners), refA = polyArea(refined);
    if (refA < origA * 0.68 || refA > origA * 1.25) return corners;
    return orderQuad(refined);
  }

  function parseSingleCardItem(item, W, H) {
    if (!item || typeof item !== 'object') return null;

    const toPt = (arr) => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      let y = Number(arr[0]), x = Number(arr[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      if (x <= 1 && y <= 1 && (x > 0 || y > 0)) { x *= 1000; y *= 1000; }
      return {
        x: Math.max(0, Math.min(W, (x / 1000) * W)),
        y: Math.max(0, Math.min(H, (y / 1000) * H))
      };
    };

    // 1. Native Gemini high-accuracy box_2d
    let boxQuad = null;
    if (Array.isArray(item.box_2d) && item.box_2d.length === 4) {
      let [ymin, xmin, ymax, xmax] = item.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].every(Number.isFinite)) {
        if (xmax <= 1 && ymax <= 1) { ymin *= 1000; xmin *= 1000; ymax *= 1000; xmax *= 1000; }
        if (xmax > xmin + 30 && ymax > ymin + 30) {
          boxQuad = [
            { x: Math.max(0, (xmin / 1000) * W), y: Math.max(0, (ymin / 1000) * H) },
            { x: Math.min(W, (xmax / 1000) * W), y: Math.max(0, (ymin / 1000) * H) },
            { x: Math.min(W, (xmax / 1000) * W), y: Math.min(H, (ymax / 1000) * H) },
            { x: Math.max(0, (xmin / 1000) * W), y: Math.min(H, (ymax / 1000) * H) }
          ];
        }
      }
    }

    // 2. Perspective corners (tl, tr, br, bl), cross-checked against box_2d
    let cornerQuad = null;
    const pts = [toPt(item.tl), toPt(item.tr), toPt(item.br), toPt(item.bl)];
    if (pts.every(Boolean)) {
      const ordered = orderQuad(pts);
      const area = polyArea(ordered);
      if (area >= W * H * 0.04 && area <= W * H * 0.998) {
        if (!boxQuad) {
          cornerQuad = ordered;
        } else {
          const boxArea = polyArea(boxQuad);
          if (area >= boxArea * 0.72 && area <= boxArea * 1.15) {
            cornerQuad = ordered;
          }
        }
      }
    }

    const quad = cornerQuad || boxQuad;
    if (!quad) return null;

    const rawSide = String(item.side || '').toLowerCase();
    const side = rawSide === 'front' ? 'front' : (rawSide === 'back' ? 'back' : 'unknown');
    return { corners: quad, side };
  }

  async function callAutoCropApi(base64, mode, allowMulti, isRefinePass = false) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    try {
      const res = await fetch('/api/auto-crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          mode,
          allowMulti,
          isRefinePass,
          image: { mimeType: 'image/jpeg', data: base64 }
        })
      });
      clearTimeout(timer);
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` };
      return data || { ok: false, error: 'Empty AI response' };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: err?.name === 'AbortError' ? 'AI timeout — slow network' : (err?.message || 'Network error') };
    }
  }

  // Stage 2: Automatic 2nd Sniper Zoom-In Pass when card occupies < 68% of image
  async function sniperRefineCard(img, card, mode) {
    const W = img.width, H = img.height;
    const b = getQuadBounds(card.corners);
    const areaFrac = (b.w * b.h) / (W * H);

    // Only run 2nd pass when card has large background around it
    if (areaFrac >= 0.68 || b.w < 120 || b.h < 120) return card;

    const padX = b.w * 0.14;
    const padY = b.h * 0.14;
    const rx = Math.max(0, Math.floor(b.minX - padX));
    const ry = Math.max(0, Math.floor(b.minY - padY));
    const rx2 = Math.min(W, Math.ceil(b.maxX + padX));
    const ry2 = Math.min(H, Math.ceil(b.maxY + padY));
    const rw = rx2 - rx, rh = ry2 - ry;
    if (rw < 100 || rh < 100) return card;

    const subB64 = canvasRegionToBase64(img, rx, ry, rw, rh, 896, 0.86);
    const data2 = await callAutoCropApi(subB64, mode, false, true);
    if (!data2 || !data2.ok) return card;

    const rawList = Array.isArray(data2.cards) && data2.cards.length ? data2.cards : (data2.box_2d || data2.tl ? [data2] : []);
    const subCard = rawList.length ? parseSingleCardItem(rawList[0], rw, rh) : null;
    if (!subCard) return card;

    const mappedCorners = orderQuad(
      subCard.corners.map((p) => ({
        x: Math.max(0, Math.min(W, rx + p.x)),
        y: Math.max(0, Math.min(H, ry + p.y))
      }))
    );

    const a1 = polyArea(card.corners);
    const a2 = polyArea(mappedCorners);
    if (a2 >= a1 * 0.55 && a2 <= a1 * 1.35) {
      return {
        corners: mappedCorners,
        side: subCard.side !== 'unknown' ? subCard.side : card.side,
        source: 'gemini'
      };
    }
    return card;
  }

  // Main Max-Smart Multi-Card AI Detector (No Auto-Rotate!)
  async function aiCropDetectMulti(img, mode = 'card', allowMulti = true) {
    const W = img.width, H = img.height;
    const base64 = canvasRegionToBase64(img, 0, 0, W, H, 896, 0.84);
    const data = await callAutoCropApi(base64, mode, allowMulti, false);

    if (data && data.ok) {
      const rawList = Array.isArray(data.cards) && data.cards.length ? data.cards : (data.box_2d || data.tl ? [data] : []);
      const parsed = [];

      for (const item of rawList.slice(0, allowMulti ? 2 : 1)) {
        const c = parseSingleCardItem(item, W, H);
        if (!c) continue;
        // Prevent duplicate overlapping detections of the same card
        if (parsed.length && boxOverlapRatio(parsed[0].corners, c.corners) > 0.48) continue;
        c.source = 'gemini';
        parsed.push(c);
      }

      if (parsed.length) {
        const finalized = [];
        for (let i = 0; i < parsed.length; i++) {
          let card = parsed[i];
          // Sniper Pass 2 if card sits inside a big background
          if (parsed.length === 1) {
            setProgress(true, '🎯 AI Sniper refining exact edges...', 62);
            card = await sniperRefineCard(img, card, mode);
          }
          card.corners = snapQuadToSharpEdges(img, card.corners);
          finalized.push(card);
        }
        return { cards: finalized };
      }
    }

    // Fallback to local detector so user never gets uncropped background on network outage
    let fallbackCorners = getDefaultCorners(img, 0.01);
    if (typeof detectCardCornersAsync === 'function') {
      try {
        const loc = await detectCardCornersAsync(img);
        if (loc?.corners) fallbackCorners = snapQuadToSharpEdges(img, loc.corners);
      } catch {}
    }

    return {
      cards: [{ corners: fallbackCorners, side: 'unknown', source: 'fallback' }],
      errorMsg: `⚠️ AI Crop: ${data?.error || 'Could not detect card'}`
    };
  }

  async function aiCropDetect(img, mode = 'card') {
    const res = await aiCropDetectMulti(img, mode, false);
    return { ...res.cards[0], errorMsg: res.errorMsg };
  }

  // Crop Modal "Auto" button -> Max-Smart Gemini AI Crop (NO auto-rotate!)
  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      setProgress(true, '✨ Gemini 3.8 AI locking exact corners...', 45);
      const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
      const det = await aiCropDetect(state.cropImg, mode);
      state.corners = det.corners;
      zoomToCropBox();
      showToast(det.source === 'gemini' ? '✨ Gemini AI corners locked!' : (det.errorMsg || 'Fallback crop applied'));
    } catch (err) {
      console.error(err);
    } finally {
      setProgress(false);
    }
  };

  window.aiCropDetectMulti = aiCropDetectMulti;
  window.aiCropDetect = aiCropDetect;
})();
