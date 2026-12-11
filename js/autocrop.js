(function () {
  let _aiWorker = null;
  let _reqId = 1;
  const _pending = new Map();
  let _aiState = { state: 'idle', text: '', pct: 0 };
  let _activeProgressModal = false;

  // ---------------- LIVE ON-SCREEN AI MODEL DOWNLOAD BANNER ----------------
  function ensureStatusBanner() {
    let banner = document.getElementById('docAlignerStatusBanner');
    if (banner) return banner;

    const dropZone = document.getElementById('aadhaarDropZone');
    if (!dropZone || !dropZone.parentNode) return null;

    banner = document.createElement('div');
    banner.id = 'docAlignerStatusBanner';
    banner.style.cssText = [
      'display:none',
      'margin-bottom:10px',
      'padding:8px 11px',
      'border-radius:10px',
      'background:rgba(15,23,42,0.88)',
      'border:1px solid rgba(56,189,248,0.35)',
      'font-size:0.75rem',
      'font-weight:700',
      'color:#e2e8f0'
    ].join(';');

    banner.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span id="daBannerText">⚡ Preparing DocAligner AI...</span>
        <span id="daBannerPct" style="color:#38bdf8;white-space:nowrap;"></span>
      </div>
      <div id="daBannerTrack" style="width:100%;height:5px;background:rgba(148,163,184,0.2);border-radius:999px;overflow:hidden;margin-top:6px;">
        <div id="daBannerFill" style="height:100%;width:0%;background:linear-gradient(90deg,#3b82f6,#06b6d4,#8b5cf6);transition:width 0.15s ease;"></div>
      </div>
    `;

    dropZone.parentNode.insertBefore(banner, dropZone);
    return banner;
  }

  function updateStatusUI(st) {
    _aiState = st;
    const banner = ensureStatusBanner();

    if (banner) {
      const txtEl = document.getElementById('daBannerText');
      const pctEl = document.getElementById('daBannerPct');
      const trackEl = document.getElementById('daBannerTrack');
      const fillEl = document.getElementById('daBannerFill');

      banner.style.display = 'block';
      if (txtEl) txtEl.textContent = st.text || '';

      if (st.state === 'downloading' || st.state === 'init') {
        banner.style.borderColor = 'rgba(56,189,248,0.5)';
        banner.style.color = '#e0f2fe';
        if (pctEl) pctEl.textContent = st.pct ? `${st.pct}%` : '';
        if (trackEl) trackEl.style.display = 'block';
        if (fillEl) fillEl.style.width = `${Math.max(4, Math.min(100, st.pct || 8))}%`;
      } else if (st.state === 'ready') {
        banner.style.borderColor = 'rgba(16,185,129,0.4)';
        banner.style.color = '#6ee7b7';
        if (pctEl) pctEl.textContent = '100%';
        if (trackEl) trackEl.style.display = 'none';
      } else if (st.state === 'error') {
        banner.style.borderColor = 'rgba(244,63,94,0.5)';
        banner.style.color = '#fda4af';
        if (pctEl) pctEl.textContent = '';
        if (trackEl) trackEl.style.display = 'none';
      }
    }

    // If an upload is actively waiting, mirror the exact live download % into the center progress modal too!
    if (_activeProgressModal && (st.state === 'downloading' || st.state === 'init')) {
      setProgress(true, st.text, st.pct || 20);
    }
  }

  // ---------------- BACKGROUND AI WORKER BRIDGE ----------------
  function getAiWorker() {
    if (_aiWorker) return _aiWorker;
    _aiWorker = new Worker('js/docaligner-worker.js');

    _aiWorker.onmessage = (e) => {
      const msg = e.data;
      if (!msg) return;
      if (msg.type === 'status') {
        updateStatusUI(msg);
      } else if (msg.type === 'result') {
        const p = _pending.get(msg.id);
        if (!p) return;
        _pending.delete(msg.id);
        p.resolve(msg);
      }
    };

    _aiWorker.onerror = (err) => {
      updateStatusUI({ state: 'error', text: '⚠️ DocAligner Worker failed to load', pct: 0 });
      for (const [, p] of _pending) {
        p.resolve({ ok: false, error: err?.message || 'WORKER_ERR' });
      }
      _pending.clear();
      _aiWorker = null;
    };

    return _aiWorker;
  }

  function extractBuffersForWorker(img) {
    // 1. 256x256 buffer for neural network (~1ms)
    const c1 = document.createElement('canvas');
    c1.width = 256; c1.height = 256;
    const ctx1 = c1.getContext('2d', { willReadFrequently: true });
    ctx1.drawImage(img, 0, 0, 256, 256);
    const rgba256 = ctx1.getImageData(0, 0, 256, 256).data;
    c1.width = 0; c1.height = 0;

    // 2. 520px buffer for edge polish inside background worker (~2ms)
    const sc = Math.min(1, 520 / Math.max(img.width, img.height));
    const pw = Math.max(80, Math.round(img.width * sc));
    const ph = Math.max(80, Math.round(img.height * sc));
    const c2 = document.createElement('canvas');
    c2.width = pw; c2.height = ph;
    const ctx2 = c2.getContext('2d', { willReadFrequently: true });
    ctx2.drawImage(img, 0, 0, pw, ph);
    const rgbaPolish = ctx2.getImageData(0, 0, pw, ph).data;
    c2.width = 0; c2.height = 0;

    return { rgba256, rgbaPolish, polishW: pw, polishH: ph };
  }

  // Main Non-Blocking Detection Call (0% UI Freeze!)
  async function docAlignerDetect(img, showModal = true) {
    try {
      const worker = getAiWorker();
      if (showModal) {
        _activeProgressModal = true;
        if (_aiState.state === 'downloading' || _aiState.state === 'init') {
          setProgress(true, _aiState.text, _aiState.pct || 25);
        } else if (_aiState.state !== 'ready') {
          setProgress(true, '📥 Preparing DocAligner AI...', 15);
        } else {
          setProgress(true, '⚡ DocAligner AI detecting card...', 55);
        }
        // Yield 1 animation frame so modal renders smoothly before canvas grab
        await new Promise((r) => requestAnimationFrame(r));
      }

      const { rgba256, rgbaPolish, polishW, polishH } = extractBuffersForWorker(img);
      const id = _reqId++;

      const res = await new Promise((resolve) => {
        const timeout = setTimeout(() => {
          _pending.delete(id);
          resolve({ ok: false, error: 'TIMEOUT' });
        }, 45000);

        _pending.set(id, {
          resolve: (val) => { clearTimeout(timeout); resolve(val); }
        });

        worker.postMessage(
          {
            type: 'detect',
            id,
            rgba256: rgba256.buffer,
            rgbaPolish: rgbaPolish.buffer,
            polishW,
            polishH,
            origW: img.width,
            origH: img.height
          },
          [rgba256.buffer, rgbaPolish.buffer]
        );
      });

      _activeProgressModal = false;

      if (res && res.ok && res.corners) {
        return { corners: res.corners, source: 'docaligner', confidence: res.confidence, ms: res.ms };
      }
      if (res?.error === 'MODEL_404') {
        return {
          corners: getDefaultCorners(img, 0.01),
          source: 'missing',
          errorMsg: '⚠️ Upload models/docaligner-lcnet100.onnx to GitHub!'
        };
      }
    } catch (err) {
      _activeProgressModal = false;
      console.warn('DocAligner bridge error:', err);
    }

    // Fallback to existing core.js local worker detector
    if (typeof _origDetectAsync === 'function') {
      try {
        const loc = await _origDetectAsync(img);
        if (loc?.corners) return { corners: loc.corners, source: 'fallback' };
      } catch {}
    }
    return { corners: getDefaultCorners(img, 0.01), source: 'full' };
  }

  // Upgrade Crop Modal "Auto" button to use Background DocAligner AI
  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      const det = await docAlignerDetect(state.cropImg, true);
      state.corners = det.corners;
      zoomToCropBox();
      if (det.source === 'docaligner') {
        showToast(`⚡ DocAligner locked (${det.ms || 50}ms)!`);
      } else if (det.errorMsg) {
        showToast(det.errorMsg);
      } else {
        showToast('Auto-crop applied');
      }
    } catch (err) {
      console.error(err);
    } finally {
      _activeProgressModal = false;
      setProgress(false);
    }
  };

  // Upgrade Multi-Page auto-crop to use Background DocAligner AI
  const _origDetectAsync = window.detectCardCornersAsync;
  window.detectCardCornersAsync = async function (img) {
    if (_aiState.state !== 'error') {
      const det = await docAlignerDetect(img, false);
      if (det?.source === 'docaligner' && det.corners) {
        return { corners: det.corners };
      }
    }
    return typeof _origDetectAsync === 'function' ? _origDetectAsync(img) : { corners: getDefaultCorners(img, 0.02) };
  };

  // Pre-warm in background thread (with visible on-screen download bar!) when opening Aadhaar or Multi-Page
  function prewarmDocAligner() {
    if (_aiState.state === 'downloading' || _aiState.state === 'init' || _aiState.state === 'ready') return;
    ensureStatusBanner();
    getAiWorker().postMessage({ type: 'prewarm' });
  }

  document.addEventListener('click', (e) => {
    const card = e.target.closest('[onclick*="aadhaarTab"], [onclick*="multiTab"]');
    if (card) setTimeout(prewarmDocAligner, 120);
  }, true);

  window.docAlignerDetect = docAlignerDetect;
  window.prewarmDocAligner = prewarmDocAligner;
})();
