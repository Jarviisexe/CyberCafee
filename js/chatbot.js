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
            <span>Full Gemini • Live Photo Studio</span>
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
Yahan aap kuch bhi puch sakte ho ya koi bhi photo upload karke seedha bol sakte ho:
• "Iska background remove karo" / "White/Blue background lagao"
• "Is photo ko sharpen / bright / B&W / rotate / PDF banao"
• "Isko 100KB mein compress karo" ya "Passport mein daalo"</div>
      </div>

      <div class="ai-quick-prompts">
        <button class="ai-quick-btn" data-prompt="Is photo ka background remove karo">🪄 Remove BG</button>
        <button class="ai-quick-btn" data-prompt="Is photo mein pure white background lagao">⬜ White BG</button>
        <button class="ai-quick-btn" data-prompt="Is photo ko passport mein daal do">📸 Send Passport</button>
        <button class="ai-quick-btn" data-prompt="Is photo ko 100KB mein compress karo">📐 100KB</button>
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
            <textarea id="aiTextInput" class="ai-textarea" rows="1" placeholder="Ask anything or edit your photo..."></textarea>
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

  // Create a fresh in-memory JPEG File (fixes Android Chrome File drop issue)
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

  function pushFileToInput(inputId, file) {
    const input = document.getElementById(inputId);
    if (!input || !file) return false;
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function sendFileToTool(tool, file, opts = {}) {
    if (!file) {
      appendBotMessage("Pehle chat mein ek photo upload ya paste karein.", null, null, true);
      return;
    }
    if (tool === "passport") {
      window.switchTab("passportTab");
      if (window.handlePassportPaste) window.handlePassportPaste(file);
      else pushFileToInput("ppUpload", file);
      appendBotMessage("✅ Photo Passport Studio mein load kar di gayi hai! (Left side check karein)");
    } else if (tool === "aadhaar") {
      window.switchTab("aadhaarTab");
      pushFileToInput("aadhaarFileInput", file);
      appendBotMessage("✅ Photo Aadhaar (A4) mein bhej di gayi hai!");
    } else if (tool === "cardprint") {
      window.switchTab("cardPrintTab");
      pushFileToInput("cpFileInput", file);
      appendBotMessage("✅ Photo Card Print mein bhej di gayi hai!");
    } else if (tool === "multi") {
      window.switchTab("multiTab");
      pushFileToInput("multiFileInput", file);
      appendBotMessage("✅ Photo Multi-Page mein add kar di gayi hai!");
    } else if (tool === "resize") {
      window.switchTab("resizeTab");
      if (opts.size) {
        const valEl = document.getElementById("targetSizeVal");
        const unitEl = document.getElementById("targetSizeUnit");
        if (valEl) valEl.value = opts.size;
        if (unitEl) unitEl.value = opts.unit || "KB";
      }
      pushFileToInput("resizeFileInput", file);
      appendBotMessage("✅ Photo Resize tool mein bhej di gayi hai!");
    }
    if (drawer.classList.contains("fullscreen")) toggleFullscreen();
  }

  async function runChatRemoveBg(bgColor = "transparent") {
    if (!lastImageFile) {
      appendBotMessage("Pehle chat mein photo upload karein jiska background remove karna hai.", null, null, true);
      return;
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
          const previewUrl = URL.createObjectURL(outBlob);
          const label = isTransparent
            ? "✅ Background removed (Transparent PNG)! Neeche se Save ya Passport mein bhejein:"
            : `✅ Background changed (${bgColor})! Neeche se Save ya Passport mein bhejein:`;
          appendBotMessage(label, previewUrl, outFile);
        }, mime, 0.95);
      };
      img.src = fgUrl;
    } catch (err) {
      prog.remove();
      appendBotMessage("Background remove failed: " + (err.message || "Network error"), null, null, true);
    }
  }

  async function runGeminiAiImageEdit(prompt) {
    const prog = createProgressBubble("🎨 Gemini AI Photo bana raha hai...", true);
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
        if (data.billingRequired) {
          appendBotMessage(
            "⚠️ Google Gemini Free API Key par AI image generate/clothes-change band hai (Billing required).\n\nLekin **Background Remove, BG Color Change, Crop, Sharpen, B&W, Bright, Rotate, Resize to KB, PDF** sab abhi 100% FREE chalenge!",
            null,
            null,
            true
          );
        } else {
          appendBotMessage(data.error || "AI image edit fail hua.", null, null, true);
        }
        return;
      }

      const bin = atob(data.image.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const outBlob = new Blob([bytes], { type: data.image.mimeType || "image/png" });
      const outFile = new File([outBlob], "gemini-edit.png", { type: outBlob.type });
      lastImageFile = outFile;
      appendBotMessage(data.text || "✨ AI Photo ready!", URL.createObjectURL(outBlob), outFile);
    } catch (err) {
      prog.remove();
      appendBotMessage("Image edit error: " + err.message, null, null, true);
    }
  }

  async function applyChatImageEdit(effect, action = {}) {
    if (!lastImageFile) {
      appendBotMessage("Pehle chat mein ek photo upload karein.", null, null, true);
      return;
    }

    const prog = createProgressBubble(`🎨 Photo edit ho rahi hai (${effect})...`, true);
    const url = URL.createObjectURL(lastImageFile);
    const img = new Image();
    img.onload = async () => {
      URL.revokeObjectURL(url);

      if (effect === "to_pdf") {
        if (!window.jspdf?.jsPDF) {
          prog.remove();
          appendBotMessage("PDF engine load ho raha hai, 2 second baad try karein.", null, null, true);
          return;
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
        appendBotMessage("📄 PDF download ho gaya!");
        return;
      }

      if (effect === "compress_kb") {
        const targetKb = Math.max(10, Number(action.kb) || 100);
        const targetBytes = targetKb * 1024;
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
          const outFile = new File([bestBlob], `compressed-${targetKb}kb.jpg`, { type: "image/jpeg" });
          lastImageFile = outFile;
          const kbSize = (bestBlob.size / 1024).toFixed(1);
          appendBotMessage(`✅ Compressed to ${kbSize} KB!`, URL.createObjectURL(bestBlob), outFile);
        }
        return;
      }

      const c = document.createElement("canvas");
      const ctx = c.getContext("2d");

      if (effect === "rotate90" || effect === "rotate180") {
        const deg = effect === "rotate180" ? 180 : 90;
        c.width = deg === 90 ? img.height : img.width;
        c.height = deg === 90 ? img.width : img.height;
        ctx.translate(c.width / 2, c.height / 2);
        ctx.rotate((deg * Math.PI) / 180);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
      } else if (effect === "fliph" || effect === "flipv") {
        c.width = img.width; c.height = img.height;
        ctx.translate(effect === "fliph" ? c.width : 0, effect === "flipv" ? c.height : 0);
        ctx.scale(effect === "fliph" ? -1 : 1, effect === "flipv" ? -1 : 1);
        ctx.drawImage(img, 0, 0);
      } else if (effect === "crop_passport") {
        c.width = 720; c.height = 900;
        const scale = Math.max(720 / img.width, 900 / img.height);
        const dw = img.width * scale, dh = img.height * scale;
        ctx.drawImage(img, (720 - dw) / 2, (900 - dh) / 2, dw, dh);
      } else if (effect === "sharpen") {
        c.width = img.width; c.height = img.height;
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, c.width, c.height);
        const pix = imgData.data;
        const copy = new Uint8ClampedArray(pix);
        const w = c.width, h = c.height;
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
        c.width = img.width; c.height = img.height;
        if (effect === "bw") ctx.filter = "grayscale(1) contrast(1.15)";
        else if (effect === "bright") ctx.filter = "brightness(1.15) contrast(1.06)";
        else if (effect === "contrast") ctx.filter = "contrast(1.28) saturate(1.12)";
        else if (effect === "blur") ctx.filter = "blur(4px)";
        ctx.drawImage(img, 0, 0);
      }

      c.toBlob((blob) => {
        prog.remove();
        const editedFile = new File([blob], `edited-${effect}.jpg`, { type: "image/jpeg" });
        lastImageFile = editedFile;
        appendBotMessage(`✅ Edited (${effect}) ready!`, URL.createObjectURL(blob), editedFile);
      }, "image/jpeg", 0.94);
    };
    img.src = url;
  }

  // Backup intent detector if Gemini forgets [[ACTION:...]]
  function inferFallbackAction(userText) {
    const t = (userText || "").toLowerCase();
    if (!lastImageFile) return null;

    if (/(remove|hata|clean|delete).*?(bg|background)|(bg|background).*?(remove|hata)/.test(t)) {
      if (/white|safed/.test(t)) return { type: "remove_bg", bg: "#ffffff" };
      if (/blue|neela/.test(t)) return { type: "remove_bg", bg: "#2563eb" };
      if (/red|laal/.test(t)) return { type: "remove_bg", bg: "#dc2626" };
      return { type: "remove_bg", bg: "transparent" };
    }
    if (/(white|safed)\s*(bg|background)/.test(t)) return { type: "remove_bg", bg: "#ffffff" };
    if (/(blue|neela)\s*(bg|background)/.test(t)) return { type: "remove_bg", bg: "#2563eb" };
    if (/(red|laal)\s*(bg|background)/.test(t)) return { type: "remove_bg", bg: "#dc2626" };

    if (/passport|6\s*photo/.test(t) && /(send|bhej|daal|set|le\s*jao|open)/.test(t)) {
      return { type: "send_to_passport" };
    }
    if (/aadhaar/.test(t) && /(send|bhej|daal|set)/.test(t)) {
      return { type: "send_to_aadhaar" };
    }
    const kbMatch = t.match(/(\d+)\s*kb/);
    if (kbMatch && /(compress|resize|kam|size)/.test(t)) {
      return { type: "edit_chat_image", effect: "compress_kb", kb: parseInt(kbMatch[1], 10) };
    }
    return null;
  }

  function executeAction(action) {
    if (!action || !action.type) return;
    switch (action.type) {
      case "remove_bg":
        runChatRemoveBg(action.bg || "transparent");
        break;
      case "ai_image_edit":
        runGeminiAiImageEdit(action.prompt || "Enhance this image");
        break;
      case "edit_chat_image":
        applyChatImageEdit(action.effect || "bw", action);
        break;
      case "open_tab":
        if (action.tab && window.switchTab) {
          window.switchTab(action.tab);
          if (drawer.classList.contains("fullscreen")) toggleFullscreen();
        }
        break;
      case "send_to_passport":
        sendFileToTool("passport", lastImageFile);
        break;
      case "send_to_aadhaar":
        sendFileToTool("aadhaar", lastImageFile);
        break;
      case "send_to_cardprint":
        sendFileToTool("cardprint", lastImageFile);
        break;
      case "send_to_multi":
        sendFileToTool("multi", lastImageFile);
        break;
      case "send_to_resize":
        sendFileToTool("resize", lastImageFile, { size: action.size, unit: action.unit });
        break;
      case "aadhaar_filter": {
        window.switchTab("aadhaarTab");
        const btn = document.querySelector(`#aadhaarTab [data-filter="${action.filter}"]`);
        if (btn) btn.click();
        break;
      }
      case "aadhaar_size": {
        window.switchTab("aadhaarTab");
        const btn = document.querySelector(`#aadhaarTab [data-size="${action.size}"]`);
        if (btn) btn.click();
        break;
      }
      case "passport_mode": {
        window.switchTab("passportTab");
        const btn = document.querySelector(`#ppModeGroup [data-ppmode="${action.mode}"]`);
        if (btn) btn.click();
        break;
      }
      case "passport_rows": {
        window.switchTab("passportTab");
        const btn = document.querySelector(`#ppRowTemplates [data-rows="${action.rows}"]`);
        if (btn) btn.click();
        break;
      }
      case "passport_tone": {
        window.switchTab("passportTab");
        const map = {
          none: "none",
          bright: "brightness(1.06) contrast(1.05)",
          warm: "saturate(1.12) sepia(0.08) brightness(1.03)",
          bw: "grayscale(1) contrast(1.1)"
        };
        const fVal = map[action.tone] || "none";
        const btn = document.querySelector(`#ppFilterTemplates [data-filter="${fVal}"]`);
        if (btn) btn.click();
        break;
      }
      case "calc_age": {
        window.switchTab("ageTab");
        const dobEl = document.getElementById("ageDobText");
        if (dobEl && action.dob) {
          dobEl.value = action.dob;
          if (window.onManualDateInput) window.onManualDateInput("dob");
        }
        break;
      }
    }
  }

  function addImageActionChips(container, fileRef, showDownload = false) {
    const bar = document.createElement("div");
    bar.className = "ai-img-actions";

    const tools = [
      ["🪄 Remove BG", () => runChatRemoveBg("transparent")],
      ["📸 Passport", () => sendFileToTool("passport", fileRef)],
      ["🪪 Aadhaar", () => sendFileToTool("aadhaar", fileRef)],
      ["📐 Resize", () => sendFileToTool("resize", fileRef)]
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

  async function sendMessage() {
    if (isBusy) return;
    const text = textInput.value.trim();
    const imgPack = pendingImage;
    if (!text && !imgPack) return;

    textInput.value = "";
    clearAttachment();
    appendUserMessage(text, imgPack?.dataUrl || null, imgPack?.file || null);

    const prog = createProgressBubble("🤖 Gemini soch raha hai...", true);
    isBusy = true;
    sendBtn.disabled = true;

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          history: chatHistory,
          image: imgPack ? { mimeType: imgPack.mimeType, data: imgPack.base64 } : null
        })
      });

      const data = await res.json();
      prog.remove();

      if (!res.ok || data.error) {
        appendBotMessage(data.error || "API error aaya hai.", null, null, true);
        return;
      }

      let replyText = data.reply || "";
      const match = replyText.match(/\[\[\s*ACTION\s*:\s*(\{[\s\S]*?\})\s*\]\]/i);
      let actionObj = null;
      if (match) {
        replyText = replyText.replace(match[0], "").trim();
        try {
          actionObj = JSON.parse(match[1]);
        } catch {}
      }

      if (!actionObj) {
        actionObj = inferFallbackAction(text);
      }

      if (replyText && !actionObj) {
        appendBotMessage(replyText);
      } else if (replyText && actionObj && actionObj.type !== "remove_bg") {
        appendBotMessage(replyText);
      } else if (!replyText && !actionObj) {
        appendBotMessage("Done!");
      }

      if (actionObj) executeAction(actionObj);

      chatHistory.push({ role: "user", text: text || "[Photo attached]" });
      chatHistory.push({ role: "model", text: replyText || "Done!" });
      if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
    } catch (err) {
      prog.remove();
      appendBotMessage("Network error — check Cloudflare deployment.", null, null, true);
    } finally {
      isBusy = false;
      sendBtn.disabled = false;
    }
  }
})();
