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

  dropZone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.[0]) {
      loadOcrFile(e.target.files[0]);
      fileInput.value = "";
    }
  });
  dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files?.[0]) loadOcrFile(e.dataTransfer.files[0]);
  });

  function loadOcrFile(file) {
    if (!file || !file.type.startsWith("image/")) {
      alert("Please select an image file (JPG/PNG).");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1400;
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
      packedImage = { mimeType: "image/jpeg", data: dataUrl.split(",")[1] };
      previewImg.src = dataUrl;
      previewImg.style.display = "block";
      extractBtn.disabled = false;
      runOcrExtract();
    };
    img.src = url;
  }

  async function runOcrExtract() {
    if (!packedImage) return;
    extractBtn.disabled = true;
    extractBtn.textContent = "⏳ Extracting with Gemini...";
    if (window.setProgress) window.setProgress(true, "Gemini OCR reading document...", 55);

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
        ["Father / Husband", f.father_or_husband_name],
        ["DOB", f.dob],
        ["Gender", f.gender],
        ["ID Number", f.id_number],
        ["Mobile", f.mobile],
        ["Pincode", f.pincode],
        ["Address", f.address]
      ].filter(([, val]) => val && String(val).trim() !== "");

      if (!labels.length) {
        fieldsGrid.innerHTML = `<div class="empty-state">No structured fields detected — check full extracted text below.</div>`;
      } else {
        fieldsGrid.innerHTML = labels.map(([k, v]) => `
          <div class="ocr-field-card">
            <div class="ocr-field-head">
              <span>${k}</span>
              <button class="mini-btn" style="flex:0; padding:2px 8px;" onclick="copyOcrText(this)" data-copy="${String(v).replace(/"/g, "&quot;")}">📋 Copy</button>
            </div>
            <div class="ocr-field-val">${String(v).replace(/</g, "&lt;")}</div>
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
    const val = btn.dataset.copy || "";
    navigator.clipboard.writeText(val);
    if (window.showToast) window.showToast("Copied!");
  };
  window.copyAllOcrText = () => {
    if (!rawBox.value.trim()) return;
    navigator.clipboard.writeText(rawBox.value);
    if (window.showToast) window.showToast("Full text copied!");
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
  window.handleOcrPaste = loadOcrFile;
})();
