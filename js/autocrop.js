(function () {
  let _aiWorker = null;
  let _reqId = 1;
  const _pending = new Map();
  let _aiState = { state: 'idle', text: '', pct: 0 };
  let _activeProgressModal = false;

  // Live DocAligner AI Status Bar on BOTH Aadhaar (A4) and Multi-Page A4
  function ensureStatusBanners() {
    const targets = [
      { id: 'docAlignerStatusBanner', beforeId: 'aadhaarDropZone' },
      { id: 'docAlignerStatusBannerMulti', beforeId: 'multiDropZone' }
    ];
    const banners = [];
    for (const t of targets) {
      let el = document.getElementById(t.id);
      if (!el) {
        const anchor = document.getElementById(t.beforeId);
        if (!anchor || !anchor.parentNode) continue;
        el = document.createElement('div');
        el.id = t.id;
        el.style.cssText = [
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
        el.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="da-txt">⚡ Preparing DocAligner AI...</span>
            <span class="da-pct" style="color:#38bdf8;white-space:nowrap;"></span>
          </div>
          <div class="da-track" style="width:100%;height:5px;background:rgba(148,163,184,0.2);border-radius:999px;overflow:hidden;margin-top:6px;">
            <div class="da-fill" style="height:100%;width:0%;background:linear-gradient(90deg,#3b82f6,#06b6d4,#8b5cf6);transition:width 0.15s ease;"></div>
          </div>
        `;
        anchor.parentNode.insertBefore(el, anchor);
      }
      banners.push(el);
    }
    return banners;
  }

  function updateStatusUI(st) {
    _aiState = st;
    const banners = ensureStatusBanners();

    for (const banner of banners) {
      const txtEl = banner.querySelector('.da-txt');
      const pctEl = banner.querySelector('.da-pct');
      const trackEl = banner.querySelector('.da-track');
      const fillEl = banner.querySelector('.da-fill');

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

    if (_activeProgressModal && (st.state === 'downloading' || st.state === 'init')) {
      setProgress(true, st.text, st.pct || 20);
    }
  }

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
    const c1 = document.createElement('canvas');
    c1.width = 256; c1.height = 256;
    const ctx1 = c1.getContext('2d', { willReadFrequently: true });
    ctx1.drawImage(img, 0, 0, 256, 256);
    const rgba256 = ctx1.getImageData(0, 0, 256, 256).data;
    c1.width = 0; c1.height = 0;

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

  // PURE DocAligner AI ONLY (Normal/basic local auto-crop fallback removed!)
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

      const errMsg = res?.error === 'MODEL_404'
        ? '⚠️ Upload models/docaligner-lcnet100.onnx to GitHub!'
        : res?.error === 'NO_CARD'
          ? '⚠️ DocAligner: Border unclear — use Crop'
          : `⚠️ DocAligner: ${res?.error || 'Failed'}`;

      return { corners: getDefaultCorners(img, 0.005), source: 'none', errorMsg: errMsg };
    } catch (err) {
      _activeProgressModal = false;
      return { corners: getDefaultCorners(img, 0.005), source: 'none', errorMsg: '⚠️ DocAligner error' };
    }
  }

  // Crop Modal "Auto" button -> PURE DocAligner AI ONLY
  window.runAutoDetect = async function () {
    if (!state.cropImg) return;
    try {
      const det = await docAlignerDetect(state.cropImg, true);
      state.corners = det.corners;
      zoomToCropBox();
      showToast(det.source === 'docaligner' ? `⚡ DocAligner locked (${det.ms || 50}ms)!` : (det.errorMsg || 'Full frame set'));
    } finally {
      _activeProgressModal = false;
      setProgress(false);
    }
  };

  // Replace core.js detectCardCornersAsync with PURE DocAligner AI ONLY (zero normal fallback!)
  window.detectCardCornersAsync = async function (img) {
    const det = await docAlignerDetect(img, false);
    if (det?.source === 'docaligner' && det.corners) {
      return { corners: det.corners };
    }
    return null;
  };

  function prewarmDocAligner() {
    if (_aiState.state === 'downloading' || _aiState.state === 'init' || _aiState.state === 'ready') return;
    ensureStatusBanners();
    getAiWorker().postMessage({ type: 'prewarm' });
  }

  document.addEventListener('click', (e) => {
    const card = e.target.closest('[onclick*="aadhaarTab"], [onclick*="multiTab"]');
    if (card) setTimeout(prewarmDocAligner, 120);
  }, true);

  window.docAlignerDetect = docAlignerDetect;
  window.prewarmDocAligner = prewarmDocAligner;
})();
