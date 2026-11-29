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
            <span>Gemini Assistant • Tool Control</span>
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
Yahan aap photo upload/paste karke edit kara sakte ho, sawal puch sakte ho, ya seedha bol kar koi bhi tool (Passport, Aadhaar, Card Print, Resize, Age) open aur control kar sakte ho.</div>
      </div>

      <div class="ai-quick-prompts">
        <button class="ai-quick-btn" data-prompt="Passport photo tool open karo">📸 Passport Open</button>
        <button class="ai-quick-btn" data-prompt="Is photo ko passport mein daal do">➡️ Send to Passport</button>
        <button class="ai-quick-btn" data-prompt="Is photo ko B&W karo">🎨 Photo B&W</button>
        <button class="ai-quick-btn" data-prompt="Is photo ko 100KB mein resize karo">📐 Resize 100KB</button>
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
            <textarea id="aiTextInput" class="ai-textarea" rows="1" placeholder="Ask Gemini or type a tool command..."></textarea>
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

  function compressImageForChat(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const maxDim = 1024;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          const r = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * r);
          h = Math.round(h * r);
        }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        const dataUrl = c.toDataURL("image/jpeg", 0.88);
        resolve({
          file,
          dataUrl,
          mimeType: "image/jpeg",
          base64: dataUrl.split(",")[1]
        });
      };
      img.onerror = reject;
      img.src = url;
    });
  }

  async function attachFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    const packed = await compressImageForChat(file);
    pendingImage = packed;
    lastImageFile = file;
    attachThumb.src = packed.dataUrl;
    attachName.textContent = file.name || "pasted-image.jpg";
    attachPreview.classList.add("show");
  }

  function clearAttachment() {
    pendingImage = null;
    attachPreview.classList.remove("show");
    attachThumb.src = "";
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
      if (window.showToast) window.showToast("Pehle chat mein photo attach karein");
      return;
    }
    if (tool === "passport") {
      window.switchTab("passportTab");
      if (window.handlePassportPaste) window.handlePassportPaste(file);
      else pushFileToInput("ppUpload", file);
    } else if (tool === "aadhaar") {
      window.switchTab("aadhaarTab");
      pushFileToInput("aadhaarFileInput", file);
    } else if (tool === "cardprint") {
      window.switchTab("cardPrintTab");
      pushFileToInput("cpFileInput", file);
    } else if (tool === "multi") {
      window.switchTab("multiTab");
      pushFileToInput("multiFileInput", file);
    } else if (tool === "resize") {
      window.switchTab("resizeTab");
      if (opts.size) {
        const valEl = document.getElementById("targetSizeVal");
        const unitEl = document.getElementById("targetSizeUnit");
        if (valEl) valEl.value = opts.size;
        if (unitEl) unitEl.value = opts.unit || "KB";
      }
      pushFileToInput("resizeFileInput", file);
    }
    if (drawer.classList.contains("fullscreen")) toggleFullscreen();
  }

  async function applyChatImageEdit(effect) {
    if (!lastImageFile) return;
    const url = URL.createObjectURL(lastImageFile);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d");
      if (effect === "rotate90") {
        c.width = img.height; c.height = img.width;
        ctx.translate(c.width / 2, c.height / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, -img.width / 2, -img.height / 2);
      } else {
        c.width = img.width; c.height = img.height;
        if (effect === "bw") ctx.filter = "grayscale(1) contrast(1.15)";
        else if (effect === "bright") ctx.filter = "brightness(1.14) contrast(1.06)";
        else if (effect === "contrast") ctx.filter = "contrast(1.25) saturate(1.1)";
        ctx.drawImage(img, 0, 0);
      }
      c.toBlob((blob) => {
        const editedFile = new File([blob], `edited-${effect}.jpg`, { type: "image/jpeg" });
        lastImageFile = editedFile;
        const previewUrl = URL.createObjectURL(blob);
        appendBotMessage(`Edited (${effect}) ready! Neeche se download karein ya tool mein bhejein:`, previewUrl, editedFile);
      }, "image/jpeg", 0.94);
    };
    img.src = url;
  }

  function executeAction(action) {
    if (!action || !action.type) return;
    switch (action.type) {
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
      case "edit_chat_image":
        applyChatImageEdit(action.effect || "bw");
        break;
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
      ["📸 Passport", "passport"],
      ["🪪 Aadhaar", "aadhaar"],
      ["📐 Resize", "resize"],
      ["📚 Multi", "multi"]
    ];
    tools.forEach(([label, key]) => {
      const b = document.createElement("button");
      b.className = "ai-chip-act";
      b.textContent = label;
      b.onclick = () => sendFileToTool(key, fileRef);
      bar.appendChild(b);
    });

    if (showDownload) {
      const dl = document.createElement("button");
      dl.className = "ai-chip-act";
      dl.textContent = "⬇ Save";
      dl.onclick = () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(fileRef);
        a.download = fileRef.name || "edited.jpg";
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

    const typingDiv = appendBotMessage("Thinking...");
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
      typingDiv.remove();

      if (!res.ok || data.error) {
        appendBotMessage(data.error || "API error aaya hai.", null, null, true);
        return;
      }

      let replyText = data.reply || "";
      const match = replyText.match(/\[\[ACTION:(\{.*?\})\]\]/s);
      if (match) {
        replyText = replyText.replace(match[0], "").trim();
        try {
          const actionObj = JSON.parse(match[1]);
          executeAction(actionObj);
        } catch {}
      }

      appendBotMessage(replyText || "Done!");
      chatHistory.push({ role: "user", text: text || "[Photo attached]" });
      chatHistory.push({ role: "model", text: replyText || "Done!" });
      if (chatHistory.length > 16) chatHistory = chatHistory.slice(-16);
    } catch (err) {
      typingDiv.remove();
      appendBotMessage("Network error — check Cloudflare deployment.", null, null, true);
    } finally {
      isBusy = false;
      sendBtn.disabled = false;
    }
  }
})();
