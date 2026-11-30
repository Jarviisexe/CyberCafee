(function () {
  const dropZone = document.getElementById("psDropZone");
  const fileInput = document.getElementById("psFileInput");
  const grid = document.getElementById("psPagesGrid");
  const countBadge = document.getElementById("psCountBadge");

  if (!dropZone) return;

  // Store loaded source files & individual page descriptors
  const sources = []; // { type: 'pdf'|'img', name, bytes, encrypted, imageBytes, imageMime }
  let pages = [];     // { id, srcIdx, pageIdx, thumbUrl, rotation: 0, selected: true, label }
  let dragFromIdx = -1;

  async function ensurePdfLibs() {
    if (!window.pdfjsLib) {
      await loadExtScript("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js");
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }
    if (!window.PDFLib) {
      await loadExtScript("https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js");
    }
  }

  function loadExtScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }

  dropZone.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", (e) => {
    if (e.target.files?.length) {
      handlePdfSplitUpload(Array.from(e.target.files));
      fileInput.value = "";
    }
  });
  dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer.files?.length) handlePdfSplitUpload(Array.from(e.dataTransfer.files));
  });

  async function openPdfWithPassword(bytes, fileName) {
    let pwd = "";
    while (true) {
      try {
        const task = window.pdfjsLib.getDocument({ data: bytes.slice(), password: pwd });
        const doc = await task.promise;
        return { doc, usedPassword: pwd, encrypted: Boolean(pwd) };
      } catch (err) {
        if (err && (err.name === "PasswordException" || err.code === 1 || err.code === 2)) {
          const msg = err.code === 2 ? `Incorrect password for ${fileName}. Try again:` : `${fileName} is password protected. Enter password:`;
          const entered = prompt(msg);
          if (entered === null) return null;
          pwd = entered;
        } else {
          throw err;
        }
      }
    }
  }

  async function handlePdfSplitUpload(files) {
    await ensurePdfLibs();
    if (window.setProgress) window.setProgress(true, "Loading PDF / Images...", 15);

    try {
      for (const file of files) {
        const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
        if (isPdf) {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          const opened = await openPdfWithPassword(bytes, file.name);
          if (!opened) continue;

          const { doc, encrypted } = opened;
          let canCopyDirectly = !encrypted;
          if (canCopyDirectly) {
            try {
              await window.PDFLib.PDFDocument.load(bytes);
            } catch {
              canCopyDirectly = false;
            }
          }

          const srcIdx = sources.length;
          sources.push({ type: "pdf", name: file.name, bytes, pdfjsDoc: doc, directCopy: canCopyDirectly });

          for (let p = 1; p <= doc.numPages; p++) {
            const page = await doc.getPage(p);
            const vp = page.getViewport({ scale: 0.45 });
            const c = document.createElement("canvas");
            c.width = Math.round(vp.width);
            c.height = Math.round(vp.height);
            const ctx = c.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, c.width, c.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;

            pages.push({
              id: Date.now() + Math.random(),
              srcIdx,
              pageIdx: p - 1,
              thumbUrl: c.toDataURL("image/jpeg", 0.8),
              rotation: 0,
              selected: true,
              label: `${file.name} (P${p})`
            });
            if (window.setProgress) window.setProgress(true, `Rendering ${file.name} (${p}/${doc.numPages})...`, Math.round((p / doc.numPages) * 90));
          }
        } else if (file.type.startsWith("image/")) {
          const dataUrl = await new Promise((res) => {
            const r = new FileReader();
            r.onload = (ev) => res(ev.target.result);
            r.readAsDataURL(file);
          });
          const img = await new Promise((res) => {
            const i = new Image();
            i.onload = () => res(i);
            i.src = dataUrl;
          });
          const c = document.createElement("canvas");
          c.width = img.width;
          c.height = img.height;
          c.getContext("2d").drawImage(img, 0, 0);
          const jpgBytes = await new Promise((res) => c.toBlob((b) => b.arrayBuffer().then((ab) => res(new Uint8Array(ab))), "image/jpeg", 0.92));

          const srcIdx = sources.length;
          sources.push({ type: "img", name: file.name, bytes: jpgBytes });
          pages.push({
            id: Date.now() + Math.random(),
            srcIdx,
            pageIdx: 0,
            thumbUrl: dataUrl,
            rotation: 0,
            selected: true,
            label: file.name
          });
        }
      }
    } catch (err) {
      alert("Error loading PDF/Image: " + err.message);
    } finally {
      if (window.setProgress) window.setProgress(false);
      renderGrid();
    }
  }

  function renderGrid() {
    countBadge.textContent = `${pages.length} Page(s)`;
    if (!pages.length) {
      grid.innerHTML = `<div class="empty-state">No PDF pages loaded. Upload 1 or multiple PDFs/Images to Split, Merge, Delete, or Slide-Reorder!</div>`;
      return;
    }

    grid.innerHTML = pages.map((pg, idx) => `
      <div class="pdf-page-card" draggable="true" data-idx="${idx}">
        <div class="pdf-page-top">
          <label style="display:flex; align-items:center; gap:5px; cursor:pointer;">
            <input type="checkbox" ${pg.selected ? "checked" : ""} onchange="psToggleSelect(${idx}, this.checked)" />
            <span>#${idx + 1}</span>
          </label>
          <span class="pdf-page-src" title="${pg.label}">${pg.label}</span>
        </div>
        <div class="pdf-thumb-wrap">
          <img src="${pg.thumbUrl}" style="transform: rotate(${pg.rotation}deg);" alt="Page ${idx + 1}" />
        </div>
        <div class="pdf-page-tools">
          <button class="mini-btn" title="Move Left / Up" onclick="psMovePage(${idx}, -1)" ${idx === 0 ? "disabled" : ""}>◀</button>
          <button class="mini-btn" title="Move Right / Down" onclick="psMovePage(${idx}, 1)" ${idx === pages.length - 1 ? "disabled" : ""}>▶</button>
          <button class="mini-btn" title="Rotate 90°" onclick="psRotatePage(${idx})">↻</button>
          <button class="mini-btn" title="Download Only This Page" onclick="psExtractSingle(${idx})">⬇</button>
          <button class="mini-btn danger" title="Delete Page" onclick="psDeletePage(${idx})">✕</button>
        </div>
      </div>
    `).join("");

    // Bind drag-and-drop slide reorder
    grid.querySelectorAll(".pdf-page-card").forEach((card) => {
      card.addEventListener("dragstart", (e) => {
        dragFromIdx = parseInt(card.dataset.idx, 10);
        card.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      card.addEventListener("dragend", () => {
        card.classList.remove("dragging");
        grid.querySelectorAll(".pdf-page-card").forEach((c) => c.classList.remove("drag-target"));
      });
      card.addEventListener("dragover", (e) => {
        e.preventDefault();
        card.classList.add("drag-target");
      });
      card.addEventListener("dragleave", () => card.classList.remove("drag-target"));
      card.addEventListener("drop", (e) => {
        e.preventDefault();
        card.classList.remove("drag-target");
        const toIdx = parseInt(card.dataset.idx, 10);
        if (dragFromIdx !== -1 && dragFromIdx !== toIdx) {
          const [moved] = pages.splice(dragFromIdx, 1);
          pages.splice(toIdx, 0, moved);
          dragFromIdx = -1;
          renderGrid();
        }
      });
    });
  }

  window.psToggleSelect = (idx, val) => { pages[idx].selected = val; };
  window.psSelectAll = (val) => { pages.forEach((p) => (p.selected = val)); renderGrid(); };
  window.psMovePage = (idx, dir) => {
    const n = idx + dir;
    if (n < 0 || n >= pages.length) return;
    [pages[idx], pages[n]] = [pages[n], pages[idx]];
    renderGrid();
  };
  window.psRotatePage = (idx) => {
    pages[idx].rotation = (pages[idx].rotation + 90) % 360;
    renderGrid();
  };
  window.psDeletePage = (idx) => {
    pages.splice(idx, 1);
    renderGrid();
  };
  window.psClearAll = () => {
    sources.length = 0;
    pages = [];
    renderGrid();
  };

  async function buildPdfFromList(targetPages) {
    await ensurePdfLibs();
    const { PDFDocument, degrees } = window.PDFLib;
    const outDoc = await PDFDocument.create();
    const loadedSrcDocs = {};

    for (let i = 0; i < targetPages.length; i++) {
      const pg = targetPages[i];
      const src = sources[pg.srcIdx];
      if (window.setProgress) window.setProgress(true, `Building PDF (${i + 1}/${targetPages.length})...`, Math.round(((i + 1) / targetPages.length) * 100));

      if (src.type === "pdf" && src.directCopy) {
        if (!loadedSrcDocs[pg.srcIdx]) {
          loadedSrcDocs[pg.srcIdx] = await PDFDocument.load(src.bytes);
        }
        const [copied] = await outDoc.copyPages(loadedSrcDocs[pg.srcIdx], [pg.pageIdx]);
        if (pg.rotation) {
          const curRot = copied.getRotation().angle || 0;
          copied.setRotation(degrees((curRot + pg.rotation) % 360));
        }
        outDoc.addPage(copied);
      } else if (src.type === "pdf") {
        // Password-unlocked PDF: render crisp 2x page and embed
        const pdfPage = await src.pdfjsDoc.getPage(pg.pageIdx + 1);
        const vp = pdfPage.getViewport({ scale: 2.0 });
        const c = document.createElement("canvas");
        c.width = Math.round(vp.width);
        c.height = Math.round(vp.height);
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
        const jpgBytes = await new Promise((res) => c.toBlob((b) => b.arrayBuffer().then((ab) => res(new Uint8Array(ab))), "image/jpeg", 0.92));
        const jpgImg = await outDoc.embedJpg(jpgBytes);
        const newPage = outDoc.addPage([vp.width * 0.5, vp.height * 0.5]);
        newPage.drawImage(jpgImg, { x: 0, y: 0, width: vp.width * 0.5, height: vp.height * 0.5 });
        if (pg.rotation) newPage.setRotation(degrees(pg.rotation));
      } else {
        const jpgImg = await outDoc.embedJpg(src.bytes);
        const dims = jpgImg.scale(1);
        const newPage = outDoc.addPage([dims.width, dims.height]);
        newPage.drawImage(jpgImg, { x: 0, y: 0, width: dims.width, height: dims.height });
        if (pg.rotation) newPage.setRotation(degrees(pg.rotation));
      }
    }

    return await outDoc.save();
  }

  window.psExtractSingle = async (idx) => {
    try {
      const pdfBytes = await buildPdfFromList([pages[idx]]);
      downloadBytes(pdfBytes, `extracted-page-${idx + 1}.pdf`);
      window.trackFeatureUsage?.("pdfsplit", "extract_single", 0);
    } finally {
      if (window.setProgress) window.setProgress(false);
    }
  };

  window.psExportPdf = async (onlySelected = false) => {
    const list = onlySelected ? pages.filter((p) => p.selected) : pages;
    if (!list.length) return alert("No pages selected to export!");
    try {
      const pdfBytes = await buildPdfFromList(list);
      downloadBytes(pdfBytes, `DocStudio-${onlySelected ? "Split" : "Merged"}-${list.length}pages.pdf`);
      window.trackFeatureUsage?.("pdfsplit", onlySelected ? "split_pdf" : "merge_pdf", 0, `${list.length} pages`);
      if (window.showToast) window.showToast(`Exported ${list.length} pages!`);
    } finally {
      if (window.setProgress) window.setProgress(false);
    }
  };

  function downloadBytes(bytes, filename) {
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
})();
