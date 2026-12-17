(function () {
  const dropZone = document.getElementById("ocrDropZone");
  const fileInput = document.getElementById("ocrFileInput");
  const previewImg = document.getElementById("ocrPreviewImg");
  const extractBtn = document.getElementById("ocrExtractBtn");
  const docBadge = document.getElementById("ocrDocBadge");
  const fieldsGrid = document.getElementById("ocrFieldsGrid");
  const rawBox = document.getElementById("ocrRawBox");

  if (!dropZone) return;

  let packedImage = null;

  function isOcrImageFile(f) {
    if (!f) return false;
    if (!f.type) return true;
    if (f.type.startsWith("image/")) return true;
    return /\.(jpe?g|png|webp|bmp|gif|heic)$/i.test(f.name || "");
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function copyTextSafely(text, toastMsg = "Copied!") {
    const val = String(text || "");
    if (!val) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(
        () => window.showToast?.(toastMsg),
        () => fallbackCopy(val, toastMsg)
      );
    } else {
      fallbackCopy(val, toastMsg);
    }
  }

  function fallbackCopy(val, toastMsg) {
    const ta = document.createElement("textarea");
    ta.value = val;
    ta.style.cssText = "position:fixed;left:-9999px;top:0;";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand("copy"); } catch {}
    ta.remove();
    window.showToast?.(toastMsg);
  }

  dropZone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) {
      loadOcrFile(e.target.files[0], fileInput);
    }
  });
  dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files?.[0]) loadOcrFile(e.dataTransfer.files[0], null);
  });

  function loadOcrFile(file, inputEl = null) {
    if (!isOcrImageFile(file)) {
      if (inputEl) inputEl.value = "";
      alert("Please select an image file (JPG/PNG).");
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        if (inputEl) inputEl.value = "";
        const maxDim = 1500;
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
        c.width = 0; c.height = 0;

        packedImage = { mimeType: "image/jpeg", data: dataUrl.split(",")[1] };
        previewImg.src = dataUrl;
        previewImg.style.display = "block";
        extractBtn.disabled = false;
        runOcrExtract();
      };
      img.onerror = () => {
        if (inputEl) inputEl.value = "";
        alert("Could not read this image.");
      };
      img.src = ev.target.result;
    };
    reader.onerror = () => {
      if (inputEl) inputEl.value = "";
      alert("File read error.");
    };
    reader.readAsDataURL(file);
  }

  async function runOcrExtract() {
    if (!packedImage) return;
    extractBtn.disabled = true;
    extractBtn.textContent = "⏳ Extracting with Gemini...";
    if (window.setProgress) window.setProgress(true, "Gemini OCR reading Hindi & English text...", 55);

    try {
      const headers = { "Content-Type": "application/json" };
      const token = localStorage.getItem("docstudio_token");
      if (token) headers.Authorization = `Bearer ${token}`;

      const res = await fetch("/api/ocr", {
        method: "POST",
        headers,
        body: JSON.stringify({ image: packedImage })
      });
      const data = await res.json();
      if (window.setProgress) window.setProgress(false);

      if (!res.ok || data.error) {
        alert(data.error || "OCR failed");
        return;
      }

      const f = data.fields || {};
      docBadge.textContent = f.doc_type || "Extracted";
      rawBox.value = f.full_text || data.raw || "";

      const labels = [
        ["Name", f.name],
        ["Name (हिन्दी)", f.name_hindi],
        ["Father / Husband", f.father_or_husband_name],
        ["Father / Husband (हिन्दी)", f.father_or_husband_name_hindi],
        ["DOB", f.dob],
        ["Gender", f.gender],
        ["ID Number", f.id_number],
        ["Mobile", f.mobile],
        ["Pincode", f.pincode],
        ["Address (English)", f.address],
        ["Address (हिन्दी)", f.address_hindi]
      ].filter(([, val]) => val && String(val).trim() !== "");

      if (!labels.length) {
        fieldsGrid.innerHTML = `<div class="empty-state">No structured fields detected — check full extracted text below.</div>`;
      } else {
        fieldsGrid.innerHTML = labels.map(([k, v]) => `
          <div class="ocr-field-card">
            <div class="ocr-field-head">
              <span>${escapeHtml(k)}</span>
              <button class="mini-btn" style="flex:0; padding:2px 8px;" onclick="copyOcrText(this)" data-copy="${escapeHtml(v)}">📋 Copy</button>
            </div>
            <div class="ocr-field-val">${escapeHtml(v)}</div>
          </div>
        `).join("");
      }
      if (window.showToast) window.showToast("OCR Extraction Complete!");
    } catch (err) {
      if (window.setProgress) window.setProgress(false);
      alert("Network error during OCR");
    } finally {
      extractBtn.disabled = false;
      extractBtn.textContent = "🔍 Extract Details (Gemini OCR)";
    }
  }

  window.runOcrExtract = runOcrExtract;
  window.copyOcrText = (btn) => {
    copyTextSafely(btn.dataset.copy || "", "Copied!");
  };
  window.copyAllOcrText = () => {
    if (!rawBox.value.trim()) return;
    copyTextSafely(rawBox.value, "Full text copied!");
  };
  window.clearOcr = () => {
    packedImage = null;
    previewImg.src = "";
    previewImg.style.display = "none";
    extractBtn.disabled = true;
    docBadge.textContent = "Ready";
    fieldsGrid.innerHTML = `<div class="empty-state">Upload any ID card, Marksheet, or Document photo to extract copyable text.</div>`;
    rawBox.value = "";
  };
  window.handleOcrPaste = (file) => loadOcrFile(file, null);
})();
