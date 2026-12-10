(function () {
  // Send crisp 1024px image so thin card borders & corners stay razor-clear for Gemini 3.8
  function imgToHdBase64(img, maxDim = 1024) {
    const sc = Math.min(1, maxDim / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.max(128, Math.round(img.width * sc));
    c.height = Math.max(128, Math.round(img.height * sc));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88).split(',')[1];
  }

  function polyArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      a += q[i].x * q[j].y - q[j].x * q[i].y;
    }
    return Math.abs(a) / 2;
  }

  function isConvexQuad(q) {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (Math.abs(cross) < 1e-3) return false;
      const s = cross > 0 ? 1 : -1;
      if (sign === 0) sign = s;
      else if (sign !== s) return false;
    }
    return true;
  }

  function intersectLines(p1, p2, p3, p4) {
    const a1 = p2.y - p1.y, b1 = p1.x - p2.x, c1 = a1 * p1.x + b1 * p1.y;
    const a2 = p4.y - p3.y, b2 = p3.x - p4.x, c2 = a2 * p3.x + b2 * p3.y;
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-6) return null;
    return { x: (b2 * c1 - b1 * c2) / det, y: (a1 * c2 - a2 * c1) / det };
  }

  // PRO LAYER 2: Wide (±9%) + Angle-Sweep (±4.5°) + RGB Color-Polarity Sub-Pixel Border Locker
  function lockQuadRazorTight(img, corners) {
    const W = img.width, H = img.height;
    const scale = Math.min(1, 560 / Math.max(W, H));
    const aw = Math.max(80, Math.round(W * scale));
    const ah = Math.max(80, Math.round(H * scale));

    const off = document.createElement('canvas');
    off.width = aw; off.height = ah;
    const ctx = off.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, aw, ah);
    const data = ctx.getImageData(0, 0, aw, ah).data;

    const sampleRGB = (x, y) => {
      const ix = Math.max(0, Math.min(aw - 1, Math.round(x)));
      const iy = Math.max(0, Math.min(ah - 1, Math.round(y)));
      const p = (iy * aw + ix) * 4;
      return [data[p], data[p + 1], data[p + 2]];
    };

    const q = corners.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4;
    const cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;

    // 1. Learn true card paper interior color (75th percentile inside central 50% of Gemini quad)
    const rs = [], gs = [], bs = [];
    for (let u = 0.25; u <= 0.75; u += 0.125) {
      for (let v = 0.25; v <= 0.75; v += 0.125) {
        const topX = q[0].x + (q[1].x - q[0].x) * u;
        const topY = q[0].y + (q[1].y - q[0].y) * u;
        const botX = q[3].x + (q[2].x - q[3].x) * u;
        const botY = q[3].y + (q[2].y - q[3].y) * u;
        const px = topX + (botX - topX) * v;
        const py = topY + (botY - topY) * v;
        const [r, g, b] = sampleRGB(px, py);
        rs.push(r); gs.push(g); bs.push(b);
      }
    }
    rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
    const p75 = Math.floor(rs.length * 0.75);
    const paperR = rs[p75] ?? 235, paperG = gs[p75] ?? 235, paperB = bs[p75] ?? 235;

    const cardSpan = Math.max(
      60,
      Math.min(
        (Math.hypot(q[1].x - q[0].x, q[1].y - q[0].y) + Math.hypot(q[2].x - q[3].x, q[2].y - q[3].y)) / 2,
        (Math.hypot(q[3].x - q[0].x, q[3].y - q[0].y) + Math.hypot(q[2].x - q[1].x, q[2].y - q[1].y)) / 2
      )
    );
    const maxShiftOut = Math.max(10, Math.round(cardSpan * 0.11));
    const maxShiftIn = Math.max(10, Math.round(cardSpan * 0.11));

    const fittedLines = [];

    for (let e = 0; e < 4; e++) {
      const p1 = q[e], p2 = q[(e + 1) % 4];
      const ex = p2.x - p1.x, ey = p2.y - p1.y;
      const len = Math.hypot(ex, ey);
      if (len < 24) {
        fittedLines.push([p1, p2]);
        continue;
      }

      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const tx0 = ex / len, ty0 = ey / len;
      let nx0 = -ty0, ny0 = tx0;
      if (nx0 * (cx - midX) + ny0 * (cy - midY) < 0) {
        nx0 = -nx0; ny0 = -ny0;
      }

      const scoreCandidate = (angDeg, offsetD, numSamples) => {
        const rad = (angDeg * Math.PI) / 180;
        const ca = Math.cos(rad), sa = Math.sin(rad);
        const tx = tx0 * ca - ty0 * sa;
        const ty = tx0 * sa + ty0 * ca;
        const nx = nx0 * ca - ny0 * sa;
        const ny = nx0 * sa + ny0 * ca;

        const scores = [];
        for (let s = 0; s < numSamples; s++) {
          const u = ((s / (numSamples - 1)) - 0.5) * len * 0.80;
          const bx = midX + tx * u + nx * offsetD;
          const by = midY + ty * u + ny * offsetD;
          if (bx < 4 || bx >= aw - 4 || by < 4 || by >= ah - 4) continue;

          // Sample at ±2.2px (sharp edge) and ±4.5px (soft focus camera edge)
          const in1 = sampleRGB(bx + nx * 2.2, by + ny * 2.2);
          const out1 = sampleRGB(bx - nx * 2.2, by - ny * 2.2);
          const in2 = sampleRGB(bx + nx * 4.5, by + ny * 4.5);
          const out2 = sampleRGB(bx - nx * 4.5, by - ny * 4.5);

          const jump1 = (Math.abs(in1[0] - out1[0]) + Math.abs(in1[1] - out1[1]) + Math.abs(in1[2] - out1[2])) / 3;
          const jump2 = (Math.abs(in2[0] - out2[0]) + Math.abs(in2[1] - out2[1]) + Math.abs(in2[2] - out2[2])) / 3;
          const colorJump = Math.max(jump1, jump2 * 0.92);

          // Polarity: inside should match card paper better than outside!
          const inPaperDist = (Math.abs(in2[0] - paperR) + Math.abs(in2[1] - paperG) + Math.abs(in2[2] - paperB)) / 3;
          const outPaperDist = (Math.abs(out2[0] - paperR) + Math.abs(out2[1] - paperG) + Math.abs(out2[2] - paperB)) / 3;

          let mult = 1.0;
          if (outPaperDist > inPaperDist + 10) mult = 1.48; // True card-to-background transition!
          else if (inPaperDist > outPaperDist + 16) mult = 0.42; // Wrong direction (likely inside text/photo)

          scores.push(colorJump * mult);
        }

        if (scores.length < Math.floor(numSamples * 0.45)) return -1;
        scores.sort((a, b) => a - b);
        // 60th percentile ignores fingers overlapping 25% of an edge & locks onto the clean straight border!
        const robustEdge = scores[Math.floor(scores.length * 0.60)];
        const distPrior = 1 - 0.24 * (Math.abs(offsetD) / (maxShiftOut + 4));
        const angPrior = 1 - 0.14 * (Math.abs(angDeg) / 5);
        return robustEdge * distPrior * angPrior;
      };

      // Coarse pass: angle sweep (-4.5° to +4.5°) x offset sweep (-maxShiftOut to +maxShiftIn)
      let bestScore = -1, bestAng = 0, bestOff = 0;
      const coarseAngles = [-4.5, -3.0, -1.5, 0, 1.5, 3.0, 4.5];
      for (const ang of coarseAngles) {
        for (let d = -maxShiftOut; d <= maxShiftIn; d += 2) {
          const sc = scoreCandidate(ang, d, 22);
          if (sc > bestScore) { bestScore = sc; bestAng = ang; bestOff = d; }
        }
      }

      // Fine sub-pixel pass around best winner
      const baseAng = bestAng, baseOff = bestOff;
      for (let ang = baseAng - 1.2; ang <= baseAng + 1.21; ang += 0.6) {
        for (let d = baseOff - 2.5; d <= baseOff + 2.51; d += 0.5) {
          const sc = scoreCandidate(ang, d, 30);
          if (sc > bestScore) { bestScore = sc; bestAng = ang; bestOff = d; }
        }
      }

      // Accept refined line if genuine contrast exists; add +1.1px inward trim to remove outer halo sliver
      if (bestScore >= 14) {
        const rad = (bestAng * Math.PI) / 180;
        const ca = Math.cos(rad), sa = Math.sin(rad);
        const tx = tx0 * ca - ty0 * sa;
        const ty = tx0 * sa + ty0 * ca;
        const nx = nx0 * ca - ny0 * sa;
        const ny = nx0 * sa + ny0 * ca;
        const shift = bestOff + 1.1;
        const cxLine = midX + nx * shift;
        const cyLine = midY + ny * shift;
        fittedLines.push([
          { x: cxLine - tx * len * 0.5, y: cyLine - ty * len * 0.5 },
          { x: cxLine + tx * len * 0.5, y: cyLine + ty * len * 0.5 }
        ]);
      } else {
        fittedLines.push([p1, p2]);
      }
    }

    const refined = [];
    for (let i = 0; i < 4; i++) {
      const prevL = fittedLines[(i + 3) % 4];
      const currL = fittedLines[i];
      const pt = intersectLines(prevL[0], prevL[1], currL[0], currL[1]);
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return corners;
      refined.push({
        x: Math.max(0, Math.min(W, pt.x / scale)),
        y: Math.max(0, Math.min(H, pt.y / scale))
      });
    }

    const ordered = orderQuad(refined);
    const origA = polyArea(corners);
    const refA = polyArea(ordered);
    if (!isConvexQuad(ordered) || refA < origA * 0.55 || refA > origA * 1.32) {
      return corners;
    }
    return ordered;
  }

  function parseGeminiQuad(data, W, H) {
    if (!data || !data.ok || !data.found) return null;
    const toPt = (arr) => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      const y = Number(arr[0]), x = Number(arr[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x: Math.max(0, Math.min(W, (x / 1000) * W)), y: Math.max(0, Math.min(H, (y / 1000) * H)) };
    };

    let boxQuad = null;
    if (Array.isArray(data.box_2d) && data.box_2d.length === 4) {
      const [ymin, xmin, ymax, xmax] = data.box_2d.map(Number);
      if ([ymin, xmin, ymax, xmax].every(Number.isFinite) && xmax > xmin + 40 && ymax > ymin + 40) {
        boxQuad = [
          { x: (xmin / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymin / 1000) * H },
          { x: (xmax / 1000) * W, y: (ymax / 1000) * H },
          { x: (xmin / 1000) * W, y: (ymax / 1000) * H }
        ];
      }
    }

    const pts = [toPt(data.tl), toPt(data.tr), toPt(data.br), toPt(data.bl)];
    if (pts.every(Boolean)) {
      const ordered = orderQuad(pts);
      const area = polyArea(ordered);
      const boxArea = boxQuad ? polyArea(boxQuad) : area;
      if (isConvexQuad(ordered) && area >= W * H * 0.05 && area <= W * H * 0.995 && area >= boxArea * 0.45) {
        return ordered;
      }
    }

    return boxQuad;
  }

  // PRO Gemini 3.8 Flash + Angle-Sweep Color-Polarity Tight Lock
  async function aiCropDetect(img, mode = 'card') {
    try {
      const base64 = imgToHdBase64(img, 1024);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);

      const res = await fetch('/api/auto-crop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({ mode, image: { mimeType: 'image/jpeg', data: base64 } })
      });
      clearTimeout(timer);

      if (res.status === 404) {
        return { corners: getDefaultCorners(img, 0.01), source: 'full', errorMsg: 'Update root worker.js for AI Auto-Crop' };
      }

      const data = await res.json().catch(() => null);
      const rawQuad = parseGeminiQuad(data, img.width, img.height);
      if (rawQuad) {
        const razorQuad = lockQuadRazorTight(img, rawQuad);
        return { corners: razorQuad, source: 'gemini', model: data.model };
      }
    } catch (err) {
      console.warn('Gemini AI auto-crop error:', err?.message || err);
    }

    return { corners: getDefaultCorners(img, 0.01), source: 'full' };
  }

  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      setProgress(true, '✨ Gemini 3.8 AI locking tight corners...', 55);
      const mode = state.cropTarget?.mode === 'multi' ? 'document' : 'card';
      const det = await aiCropDetect(state.cropImg, mode);
      state.corners = det.corners;
      zoomToCropBox();
      showToast(det.source === 'gemini' ? '✨ Gemini 3.8 Razor-Tight Crop locked!' : (det.errorMsg || 'Full frame set'));
    } catch (err) {
      console.error(err);
    } finally {
      setProgress(false);
    }
  };

  window.aiCropDetect = aiCropDetect;
})();
