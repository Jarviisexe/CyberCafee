(function () {
  const html = `
    <button class="ai-fab" id="aiFabBtn" title="Open Gemini AI Assistant">
      <span>✨</span>
      <span>AI Chat</span>
    </button>

    <aside class="ai-drawer" id="aiDrawer" aria-label="Gemini AI Assistant">
      <div class="ai-header">
        <div class="ai-title-wrap">
          <div class="ai-logo-dot">✨</div>
          <div>
            <strong>DocStudio AI</strong>
            <span>Autonomous Gemini • Full Control</span>
          </div>
        </div>
        <div class="ai-head-actions">
          <button class="ai-icon-btn" id="aiClearBtn" title="Clear Chat">🗑️</button>
          <button class="ai-icon-btn" id="aiFullBtn" title="Full Screen">⛶</button>
          <button class="ai-icon-btn" id="aiCloseBtn" title="Close">✕</button>
        </div>
      </div>

      <div class="ai-messages" id="aiMessages">
        <div class="ai-msg bot">Namaste! Main <b>DocStudio AI</b> hoon ✨
Mujhe poora control mila hua hai — aap kuch bhi naturally bol sakte ho:
• Photo bhej kar sirf "6" ya "12 white bg" likho
• "Enhance + white background + passport"
• "3+3 banao", "50kb pdf", "Aadhaar B&W print"
• Ya koi bhi normal Gemini sawal pucho!</div>
      </div>

      <div class="ai-quick-prompts">
        <button class="ai-quick-btn" data-prompt="Is photo ko HD enhance aur clean karo">✨ HD Enhance</button>
        <button class="ai-quick-btn" data-prompt="Background remove karo">🪄 Remove BG</button>
        <button class="ai-quick-btn" data-prompt="White background karke 6 passport photo banao">📸 White BG + 6</button>
        <button class="ai-quick-btn" data-prompt="100KB mein compress karo">📐 100KB</button>
      </div>

      <div class="ai-footer">
        <div class="ai-footer-inner">
          <div class="ai-attach-preview" id="aiAttachPreview">
            <img id="aiAttachThumb" alt="Attached" />
            <span id="aiAttachName">image.jpg</span>
            <button class="ai-icon-btn" id="aiAttachRemove" type="button">✕</button>
          </div>
          <div class="ai-input-row">
            <input type="file" id="aiFileInput" accept="image/*" hidden />
            <button class="ai-icon-btn" id="aiUploadBtn" type="button" title="Attach Photo" style="height:42px; padding:0 12px;">📎</button>
            <textarea id="aiTextInput" class="ai-textarea" rows="1" placeholder="Type anything (e.g. '6', 'white bg', 'enhance')..."></textarea>
            <button class="ai-send-btn" id="aiSendBtn" type="button">Send</button>
          </div>
        </div>
      </div>
    </aside>
  `;

  document.body.insertAdjacentHTML("beforeend", html);

  const fabBtn = document.getElementById("aiFabBtn");
  const navBtn = document.getElementById("navAiBtn");
  const drawer = document.getElementById("aiDrawer");
  const fullBtn = document.getElementById("aiFullBtn");
  const closeBtn = document.getElementById("aiCloseBtn");
  const clearBtn = document.getElementById("aiClearBtn");
  const messagesEl = document.getElementById("aiMessages");
  const fileInput = document.getElementById("aiFileInput");
  const uploadBtn = document.getElementById("aiUploadBtn");
  const textInput = document.getElementById("aiTextInput");
  const sendBtn = document.getElementById("aiSendBtn");
  const attachPreview = document.getElementById("aiAttachPreview");
  const attachThumb = document.getElementById("aiAttachThumb");
  const attachName = document.getElementById("aiAttachName");
  const attachRemove = document.getElementById("aiAttachRemove");

  let chatHistory = [];
  let pendingImage = null;
  let lastImageFile = null;
  let isBusy = false;
  let removeBgFn = null;

  function openChat() {
    drawer.classList.add("open");
    fabBtn.classList.add("hidden");
    setTimeout(() => textInput.focus(), 60);
  }

  function closeChat() {
    drawer.classList.remove("open");
    drawer.classList.remove("fullscreen");
    fullBtn.textContent = "⛶";
    fabBtn.classList.remove("hidden");
  }

  function toggleChat() {
    if (drawer.classList.contains("open")) closeChat();
    else openChat();
  }

  function toggleFullscreen() {
    const isFull = drawer.classList.toggle("fullscreen");
    fullBtn.textContent = isFull ? "🗗" : "⛶";
    fullBtn.title = isFull ? "Side Panel" : "Full Screen";
  }

  fabBtn.addEventListener("click", openChat);
  if (navBtn) navBtn.addEventListener("click", toggleChat);
  closeBtn.addEventListener("click", closeChat);
  fullBtn.addEventListener("click", toggleFullscreen);

  clearBtn.addEventListener("click", () => {
    chatHistory = [];
    messagesEl.innerHTML = `<div class="ai-msg bot">Chat cleared. Koi naya sawal puchein ya photo upload karein ✨</div>`;
  });

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawer.classList.contains("open")) {
      if (drawer.classList.contains("fullscreen")) toggleFullscreen();
      else closeChat();
    }
  });

  document.querySelectorAll(".ai-quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      textInput.value = btn.dataset.prompt;
      sendMessage();
    });
  });

  uploadBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) {
      attachFile(e.target.files[0]);
      fileInput.value = "";
    }
  });

  attachRemove.addEventListener("click", clearAttachment);

  textInput.addEventListener("paste", (e) => {
    const items = (e.clipboardData || e.originalEvent?.clipboardData)?.items || [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        attachFile(item.getAsFile());
        break;
      }
    }
  });

  drawer.addEventListener("dragover", (e) => e.preventDefault());
  drawer.addEventListener("drop", (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f && f.type.startsWith("image/")) attachFile(f);
  });

  textInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  sendBtn.addEventListener("click", sendMessage);

  function getAppContext() {
    const activeSec = document.querySelector(".tab-view.active");
    return {
      activeTab: activeSec ? activeSec.id : "homeTab",
      hasChatImage: Boolean(lastImageFile || pendingImage),
      passportLoadedCount: document.querySelectorAll("#ppPersonTabs .has-file").length,
      aadhaarFront: document.getElementById("frontStatus")?.textContent || "Empty",
      aadhaarBack: document.getElementById("backStatus")?.textContent || "Empty",
      multiPageCount: document.getElementById("pageCountBadge")?.textContent || "0/50"
    };
  }

  function packImageInMemory(file, maxDim = 1200) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          const r = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        const dataUrl = c.toDataURL("image/jpeg", 0.92);
        c.toBlob((blob) => {
          const safeFile = new File([blob], file.name || "photo.jpg", { type: "image/jpeg" });
          resolve({
            file: safeFile,
            dataUrl,
            mimeType: "image/jpeg",
            base64: dataUrl.split(",")[1]
          });
        }, "image/jpeg", 0.92);
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  async function attachFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const packed = await packImageInMemory(file, 1200);
    pendingImage = packed;
    lastImageFile = packed.file;
    attachThumb.src = packed.dataUrl;
    attachName.textContent = packed.file.name || "photo.jpg";
    attachPreview.classList.add("show");
  }

  function clearAttachment() {
    pendingImage = null;
    attachPreview.classList.remove("show");
    attachThumb.src = "";
  }

  function createProgressBubble(label, indeterminate = true) {
    const div = document.createElement("div");
    div.className = "ai-msg bot";
    div.innerHTML = `
      <div class="ai-proc-card">
        <div class="ai-proc-top">
          <div class="ai-proc-spin"></div>
          <span class="ai-proc-label"></span>
        </div>
        <div class="ai-proc-track">
          <div class="ai-proc-fill ${indeterminate ? "indeterminate" : ""}"></div>
        </div>
      </div>
    `;
    const labelEl = div.querySelector(".ai-proc-label");
    const fillEl = div.querySelector(".ai-proc-fill");
    labelEl.textContent = label;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;

    return {
      update(text, pct = null) {
        labelEl.textContent = text;
        if (pct !== null) {
          fillEl.classList.remove("indeterminate");
          fillEl.style.width = `${Math.max(4, Math.min(100, pct))}%`;
        }
        messagesEl.scrollTop = messagesEl.scrollHeight;
      },
      remove() {
        div.remove();
      }
    };
  }

  async function waitForGlobal(fnName, fallbackScript = null, timeoutMs = 5000) {
    const start = Date.now();
    let injected = false;
    while (typeof window[fnName] !== "function") {
      if (!injected && fallbackScript && Date.now() - start > 500) {
        injected = true;
        if (!document.querySelector(`script[src*="${fallbackScript}"]`)) {
          const s = document.createElement("script");
          s.type = "module";
          s.src = fallbackScript;
          document.body.appendChild(s);
        }
      }
      if (Date.now() - start > timeoutMs) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  function pushFileToInput(inputId, file) {
    const input = document.getElementById(inputId);
    if (!input || !file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  // ---------------- IMAGE EDITING ENGINES ----------------
  function runChatRemoveBg(bgColor = "transparent") {
    return new Promise(async (resolve) => {
      if (!lastImageFile) {
        return resolve({ ok: false, error: "No image attached in chat yet." });
      }

      const prog = createProgressBubble("🪄 AI Background Remover load ho raha hai...", false);
      prog.update("🪄 AI Background Remover load ho raha hai...", 8);

      try {
        if (!removeBgFn) {
          const mod = await import("https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm");
          removeBgFn = mod.removeBackground || mod.default;
        }

        prog.update("🪄 Background remove ho raha hai... 15%", 15);
        const blob = await removeBgFn(lastImageFile, {
          model: "isnet_fp16",
          output: { format: "image/png", type: "foreground" },
          progress: (key, current, total) => {
            if (total > 0) {
              const pct = Math.min(98, Math.max(10, Math.round((current / total) * 100)));
              const msg = key.includes("fetch")
                ? `📥 AI Model Download (${pct}%) — One-time...`
                : `🪄 Background removing... ${pct}%`;
              prog.update(msg, pct);
            }
          }
        });

        prog.update("✨ Final photo tayyar ho rahi hai...", 99);
        const fgUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          URL.revokeObjectURL(fgUrl);
          const c = document.createElement("canvas");
          c.width = img.width;
          c.height = img.height;
          const ctx = c.getContext("2d");

          const isTransparent = !bgColor || bgColor === "transparent";
          if (!isTransparent) {
            ctx.fillStyle = bgColor;
            ctx.fillRect(0, 0, c.width, c.height);
          }
          ctx.drawImage(img, 0, 0);

          const mime = isTransparent ? "image/png" : "image/jpeg";
          const ext = isTransparent ? "png" : "jpg";
          c.toBlob((outBlob) => {
            prog.remove();
            const outFile = new File([outBlob], `bg-removed.${ext}`, { type: mime });
            lastImageFile = outFile;
            const label = isTransparent ? "✅ Background removed (Transparent PNG)" : `✅ Background changed (${bgColor})`;
            appendBotMessage(label, URL.createObjectURL(outBlob), outFile);
            resolve({ ok: true, bgColor, filename: outFile.name });
          }, mime, 0.95);
        };
        img.onerror = () => { prog.remove(); resolve({ ok: false, error: "Image decode failed" }); };
        img.src = fgUrl;
      } catch (err) {
        prog.remove();
        resolve({ ok: false, error: err.message || "Background removal failed" });
      }
    });
  }

  function applyHdEnhanceCanvas(img) {
    const maxDim = 1100;
    let w = img.width, h = img.height;
    if (w > maxDim || h > maxDim) {
      const r = Math.min(maxDim / w, maxDim / h);
      w = Math.round(w * r);
      h = Math.round(h * r);
    }

    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const src = new Uint8ClampedArray(data);

    const hist = new Uint32Array(256);
    const total = w * h;
    for (let i = 0; i < src.length; i += 4) {
      const lum = Math.min(255, Math.round(0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2]));
      hist[lum]++;
    }

    let low = 0, high = 255, acc = 0;
    for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= total * 0.015) { low = i; break; } }
    acc = 0;
    for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc >= total * 0.015) { high = i; break; } }

    const gammaLUT = new Uint8Array(256);
    const rangeLUT = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      gammaLUT[i] = Math.round(255 * Math.pow(i / 255, 0.88));
      rangeLUT[i] = Math.exp(-(i * i) / (2 * 24 * 24));
    }

    if (high - low > 30) {
      for (let i = 0; i < src.length; i += 4) {
        src[i] = gammaLUT[src[i]];
        src[i + 1] = gammaLUT[src[i + 1]];
        src[i + 2] = gammaLUT[src[i + 2]];

        const lum = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
        if (lum > 4) {
          const stretched = Math.max(0, Math.min(255, ((lum - low) / (high - low)) * 242 + 6));
          const ratio = 1 + ((stretched / lum) - 1) * 0.42;
          src[i] = Math.min(255, src[i] * ratio);
          src[i + 1] = Math.min(255, src[i + 1] * ratio);
          src[i + 2] = Math.min(255, src[i + 2] * ratio);
        }
      }
    }

    const offsets = [-w * 4 - 4, -w * 4, -w * 4 + 4, -4, 0, 4, w * 4 - 4, w * 4, w * 4 + 4];
    const spatialW = [1, 2, 1, 2, 4, 2, 1, 2, 1];

    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        const cR = src[idx], cG = src[idx + 1], cB = src[idx + 2];

        let sumR = 0, sumG = 0, sumB = 0, wSum = 0;
        let blurR = 0, blurG = 0, blurB = 0;

        for (let k = 0; k < 9; k++) {
          const nIdx = idx + offsets[k];
          const nR = src[nIdx], nG = src[nIdx + 1], nB = src[nIdx + 2];
          const sw = spatialW[k];

          blurR += nR * sw; blurG += nG * sw; blurB += nB * sw;
          const diff = Math.min(255, Math.round((Math.abs(cR - nR) + Math.abs(cG - nG) + Math.abs(cB - nB)) / 3));
          const bw = sw * rangeLUT[diff];
          sumR += nR * bw; sumG += nG * bw; sumB += nB * bw;
          wSum += bw;
        }

        const baseR = cR + (sumR / wSum - cR) * 0.55;
        const baseG = cG + (sumG / wSum - cG) * 0.55;
        const baseB = cB + (sumB / wSum - cB) * 0.55;

        let outR = baseR + (cR - blurR / 16) * 0.85;
        let outG = baseG + (cG - blurG / 16) * 0.85;
        let outB = baseB + (cB - blurB / 16) * 0.85;

        const avg = (outR + outG + outB) / 3;
        outR = avg + (outR - avg) * 1.1;
        outG = avg + (outG - avg) * 1.1;
        outB = avg + (outB - avg) * 1.1;

        data[idx] = Math.max(0, Math.min(255, outR));
        data[idx + 1] = Math.max(0, Math.min(255, outG));
        data[idx + 2] = Math.max(0, Math.min(255, outB));
      }
    }

    ctx.putImageData(imgData, 0, 0);
    return c;
  }

  async function runGeminiAiImageEdit(prompt) {
    const prog = createProgressBubble("🎨 Gemini AI Image Engine chal raha hai...", true);
    try {
      let packed = null;
      if (lastImageFile) packed = await packImageInMemory(lastImageFile, 1024);

      const res = await fetch("/api/image-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt,
          image: packed ? { mimeType: packed.mimeType, data: packed.base64 } : null
        })
      });

      const data = await res.json();
      prog.remove();

      if (!data.ok || !data.image) {
        return {
          ok: false,
          billingRequired: Boolean(data.billingRequired),
          error: data.billingRequired
            ? "Google Gemini Free Tier does not include Nano Banana image generation (billing required on Google AI Studio)."
            : (data.error || "AI image edit failed")
        };
      }

      const bin = atob(data.image.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const outBlob = new Blob([bytes], { type: data.image.mimeType || "image/png" });
      const outFile = new File([outBlob], "gemini-edit.png", { type: outBlob.type });
      lastImageFile = outFile;
      appendBotMessage(data.text || "✨ AI Photo ready!", URL.createObjectURL(outBlob), outFile);
      return { ok: true };
    } catch (err) {
      prog.remove();
      return { ok: false, error: err.message };
    }
  }

  function applyChatImageEdit(operation, targetKb = 100) {
    return new Promise((resolve) => {
      if (!lastImageFile) return resolve({ ok: false, error: "No image attached in chat yet." });

      const prog = createProgressBubble(
        operation === "enhance" ? "✨ HD Enhance & Clean ho raha hai..." : `🎨 Editing photo (${operation})...`,
        true
      );
      const url = URL.createObjectURL(lastImageFile);
      const img = new Image();
      img.onload = async () => {
        URL.revokeObjectURL(url);

        if (operation === "to_pdf") {
          if (!window.jspdf?.jsPDF) {
            prog.remove();
            return resolve({ ok: false, error: "PDF library still loading, try again." });
          }
          const { jsPDF } = window.jspdf;
          const orient = img.width > img.height ? "l" : "p";
          const pdf = new jsPDF({ orientation: orient, unit: "mm", format: "a4" });
          const pageW = orient === "l" ? 297 : 210;
          const pageH = orient === "l" ? 210 : 297;
          const margin = 10;
          const s = Math.min((pageW - margin * 2) / img.width, (pageH - margin * 2) / img.height);
          const w = img.width * s, h = img.height * s;
          const c = document.createElement("canvas");
          c.width = img.width; c.height = img.height;
          c.getContext("2d").drawImage(img, 0, 0);
          pdf.addImage(c.toDataURL("image/jpeg", 0.92), "JPEG", (pageW - w) / 2, (pageH - h) / 2, w, h);
          pdf.save(`photo-${Date.now()}.pdf`);
          prog.remove();
          return resolve({ ok: true, message: "PDF downloaded." });
        }

        if (operation === "compress_kb") {
          const kb = Math.max(10, Number(targetKb) || 100);
          const targetBytes = kb * 1024;
          let scale = 1.0, bestBlob = null;
          for (let pass = 0; pass < 7; pass++) {
            const c = document.createElement("canvas");
            c.width = Math.max(60, Math.round(img.width * scale));
            c.height = Math.max(60, Math.round(img.height * scale));
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, c.width, c.height);
            ctx.drawImage(img, 0, 0, c.width, c.height);
            let lo = 0.15, hi = 0.94, hit = false;
            for (let i = 0; i < 7; i++) {
              const mid = (lo + hi) / 2;
              const b = await new Promise((r) => c.toBlob(r, "image/jpeg", mid));
              if (b.size <= targetBytes) { bestBlob = b; lo = mid; hit = true; }
              else hi = mid;
            }
            if (hit) break;
            scale *= 0.72;
          }
          prog.remove();
          if (bestBlob) {
            const outFile = new File([bestBlob], `compressed-${kb}kb.jpg`, { type: "image/jpeg" });
            lastImageFile = outFile;
            const kbSize = (bestBlob.size / 1024).toFixed(1);
            appendBotMessage(`✅ Compressed to ${kbSize} KB!`, URL.createObjectURL(bestBlob), outFile);
            return resolve({ ok: true, size_kb: kbSize });
          }
          return resolve({ ok: false, error: "Could not compress" });
        }

        let outCanvas;
        if (operation === "enhance") {
          outCanvas = applyHdEnhanceCanvas(img);
        } else {
          outCanvas = document.createElement("canvas");
          const ctx = outCanvas.getContext("2d");
          if (operation === "rotate90" || operation === "rotate180") {
            const deg = operation === "rotate180" ? 180 : 90;
            outCanvas.width = deg === 90 ? img.height : img.width;
            outCanvas.height = deg === 90 ? img.width : img.height;
            ctx.translate(outCanvas.width / 2, outCanvas.height / 2);
            ctx.rotate((deg * Math.PI) / 180);
            ctx.drawImage(img, -img.width / 2, -img.height / 2);
          } else if (operation === "fliph" || operation === "flipv") {
            outCanvas.width = img.width; outCanvas.height = img.height;
            ctx.translate(operation === "fliph" ? outCanvas.width : 0, operation === "flipv" ? outCanvas.height : 0);
            ctx.scale(operation === "fliph" ? -1 : 1, operation === "flipv" ? -1 : 1);
            ctx.drawImage(img, 0, 0);
          } else if (operation === "crop_passport" || operation === "crop_square") {
            const tw = 720, th = operation === "crop_square" ? 720 : 900;
            outCanvas.width = tw; outCanvas.height = th;
            const scale = Math.max(tw / img.width, th / img.height);
            const dw = img.width * scale, dh = img.height * scale;
            ctx.drawImage(img, (tw - dw) / 2, (th - dh) / 2, dw, dh);
          } else if (operation === "sharpen") {
            outCanvas.width = img.width; outCanvas.height = img.height;
            ctx.drawImage(img, 0, 0);
            const imgData = ctx.getImageData(0, 0, outCanvas.width, outCanvas.height);
            const pix = imgData.data;
            const copy = new Uint8ClampedArray(pix);
            const w = outCanvas.width, h = outCanvas.height;
            for (let y = 1; y < h - 1; y++) {
              for (let x = 1; x < w - 1; x++) {
                const i = (y * w + x) * 4;
                for (let ch = 0; ch < 3; ch++) {
                  const center = copy[i + ch];
                  const avg = (copy[i - 4 + ch] + copy[i + 4 + ch] + copy[i - w * 4 + ch] + copy[i + w * 4 + ch]) * 0.25;
                  pix[i + ch] = Math.max(0, Math.min(255, center + (center - avg) * 0.7));
                }
              }
            }
            ctx.putImageData(imgData, 0, 0);
          } else {
            outCanvas.width = img.width; outCanvas.height = img.height;
            if (operation === "bw") ctx.filter = "grayscale(1) contrast(1.15)";
            else if (operation === "bright") ctx.filter = "brightness(1.15) contrast(1.06)";
            else if (operation === "contrast") ctx.filter = "contrast(1.28) saturate(1.12)";
            else if (operation === "blur") ctx.filter = "blur(4px)";
            ctx.drawImage(img, 0, 0);
          }
        }

        outCanvas.toBlob((blob) => {
          prog.remove();
          const editedFile = new File([blob], `edited-${operation}.jpg`, { type: "image/jpeg" });
          lastImageFile = editedFile;
          const msg = operation === "enhance" ? "✨ HD Enhance & Clean ready!" : `✅ Edited (${operation}) ready!`;
          appendBotMessage(msg, URL.createObjectURL(blob), editedFile);
          resolve({ ok: true, operation });
        }, "image/jpeg", 0.94);
      };
      img.onerror = () => { prog.remove(); resolve({ ok: false, error: "Image load failed" }); };
      img.src = url;
    });
  }

  // ---------------- NATIVE GEMINI FUNCTION EXECUTOR ----------------
  async function executeToolCall(fnCall) {
    const name = fnCall.name;
    const args = fnCall.args || {};

    if (name === "open_tool") {
      if (args.tab && window.switchTab) {
        window.switchTab(args.tab);
        return { ok: true, opened: args.tab };
      }
      return { ok: false, error: "Invalid tab" };
    }

    if (name === "process_chat_photo") {
      const op = args.operation;
      if (op === "remove_bg") return await runChatRemoveBg(args.bg_color || "transparent");
      if (op === "ai_edit") return await runGeminiAiImageEdit(args.prompt || "Enhance this photo");
      return await applyChatImageEdit(op, args.target_kb);
    }

    if (name === "setup_passport_sheet") {
      const prog = createProgressBubble("📸 Passport Studio set ho raha hai...", true);
      window.switchTab("passportTab");
      const ready = await waitForGlobal("handlePassportPaste", "js/passport.js");
      if (!ready) {
        prog.remove();
        return { ok: false, error: "Passport module failed to load" };
      }

      if (args.clear_all) {
        document.getElementById("ppClearAllBtn")?.click();
      }
      if ([1, 2, 3].includes(Number(args.mode))) {
        document.querySelector(`#ppModeGroup [data-ppmode="${args.mode}"]`)?.click();
      }
      if (args.person_slot && args.person_slot >= 1 && args.person_slot <= 5) {
        document.getElementById(`ppPersonTab${args.person_slot - 1}`)?.click();
      }
      if (args.rows) {
        const r = Math.max(1, Math.min(6, Number(args.rows)));
        document.querySelector(`#ppRowTemplates [data-rows="${r}"]`)?.click();
      }
      if (args.border) {
        document.querySelector(`#ppBorderTemplates [data-border="${args.border}"]`)?.click();
      }
      if (args.tone) {
        const map = {
          none: "none",
          bright: "brightness(1.06) contrast(1.05)",
          warm: "saturate(1.12) sepia(0.08) brightness(1.03)",
          bw: "grayscale(1) contrast(1.1)"
        };
        const f = map[args.tone] || "none";
        document.querySelector(`#ppFilterTemplates [data-filter="${f}"]`)?.click();
      }

      if (args.load_chat_photo) {
        if (!lastImageFile) {
          prog.remove();
          return { ok: false, error: "No image in chat to load into Passport Studio." };
        }
        window.handlePassportPaste(lastImageFile);
        // Wait for async image decode in passport.js
        const t0 = Date.now();
        while (Date.now() - t0 < 2000) {
          const emptyEl = document.getElementById("ppEmptyMsg");
          if (emptyEl && emptyEl.style.display === "none") break;
          await new Promise((r) => setTimeout(r, 50));
        }
        await new Promise((r) => setTimeout(r, 80));
      }

      if (args.download_jpg) document.getElementById("ppDownloadBtn")?.click();
      if (args.print_sheet) document.getElementById("ppPrintBtn")?.click();

      prog.remove();
      if (drawer.classList.contains("fullscreen")) toggleFullscreen();
      return { ok: true, message: "Passport Studio updated successfully." };
    }

    if (name === "setup_aadhaar_sheet") {
      const prog = createProgressBubble("🪪 Aadhaar Sheet set ho rahi hai...", true);
      window.switchTab("aadhaarTab");
      await waitForGlobal("renderA4");

      if (args.clear_all && window.clearAllAadhaar) window.clearAllAadhaar();
      if (args.target_side && window.setNextTarget) window.setNextTarget(args.target_side);
      if (args.load_chat_photo && lastImageFile) {
        pushFileToInput("aadhaarFileInput", lastImageFile);
        await new Promise((r) => setTimeout(r, 250));
      }
      if (args.swap_sides && window.swapAadhaarSides) window.swapAadhaarSides();
      if (args.filter) document.querySelector(`#aadhaarTab [data-filter="${args.filter}"]`)?.click();
      if (args.size) document.querySelector(`#aadhaarTab [data-size="${args.size}"]`)?.click();
      if (typeof args.show_border === "boolean") {
        const cb = document.getElementById("borderCheck");
        if (cb) { cb.checked = args.show_border; window.renderA4?.(); }
      }
      if (args.export_type === "pdf") window.downloadAadhaarPDF?.();
      else if (args.export_type === "jpg") window.downloadAadhaarJPG?.();
      else if (args.export_type === "print") window.printAadhaar?.();
      else if (args.export_type === "multipage") window.addAadhaarToMultiPage?.();

      prog.remove();
      if (drawer.classList.contains("fullscreen")) toggleFullscreen();
      return { ok: true, message: "Aadhaar tool updated." };
    }

    if (name === "setup_card_print") {
      const prog = createProgressBubble("💳 Card Print set ho raha hai...", true);
      window.switchTab("cardPrintTab");
      await waitForGlobal("renderCardPrintA4", "js/cardprint.js");

      if (args.card_count) document.querySelector(`#cpCountGroup [data-cpcount="${args.card_count}"]`)?.click();
      if (args.card_mode) document.querySelector(`#cpModeGroup [data-cpmode="${args.card_mode}"]`)?.click();
      if (typeof args.border_enabled === "boolean") {
        const cb = document.getElementById("cpBorderCheck");
        if (cb) { cb.checked = args.border_enabled; window.renderCardPrintA4?.(); }
      }
      if (args.load_chat_photo && lastImageFile) {
        pushFileToInput("cpFileInput", lastImageFile);
        await new Promise((r) => setTimeout(r, 300));
      }
      if (args.export_type === "pdf") window.downloadCardPrintPDF?.();
      else if (args.export_type === "jpg") window.downloadCardPrintJPG?.();
      else if (args.export_type === "print") window.printCardPrintA4?.();
      else if (args.export_type === "multipage") window.addCardPrintToMultiPage?.();

      prog.remove();
      if (drawer.classList.contains("fullscreen")) toggleFullscreen();
      return { ok: true, message: "Card Print updated." };
    }

    if (name === "resize_document") {
      const prog = createProgressBubble("📐 Resize Tool set ho raha hai...", true);
      window.switchTab("resizeTab");
      await waitForGlobal("processResizeFile", "js/resize.js");

      if (args.target_size) {
        const valEl = document.getElementById("targetSizeVal");
        if (valEl) valEl.value = args.target_size;
      }
      if (args.unit) {
        const unitEl = document.getElementById("targetSizeUnit");
        if (unitEl) unitEl.value = args.unit;
      }
      if (args.format) {
        const fmtEl = document.getElementById("resizeOutputFormat");
        if (fmtEl) { fmtEl.value = args.format; window.onOutputFormatChange?.(); }
      }
      if (args.load_chat_photo && lastImageFile) {
        if (typeof window.handleResizeUpload === "function") await window.handleResizeUpload(lastImageFile);
        else pushFileToInput("resizeFileInput", lastImageFile);
        await new Promise((r) => setTimeout(r, 300));
      }
      if (args.filename) {
        const nameEl = document.getElementById("resizeFileNameInput");
        if (nameEl) nameEl.value = args.filename;
      }
      if (window.processResizeFile) await window.processResizeFile();
      if (args.download && window.downloadResizedFile) window.downloadResizedFile();

      prog.remove();
      if (drawer.classList.contains("fullscreen")) toggleFullscreen();
      return {
        ok: true,
        newSize: document.getElementById("statNewSize")?.textContent || "Done"
      };
    }

    if (name === "manage_multipage") {
      window.switchTab("multiTab");
      await waitForGlobal("renderMultiGrid", "js/multi.js");
      if (args.clear_all) window.clearAllDocs?.();
      if (args.load_chat_photo && lastImageFile) {
        pushFileToInput("multiFileInput", lastImageFile);
        await new Promise((r) => setTimeout(r, 300));
      }
      if (args.add_aadhaar) window.addAadhaarToMultiPage?.();
      if (args.filter) document.querySelector(`#multiTab [data-mfilter="${args.filter}"]`)?.click();
      if (args.export_type === "pdf") window.downloadMultiPDF?.();
      else if (args.export_type === "jpg") window.downloadMultiJPGs?.();
      else if (args.export_type === "print") window.printMultiPages?.();
      return { ok: true, pages: document.getElementById("pageCountBadge")?.textContent };
    }

    if (name === "calculate_age") {
      window.switchTab("ageTab");
      await waitForGlobal("onManualDateInput", "js/age.js");
      const dobEl = document.getElementById("ageDobText");
      const tgtEl = document.getElementById("ageTargetText");
      if (tgtEl && args.target_date) {
        tgtEl.value = args.target_date;
        window.onManualDateInput?.("target");
      }
      if (dobEl && args.dob) {
        dobEl.value = args.dob;
        window.onManualDateInput?.("dob");
      }
      return {
        ok: true,
        exactAge: document.getElementById("ageHeroValue")?.textContent || "Calculated"
      };
    }

    return { ok: false, error: `Unknown function: ${name}` };
  }

  function addImageActionChips(container, fileRef, showDownload = false) {
    const bar = document.createElement("div");
    bar.className = "ai-img-actions";

    const tools = [
      ["✨ Enhance", () => applyChatImageEdit("enhance")],
      ["🪄 Remove BG", () => runChatRemoveBg("transparent")],
      ["📸 Passport", () => executeToolCall({ name: "setup_passport_sheet", args: { load_chat_photo: true } })],
      ["📐 Resize", () => executeToolCall({ name: "resize_document", args: { load_chat_photo: true } })]
    ];
    tools.forEach(([label, fn]) => {
      const b = document.createElement("button");
      b.className = "ai-chip-act";
      b.textContent = label;
      b.onclick = () => {
        lastImageFile = fileRef;
        fn();
      };
      bar.appendChild(b);
    });

    if (showDownload) {
      const dl = document.createElement("button");
      dl.className = "ai-chip-act";
      dl.textContent = "⬇ Save";
      dl.onclick = () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(fileRef);
        a.download = fileRef.name || "edited.png";
        a.click();
      };
      bar.appendChild(dl);
    }
    container.appendChild(bar);
  }

  function appendUserMessage(text, imgUrl, fileRef) {
    const div = document.createElement("div");
    div.className = "ai-msg user";
    if (imgUrl) {
      const img = document.createElement("img");
      img.className = "ai-msg-img";
      img.src = imgUrl;
      div.appendChild(img);
    }
    if (text) {
      const p = document.createElement("div");
      p.textContent = text;
      div.appendChild(p);
    }
    if (fileRef) addImageActionChips(div, fileRef, false);
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function appendBotMessage(text, imgUrl = null, fileRef = null, isError = false) {
    const div = document.createElement("div");
    div.className = "ai-msg bot" + (isError ? " error" : "");
    if (imgUrl) {
      const img = document.createElement("img");
      img.className = "ai-msg-img";
      img.src = imgUrl;
      div.appendChild(img);
    }
    const p = document.createElement("div");
    p.textContent = text;
    div.appendChild(p);
    if (fileRef) addImageActionChips(div, fileRef, true);
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  // ---------------- AUTONOMOUS GEMINI AGENT LOOP ----------------
  async function sendMessage() {
    if (isBusy) return;
    const text = textInput.value.trim();
    const imgPack = pendingImage;
    if (!text && !imgPack) return;

    textInput.value = "";
    clearAttachment();
    appendUserMessage(text, imgPack?.dataUrl || null, imgPack?.file || null);

    isBusy = true;
    sendBtn.disabled = true;

    try {
      let prog = createProgressBubble("🤖 Gemini soch raha hai...", true);
      let res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: chatHistory,
          appContext: getAppContext(),
          image: imgPack ? { mimeType: imgPack.mimeType, data: imgPack.base64 } : null
        })
      });

      let data = await res.json();
      prog.remove();

      if (!res.ok || data.error) {
        appendBotMessage(data.error || "API error aaya hai.", null, null, true);
        return;
      }

      // Maintain temporary agent conversation loop for multi-step tool calling
      const agentContents = [];
      for (const h of chatHistory.slice(-10)) {
        agentContents.push({ role: h.role, parts: [{ text: h.text }] });
      }
      if (data.sentUserContent) agentContents.push(data.sentUserContent);

      let finalReply = data.text || "";
      let steps = 0;

      while (data.functionCalls && data.functionCalls.length > 0 && steps < 5) {
        steps++;
        if (data.modelContent) agentContents.push(data.modelContent);

        const fnResponseParts = [];
        for (const fc of data.functionCalls) {
          const resultObj = await executeToolCall(fc);
          const respPart = {
            functionResponse: {
              name: fc.name,
              response: resultObj
            }
          };
          if (fc.id) respPart.functionResponse.id = fc.id;
          fnResponseParts.push(respPart);
        }

        agentContents.push({ role: "user", parts: fnResponseParts });

        prog = createProgressBubble("🤖 Gemini verify kar raha hai...", true);
        res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agentContents,
            appContext: getAppContext()
          })
        });
        data = await res.json();
        prog.remove();

        if (!res.ok || data.error) {
          appendBotMessage(data.error || "Agent continuation error.", null, null, true);
          return;
        }
        if (data.text) finalReply = data.text;
      }

      if (finalReply) {
        appendBotMessage(finalReply);
      } else {
        appendBotMessage("✅ Kaam ho gaya!");
      }

      chatHistory.push({ role: "user", text: text || "[Photo attached]" });
      chatHistory.push({ role: "model", text: finalReply || "Done!" });
      if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
    } catch (err) {
      appendBotMessage("Network error — check Cloudflare deployment.", null, null, true);
    } finally {
      isBusy = false;
      sendBtn.disabled = false;
    }
  }
})();
