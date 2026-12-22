/* ==========================================================================
   PaperLens – Frontend Logic
   Calls only our local Express backend (/api/*). No API keys ever live here.
   ========================================================================== */

(() => {
  "use strict";

  const MAX_PAPERS = 5;
  const MIN_PAPERS = 2;
  const MAX_FILE_SIZE_BYTES = 1024 * 1024 * 1024; // 1 GB per file
  const RANGE_READ_THRESHOLD_BYTES = 16 * 1024 * 1024; // Use chunked range streaming above 16 MB
  const MAX_SERVER_UPLOAD_BYTES = 3.8 * 1024 * 1024; // Safe under Vercel's 4.5 MB multipart body cap
  const MAX_OCR_RENDER_PAGES = 10;
  const MAX_OCR_PAYLOAD_BYTES = 3.2 * 1024 * 1024; // Safe under Vercel's 4.5 MB JSON cap
  const MAX_CHARS_PER_PAPER = 120000;

  const COMPARISON_ROWS = [
    ["Title", "title"],
    ["Authors and Year", "authorsAndYear"],
    ["Research Problem", "researchProblem"],
    ["Methodology", "methodology"],
    ["Dataset", "dataset"],
    ["Key Findings", "keyFindings"],
    ["Strengths", "strengths"],
    ["Limitations", "limitations"],
    ["Future Work", "futureWork"],
  ];

  // Application state
  const state = {
    step: 1,
    busy: false,
    papers: [], // { id, name, source: "pdf"|"text", sizeBytes, pages, wordCount, text }
    comparison: null,
    reviewText: "",
    reviewMeta: null,
    savedComparisonId: null,
    saving: false,
    options: {
      length: "medium",
      citationStyle: "APA",
      tone: "academic",
    },
  };

  // DOM refs
  const el = {
    themeToggle: document.getElementById("themeToggle"),
    themeLabel: document.getElementById("themeLabel"),
    brandHome: document.getElementById("brandHome"),
    stepNav: [
      document.getElementById("stepNav1"),
      document.getElementById("stepNav2"),
      document.getElementById("stepNav3"),
    ],
    sections: [
      document.getElementById("step1Section"),
      document.getElementById("step2Section"),
      document.getElementById("step3Section"),
    ],
    apiKeyBanner: document.getElementById("apiKeyBanner"),
    globalAlert: document.getElementById("globalAlert"),
    globalAlertMessage: document.getElementById("globalAlertMessage"),
    globalAlertClose: document.getElementById("globalAlertClose"),
    loadingOverlay: document.getElementById("loadingOverlay"),
    loadingTitle: document.getElementById("loadingTitle"),
    loadingSubtitle: document.getElementById("loadingSubtitle"),
    siteHeader: document.querySelector(".site-header"),
    mainContent: document.getElementById("main"),
    siteFooter: document.querySelector(".site-footer"),
    saveStatusBar: document.getElementById("saveStatusBar"),
    saveStatusText: document.getElementById("saveStatusText"),
    retrySaveBtn: document.getElementById("retrySaveBtn"),
    viewInDashboardBtn: document.getElementById("viewInDashboardBtn"),
    guestPromptBanner: document.getElementById("guestPromptBanner"),

    // Step 1
    tabPdf: document.getElementById("tabPdf"),
    tabPaste: document.getElementById("tabPaste"),
    panelPdf: document.getElementById("panelPdf"),
    panelPaste: document.getElementById("panelPaste"),
    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("fileInput"),
    pasteTitle: document.getElementById("pasteTitle"),
    pasteText: document.getElementById("pasteText"),
    addPastedBtn: document.getElementById("addPastedBtn"),
    paperCounter: document.getElementById("paperCounter"),
    paperListWrapper: document.getElementById("paperListWrapper"),
    paperList: document.getElementById("paperList"),
    clearPapersBtn: document.getElementById("clearPapersBtn"),
    compareHelper: document.getElementById("compareHelper"),
    compareBtn: document.getElementById("compareBtn"),

    // Step 2
    backToUploadBtn: document.getElementById("backToUploadBtn"),
    regenerateCompareBtn: document.getElementById("regenerateCompareBtn"),
    copyCompareBtn: document.getElementById("copyCompareBtn"),
    downloadCompareDocxBtn: document.getElementById("downloadCompareDocxBtn"),
    downloadCompareTxtBtn: document.getElementById("downloadCompareTxtBtn"),
    comparisonHead: document.getElementById("comparisonHead"),
    comparisonBody: document.getElementById("comparisonBody"),
    comparisonTableCard: document.getElementById("comparisonTableCard"),
    comparisonCardsView: document.getElementById("comparisonCardsView"),
    viewTableBtn: document.getElementById("viewTableBtn"),
    viewCardsBtn: document.getElementById("viewCardsBtn"),
    executiveSummaryCard: document.getElementById("executiveSummaryCard"),
    executiveSummaryText: document.getElementById("executiveSummaryText"),
    structuredInsightsGrid: document.getElementById("structuredInsightsGrid"),
    similaritiesList: document.getElementById("similaritiesList"),
    differencesList: document.getElementById("differencesList"),
    legacySummaryGrid: document.getElementById("legacySummaryGrid"),
    researchGapsCard: document.getElementById("researchGapsCard"),
    researchGapsList: document.getElementById("researchGapsList"),
    bestForCard: document.getElementById("bestForCard"),
    bestForGrid: document.getElementById("bestForGrid"),
    similaritiesText: document.getElementById("similaritiesText"),
    researchGapText: document.getElementById("researchGapText"),
    goToReviewBtn: document.getElementById("goToReviewBtn"),

    // Step 3
    backToCompareBtn: document.getElementById("backToCompareBtn"),
    generateReviewBtn: document.getElementById("generateReviewBtn"),
    generateReviewBtnText: document.getElementById("generateReviewBtnText"),
    reviewOutputCard: document.getElementById("reviewOutputCard"),
    reviewMeta: document.getElementById("reviewMeta"),
    reviewProse: document.getElementById("reviewProse"),
    regenerateReviewBtn: document.getElementById("regenerateReviewBtn"),
    copyReviewBtn: document.getElementById("copyReviewBtn"),
    downloadReviewDocxBtn: document.getElementById("downloadReviewDocxBtn"),
    downloadReviewPdfBtn: document.getElementById("downloadReviewPdfBtn"),
    downloadReviewTxtBtn: document.getElementById("downloadReviewTxtBtn"),

    toast: document.getElementById("toast"),
  };

  // ========================================================================
  // Theme Handling
  // ========================================================================
  // Theme handling (delegated to shared PaperLensAuth helper if loaded)
  if (window.PaperLensAuth && typeof window.PaperLensAuth.bindThemeToggle === "function") {
    // Already bound by supabase-client.js
  } else {
    function syncThemeLabel() {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      el.themeLabel.textContent = isDark ? "Light" : "Dark";
      el.themeToggle.setAttribute("aria-label", isDark ? "Switch to light mode" : "Switch to dark mode");
    }

    el.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      const next = current === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("paperlens-theme", next);
      } catch {}
      syncThemeLabel();
    });

    syncThemeLabel();
  }

  // ========================================================================
  // Notifications & Loading
  // ========================================================================
  let toastTimer = null;

  function showToast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2600);
  }

  function showError(message, isWarning = false) {
    el.globalAlert.className = isWarning ? "alert alert-warning" : "alert alert-error";
    el.globalAlertMessage.textContent = message;
    el.globalAlert.hidden = false;
    el.globalAlert.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function clearError() {
    el.globalAlert.hidden = true;
    el.globalAlertMessage.textContent = "";
  }

  el.globalAlertClose.addEventListener("click", clearError);

  function setLoading(isLoading, title = "Working...", subtitle = "Please wait a moment.") {
    state.busy = isLoading;
    if (el.loadingOverlay) {
      el.loadingOverlay.hidden = !isLoading;
      if (isLoading) {
        el.loadingOverlay.focus();
      }
    }
    el.loadingTitle.textContent = title;
    el.loadingSubtitle.textContent = subtitle;

    // Lock scrolling AND block mouse, touch, and keyboard interaction with the page underneath
    document.body.classList.toggle("is-loading", isLoading);
    [el.siteHeader, el.mainContent, el.siteFooter].forEach((node) => {
      if (!node) return;
      if (isLoading) {
        node.setAttribute("inert", "");
        node.setAttribute("aria-hidden", "true");
      } else {
        node.removeAttribute("inert");
        node.removeAttribute("aria-hidden");
      }
    });

    el.compareBtn.disabled = isLoading || state.papers.length < MIN_PAPERS;
    el.regenerateCompareBtn.disabled = isLoading;
    el.generateReviewBtn.disabled = isLoading;
    el.regenerateReviewBtn.disabled = isLoading;
    el.addPastedBtn.disabled = isLoading;
  }

  // Prevent accidental keyboard navigation out of the loading screen
  document.addEventListener("keydown", (e) => {
    if (state.busy && (e.key === "Tab" || e.key === "Enter" || e.key === " " || e.key === "Escape")) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // ========================================================================
  // Step Navigation
  // ========================================================================
  function updateStepUI() {
    el.sections.forEach((sec, idx) => {
      sec.hidden = idx + 1 !== state.step;
    });

    el.stepNav.forEach((btn, idx) => {
      const num = idx + 1;
      const isActive = num === state.step;
      const isDone =
        (num === 1 && state.papers.length >= MIN_PAPERS && state.comparison) ||
        (num === 2 && Boolean(state.comparison) && state.step > 2) ||
        (num === 3 && Boolean(state.reviewText));

      const unlocked =
        num === 1 || (num === 2 && Boolean(state.comparison)) || (num === 3 && Boolean(state.comparison));

      btn.disabled = !unlocked;
      btn.classList.toggle("is-active", isActive);
      btn.classList.toggle("is-done", isDone);
    });

    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function goToStep(stepNum) {
    if (stepNum === 2 && !state.comparison) return;
    if (stepNum === 3 && !state.comparison) return;
    state.step = stepNum;
    updateStepUI();
  }

  el.stepNav.forEach((btn, idx) => {
    btn.addEventListener("click", () => goToStep(idx + 1));
  });

  el.brandHome.addEventListener("click", (e) => {
    e.preventDefault();
    goToStep(1);
  });

  el.backToUploadBtn.addEventListener("click", () => goToStep(1));
  el.goToReviewBtn.addEventListener("click", () => goToStep(3));
  el.backToCompareBtn.addEventListener("click", () => goToStep(2));

  // ========================================================================
  // Step 1: Tabs, Drag-and-Drop PDF Upload, Paste Text
  // ========================================================================
  function switchTab(mode) {
    const isPdf = mode === "pdf";
    el.tabPdf.classList.toggle("is-active", isPdf);
    el.tabPdf.setAttribute("aria-selected", String(isPdf));
    el.panelPdf.hidden = !isPdf;

    el.tabPaste.classList.toggle("is-active", !isPdf);
    el.tabPaste.setAttribute("aria-selected", String(!isPdf));
    el.panelPaste.hidden = isPdf;
  }

  el.tabPdf.addEventListener("click", () => switchTab("pdf"));
  el.tabPaste.addEventListener("click", () => switchTab("paste"));

  function formatBytes(bytes) {
    if (!bytes) return "";
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function makeId() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }

  function renderPaperList() {
    const count = state.papers.length;
    el.paperCounter.textContent = `${count} / ${MAX_PAPERS} papers`;
    el.paperListWrapper.hidden = count === 0;
    el.paperList.textContent = "";

    state.papers.forEach((paper) => {
      const li = document.createElement("li");
      li.className = "paper-item";

      const badge = document.createElement("span");
      badge.className = `source-badge ${paper.source === "text" ? "is-text" : ""}`;
      badge.textContent = paper.source === "pdf" ? "PDF" : "Text";

      const info = document.createElement("div");
      info.className = "paper-info";

      const name = document.createElement("div");
      name.className = "paper-name";
      name.textContent = paper.name;

      const metaParts = [];
      if (paper.source === "pdf" && paper.sizeBytes) metaParts.push(formatBytes(paper.sizeBytes));
      if (paper.pages) metaParts.push(`${paper.pages} page${paper.pages === 1 ? "" : "s"}`);
      if (paper.wordCount) metaParts.push(`${paper.wordCount.toLocaleString()} words`);
      if (paper.ocr) metaParts.push("OCR");

      const meta = document.createElement("div");
      meta.className = "paper-meta";
      meta.textContent = metaParts.join(" • ");

      info.append(name, meta);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "remove-btn";
      removeBtn.setAttribute("aria-label", `Remove ${paper.name}`);
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", () => {
        state.papers = state.papers.filter((p) => p.id !== paper.id);
        renderPaperList();
      });

      li.append(badge, info, removeBtn);
      el.paperList.appendChild(li);
    });

    const canCompare = count >= MIN_PAPERS && count <= MAX_PAPERS && !state.busy;
    el.compareBtn.disabled = !canCompare;

    if (count === 0) {
      el.compareHelper.textContent = "Add at least 2 papers to start comparing.";
      el.compareBtn.querySelector("span").textContent = "Compare Papers";
    } else if (count === 1) {
      el.compareHelper.textContent = "Add 1 more paper to compare side by side.";
      el.compareBtn.querySelector("span").textContent = "Compare Papers";
    } else {
      el.compareHelper.textContent = `${count} papers ready for side-by-side comparison.`;
      el.compareBtn.querySelector("span").textContent = `Compare ${count} Papers`;
    }
  }

  el.clearPapersBtn.addEventListener("click", () => {
    state.papers = [];
    clearError();
    renderPaperList();
  });

  // Browser-side PDF.js loader (lazy-loaded on first PDF upload, self-hosted for strict CSP)
  let pdfjsPromise = null;

  async function loadPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import("/vendor/pdfjs/pdf.min.mjs").then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
        return lib;
      });
    }
    return pdfjsPromise;
  }

  function sanitizePaperText(rawText) {
    const cleaned = String(rawText || "")
      .replace(/\u0000/g, "")
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    if (cleaned.length <= MAX_CHARS_PER_PAPER) {
      return cleaned;
    }

    const headSize = 80000;
    const tailSize = 39000;
    return (
      cleaned.slice(0, headSize) +
      "\n\n[...middle section truncated to fit length limit...]\n\n" +
      cleaned.slice(-tailSize)
    );
  }

  function joinPageTextItems(items) {
    let out = "";
    let lastY = null;
    let lastEndX = null;

    for (const item of items || []) {
      if (typeof item?.str !== "string") continue;
      const str = item.str;
      const y = Array.isArray(item.transform) ? item.transform[5] : null;
      const x = Array.isArray(item.transform) ? item.transform[4] : null;
      const width = typeof item.width === "number" ? item.width : 0;

      if (out.length > 0 && lastY !== null && y !== null && Math.abs(y - lastY) > 2.5) {
        if (out.endsWith("-") && str && /^[a-z]/.test(str)) {
          out = out.slice(0, -1);
        } else if (!out.endsWith("\n")) {
          out += "\n";
        }
        lastEndX = null;
      } else if (out.length > 0 && str.length > 0 && !/\s$/.test(out) && !/^\s/.test(str)) {
        const gap = lastEndX !== null && x !== null ? x - lastEndX : null;
        if (gap === null || gap > 1.2) {
          out += " ";
        }
      }

      out += str;
      if (item.hasEOL && !out.endsWith("\n")) {
        out += "\n";
        lastEndX = null;
      } else if (x !== null) {
        lastEndX = x + width;
      }
      if (y !== null) {
        lastY = y;
      }
    }

    return out;
  }

  function isPasswordError(err) {
    const name = String(err?.name || "");
    const msg = String(err?.message || "");
    return name === "PasswordException" || /password|encrypted/i.test(msg);
  }

  function createFileRangeTransport(pdfjsLib, file, initialData) {
    class FileRangeTransport extends pdfjsLib.PDFDataRangeTransport {
      constructor() {
        super(file.size, initialData, false, file.name);
      }
      requestDataRange(begin, end) {
        const safeBegin = Math.max(0, begin);
        const safeEnd = Math.min(file.size, end);
        file
          .slice(safeBegin, safeEnd)
          .arrayBuffer()
          .then((buf) => this.onDataRange(safeBegin, new Uint8Array(buf)))
          .catch((err) => {
            console.warn("Range read failed:", err);
            this.onDataRange(safeBegin, new Uint8Array(0));
          });
      }
    }
    return new FileRangeTransport();
  }

  function selectPageIndices(totalPages, maxCount) {
    if (totalPages <= maxCount) {
      return Array.from({ length: totalPages }, (_, i) => i + 1);
    }
    const headCount = Math.max(1, maxCount - 2);
    const tailCount = maxCount - headCount;
    const indices = [];
    for (let i = 1; i <= headCount; i++) indices.push(i);
    for (let i = Math.max(headCount + 1, totalPages - tailCount + 1); i <= totalPages; i++) {
      indices.push(i);
    }
    return indices;
  }

  async function renderPagesForOcr(doc, totalPages, onProgress) {
    const pageNums = selectPageIndices(totalPages, MAX_OCR_RENDER_PAGES);
    const images = [];
    let totalBytes = 0;

    for (let idx = 0; idx < pageNums.length; idx++) {
      const pageNum = pageNums[idx];
      if (onProgress) onProgress(`Preparing scanned page ${idx + 1} of ${pageNums.length} (page ${pageNum})...`);

      const page = await doc.getPage(pageNum);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const maxSide = 1280;
        const scale = Math.min(1.6, maxSide / Math.max(1, baseViewport.width, baseViewport.height));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) continue;

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;

        let quality = 0.72;
        let dataUrl = canvas.toDataURL("image/jpeg", quality);
        let approxBytes = Math.floor((dataUrl.length * 3) / 4);

        if (totalBytes + approxBytes > MAX_OCR_PAYLOAD_BYTES && images.length > 0) {
          quality = 0.52;
          dataUrl = canvas.toDataURL("image/jpeg", quality);
          approxBytes = Math.floor((dataUrl.length * 3) / 4);
        }

        // Clean up canvas memory promptly
        canvas.width = 0;
        canvas.height = 0;

        if (totalBytes + approxBytes > MAX_OCR_PAYLOAD_BYTES && images.length > 0) {
          break;
        }

        const base64 = dataUrl.split(",")[1] || "";
        if (base64) {
          images.push({ mimeType: "image/jpeg", data: base64 });
          totalBytes += approxBytes;
        }
      } finally {
        if (typeof page.cleanup === "function") page.cleanup();
      }
    }

    return images;
  }

  async function authedFetch(url, options) {
    if (window.PaperLensAuth && typeof window.PaperLensAuth.authFetch === "function") {
      return window.PaperLensAuth.authFetch(url, options);
    }
    return fetch(url, options);
  }

  function buildComparisonTitle() {
    const titles = (state.comparison?.papers || [])
      .map((p) => String(p?.title || "").trim())
      .filter((t) => t && !/^not mentioned\.?$/i.test(t));

    if (titles.length >= 2) {
      return `${titles[0].slice(0, 60)} vs ${titles[1].slice(0, 60)}`.slice(0, 180);
    }
    const names = state.papers.map((p) => p.name.replace(/\.pdf$/i, "")).filter(Boolean);
    if (names.length >= 2) {
      return `${names[0].slice(0, 60)} vs ${names[1].slice(0, 60)}`.slice(0, 180);
    }
    return `Comparison of ${state.papers.length} papers`;
  }

  function showSaveStatus(message, { showRetry = false, showDashboard = false, isError = false } = {}) {
    if (!el.saveStatusBar) return;
    el.saveStatusBar.classList.toggle("is-error", isError);
    el.saveStatusText.textContent = message;
    el.retrySaveBtn.hidden = !showRetry;
    el.viewInDashboardBtn.hidden = !showDashboard;
    el.saveStatusBar.hidden = false;
  }

  function hideSaveStatus() {
    if (el.saveStatusBar) el.saveStatusBar.hidden = true;
  }

  async function saveComparisonToSupabase({ includeReview = false } = {}) {
    const Auth = window.PaperLensAuth;
    if (!Auth || !state.comparison || state.saving) return;

    const configured = await Auth.isConfigured();
    if (!configured) return;

    const session = await Auth.getSession();
    if (!session?.user?.id) {
      // Guest user — show friendly signup CTA instead of saving
      if (el.guestPromptBanner) el.guestPromptBanner.hidden = false;
      hideSaveStatus();
      return;
    }

    if (el.guestPromptBanner) el.guestPromptBanner.hidden = true;

    state.saving = true;
    showSaveStatus("Saving to your dashboard...", { showRetry: false, showDashboard: false });

    try {
      const payload = {
        title: buildComparisonTitle(),
        paper_names: state.papers.map((p) => p.name),
        comparison_result: state.comparison,
        literature_review: includeReview || state.reviewText ? state.reviewText : null,
        citation_style:
          includeReview || state.reviewText
            ? String(state.reviewMeta?.citationStyle || state.options.citationStyle || "APA").toUpperCase()
            : null,
      };

      if (state.savedComparisonId) {
        const updatePayload = {
          comparison_result: state.comparison,
          paper_names: payload.paper_names,
        };
        if (payload.literature_review !== null) {
          updatePayload.literature_review = payload.literature_review;
          updatePayload.citation_style = payload.citation_style;
        }
        const res = await authedFetch(`/api/comparisons/${encodeURIComponent(state.savedComparisonId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(updatePayload),
        });
        if (!res.ok) {
          throw new Error(await readApiError(res, "Could not update saved comparison."));
        }
      } else {
        const res = await authedFetch("/api/comparisons", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          throw new Error(await readApiError(res, "Could not save comparison."));
        }
        const data = await safeReadJson(res);
        state.savedComparisonId = data?.comparison?.id || null;
      }

      showSaveStatus("Saved to your dashboard.", { showDashboard: true, showRetry: false });
      showToast("Saved to your dashboard");
    } catch (err) {
      console.error("Failed to save comparison:", err);
      showSaveStatus("Could not save automatically to your dashboard.", {
        showRetry: true,
        showDashboard: false,
        isError: true,
      });
    } finally {
      state.saving = false;
    }
  }

  if (el.retrySaveBtn) {
    el.retrySaveBtn.addEventListener("click", () => {
      saveComparisonToSupabase({ includeReview: Boolean(state.reviewText) });
    });
  }

  async function ocrImagesOnServer(file, pages, images) {
    const response = await authedFetch("/api/ocr-pages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: file.name,
        pages,
        images,
      }),
    });

    if (!response.ok) {
      throw new Error(
        await readApiError(response, `OCR could not read "${file.name}". Try pasting its text instead.`)
      );
    }

    const data = await safeReadJson(response);
    if (!data?.paper) {
      throw new Error(data?.error || `OCR could not extract text from "${file.name}".`);
    }
    return data.paper;
  }

  async function extractPdfInBrowser(file, onProgress) {
    const pdfjsLib = await loadPdfjs();
    const baseOptions = {
      cMapUrl: "/vendor/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
      useSystemFonts: true,
      isEvalSupported: false,
      verbosity: 0,
    };

    let loadingTask;
    if (file.size > RANGE_READ_THRESHOLD_BYTES && typeof pdfjsLib.PDFDataRangeTransport === "function") {
      // Chunked range streaming lets browsers read PDFs up to 1 GB using only a few MB of RAM
      const initLen = Math.min(65536, file.size);
      const initialData = new Uint8Array(await file.slice(0, initLen).arrayBuffer());
      const range = createFileRangeTransport(pdfjsLib, file, initialData);
      loadingTask = pdfjsLib.getDocument({
        ...baseOptions,
        range,
        rangeChunkSize: 262144,
      });
    } else {
      const arrayBuffer = await file.arrayBuffer();
      loadingTask = pdfjsLib.getDocument({
        ...baseOptions,
        data: new Uint8Array(arrayBuffer),
      });
    }

    try {
      const doc = await loadingTask.promise;
      const pages = doc.numPages || 0;
      const pageTexts = [];

      // For very long documents (> 120 pages), read first 80 + last 40 pages to stay fast
      const pagesToRead =
        pages > 120
          ? [
              ...Array.from({ length: 80 }, (_, i) => i + 1),
              ...Array.from({ length: 40 }, (_, i) => pages - 39 + i),
            ]
          : Array.from({ length: pages }, (_, i) => i + 1);

      let insertedGap = false;
      for (let idx = 0; idx < pagesToRead.length; idx++) {
        const pageNum = pagesToRead[idx];
        if (onProgress && (idx === 0 || (idx + 1) % 5 === 0 || idx === pagesToRead.length - 1)) {
          onProgress(`Reading page ${pageNum} of ${pages} in "${file.name}"...`);
        }
        if (pages > 120 && idx === 80 && !insertedGap) {
          pageTexts.push("[...middle pages skipped for length limit...]");
          insertedGap = true;
        }
        const page = await doc.getPage(pageNum);
        try {
          const content = await page.getTextContent({ includeMarkedContent: false });
          const pageStr = joinPageTextItems(content.items);
          if (pageStr.trim()) pageTexts.push(pageStr.trim());
        } finally {
          if (typeof page.cleanup === "function") page.cleanup();
        }
      }

      const text = sanitizePaperText(pageTexts.join("\n\n"));
      const nonSpace = text.replace(/\s+/g, "").length;

      // If no selectable text found, render representative pages to compact JPEGs for OCR
      // (works for scanned PDFs up to 1 GB even on Vercel!)
      let ocrImages = null;
      if (nonSpace < 30 && pages > 0) {
        ocrImages = await renderPagesForOcr(doc, pages, onProgress);
      }

      return { pages, text, ocrImages };
    } finally {
      await loadingTask.destroy().catch(() => {});
    }
  }

  async function extractPdfOnServer(file, useOcr = false) {
    const formData = new FormData();
    formData.append("files", file);

    const url = useOcr ? "/api/extract-pdfs?ocr=1" : "/api/extract-pdfs";
    const response = await fetch(url, {
      method: "POST",
      body: formData,
    });

    if (!response.ok) {
      throw new Error(
        await readApiError(response, `Could not read "${file.name}". Please try another PDF or paste its text.`)
      );
    }

    const data = await safeReadJson(response);
    const paper = Array.isArray(data?.papers) ? data.papers[0] : null;
    if (!paper) {
      throw new Error(
        data?.error ||
          (Array.isArray(data?.warnings) && data.warnings[0]) ||
          `Could not extract text from "${file.name}".`
      );
    }
    return paper;
  }

  async function handlePdfFiles(fileList) {
    if (state.busy) return;
    clearError();
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    const remainingSlots = MAX_PAPERS - state.papers.length;
    if (remainingSlots <= 0) {
      showError(`You already have ${MAX_PAPERS} papers added. Remove one before uploading another.`);
      return;
    }

    const validFiles = [];
    const errors = [];

    for (const file of incoming) {
      const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
      if (!isPdf) {
        errors.push(`"${file.name}" is not a PDF file.`);
        continue;
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        errors.push(`"${file.name}" is larger than 1 GB (${formatBytes(file.size)}).`);
        continue;
      }
      if (validFiles.length >= remainingSlots) {
        errors.push(`Limit of ${MAX_PAPERS} papers reached; "${file.name}" was skipped.`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) {
      showError(errors.join(" "));
      return;
    }

    let addedCount = 0;

    try {
      for (let i = 0; i < validFiles.length; i++) {
        const file = validFiles[i];
        setLoading(
          true,
          `Reading PDF ${i + 1} of ${validFiles.length}...`,
          `Extracting text from "${file.name}" directly in your browser.`
        );

        let localResult = null;
        let localError = null;

        try {
          localResult = await extractPdfInBrowser(file, (msg) => {
            setLoading(true, `Reading PDF ${i + 1} of ${validFiles.length}...`, msg);
          });
        } catch (err) {
          if (isPasswordError(err)) {
            errors.push(`"${file.name}" is password-protected. Please unlock it or paste its text instead.`);
            continue;
          }
          localError = err;
          console.warn(`Browser PDF extraction failed for "${file.name}", falling back to server:`, err);
        }

        const localText = localResult?.text || "";
        const localNonSpace = localText.replace(/\s+/g, "").length;

        if (localNonSpace >= 30) {
          const wordCount = localText.split(/\s+/).filter(Boolean).length;
          state.papers.push({
            id: makeId(),
            name: file.name,
            source: "pdf",
            sizeBytes: file.size,
            pages: localResult.pages || 0,
            wordCount,
            text: localText,
            ocr: false,
          });
          addedCount++;
          renderPaperList();
          continue;
        }

        // Scanned / image-only PDF: send compact rendered page images for OCR (works up to 1 GB even on Vercel!)
        if (Array.isArray(localResult?.ocrImages) && localResult.ocrImages.length > 0) {
          setLoading(
            true,
            `Reading scanned PDF (${i + 1}/${validFiles.length})...`,
            `No selectable text found in "${file.name}". Running AI OCR on ${localResult.ocrImages.length} page${localResult.ocrImages.length === 1 ? "" : "s"}...`
          );
          try {
            const ocrPaper = await ocrImagesOnServer(file, localResult.pages || 0, localResult.ocrImages);
            state.papers.push({
              id: makeId(),
              name: ocrPaper.name || file.name,
              source: "pdf",
              sizeBytes: file.size,
              pages: ocrPaper.pages || localResult.pages || 0,
              wordCount: ocrPaper.wordCount || ocrPaper.text.split(/\s+/).filter(Boolean).length,
              text: ocrPaper.text,
              ocr: true,
            });
            addedCount++;
            renderPaperList();
            continue;
          } catch (ocrErr) {
            console.warn(`Canvas OCR failed for "${file.name}":`, ocrErr);
            // Fall through to direct server fallback if small enough; otherwise record error
            if (file.size > MAX_SERVER_UPLOAD_BYTES && !["localhost", "127.0.0.1"].includes(window.location.hostname)) {
              errors.push(ocrErr.message || `Could not OCR "${file.name}".`);
              continue;
            }
          }
        }

        // Server fallback for small PDFs or local server runs
        const isSmallEnoughForServer = file.size <= MAX_SERVER_UPLOAD_BYTES;
        const isLocalHost = ["localhost", "127.0.0.1"].includes(window.location.hostname);

        if (isSmallEnoughForServer || isLocalHost) {
          const needsOcr = !localError;
          setLoading(
            true,
            needsOcr ? `Reading scanned PDF (${i + 1}/${validFiles.length})...` : `Retrying "${file.name}" on server...`,
            needsOcr
              ? `No selectable text found in "${file.name}". Using AI OCR to read it.`
              : `Using server-side PDF parser as a fallback.`
          );

          try {
            const serverPaper = await extractPdfOnServer(file, needsOcr);
            state.papers.push({
              id: makeId(),
              name: serverPaper.name || file.name,
              source: "pdf",
              sizeBytes: serverPaper.sizeBytes || file.size,
              pages: serverPaper.pages || localResult?.pages || 0,
              wordCount: serverPaper.wordCount || serverPaper.text.split(/\s+/).filter(Boolean).length,
              text: serverPaper.text,
              ocr: Boolean(serverPaper.ocr),
            });
            addedCount++;
            renderPaperList();
            continue;
          } catch (serverErr) {
            errors.push(serverErr.message || `Could not read "${file.name}".`);
            continue;
          }
        }

        if (localError) {
          errors.push(
            `"${file.name}" (${formatBytes(file.size)}) could not be read in your browser. It may be corrupted or use an unsupported PDF encoding. Try pasting its text instead.`
          );
        } else {
          errors.push(
            `"${file.name}" appears to be a scanned image PDF with no readable text. Try pasting the paper's text or abstract instead.`
          );
        }
      }

      if (addedCount === 0 && errors.length > 0) {
        showError(errors.join(" "));
      } else if (errors.length > 0) {
        showError(errors.join(" "), true);
      } else if (addedCount > 0) {
        showToast(`Added ${addedCount} PDF${addedCount === 1 ? "" : "s"}`);
      }
    } finally {
      el.fileInput.value = "";
      setLoading(false);
      renderPaperList();
    }
  }

  // Dropzone events
  el.dropzone.addEventListener("click", () => el.fileInput.click());
  el.dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      el.fileInput.click();
    }
  });
  el.fileInput.addEventListener("change", (e) => handlePdfFiles(e.target.files));

  ["dragenter", "dragover"].forEach((evt) => {
    el.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.dropzone.classList.add("is-dragover");
    });
  });

  ["dragleave", "drop"].forEach((evt) => {
    el.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      e.stopPropagation();
      el.dropzone.classList.remove("is-dragover");
    });
  });

  el.dropzone.addEventListener("drop", (e) => {
    if (e.dataTransfer?.files?.length) {
      handlePdfFiles(e.dataTransfer.files);
    }
  });

  // Add Pasted Paper
  el.addPastedBtn.addEventListener("click", () => {
    clearError();
    if (state.papers.length >= MAX_PAPERS) {
      showError(`You can compare up to ${MAX_PAPERS} papers at a time. Remove one first.`);
      return;
    }

    const text = el.pasteText.value.trim();
    if (text.replace(/\s+/g, "").length < 30) {
      showError("Please paste at least a short abstract (30+ characters) before adding.");
      el.pasteText.focus();
      return;
    }

    const customTitle = el.pasteTitle.value.trim();
    const fallbackName = `Pasted Paper ${state.papers.length + 1}`;
    const wordCount = text.split(/\s+/).filter(Boolean).length;

    state.papers.push({
      id: makeId(),
      name: customTitle || fallbackName,
      source: "text",
      sizeBytes: 0,
      pages: 0,
      wordCount,
      text,
    });

    el.pasteTitle.value = "";
    el.pasteText.value = "";
    renderPaperList();
    showToast("Paper added");
  });

  // ========================================================================
  // Step 2: Compare Papers API & Rendering
  // ========================================================================
  async function runComparison() {
    if (state.busy) return;
    clearError();
    if (state.papers.length < MIN_PAPERS || state.papers.length > MAX_PAPERS) {
      showError(`Please add between ${MIN_PAPERS} and ${MAX_PAPERS} papers to compare.`);
      return;
    }

    setLoading(
      true,
      `Comparing ${state.papers.length} papers side by side...`,
      "Extracting structured insights strictly from your text."
    );

    try {
      const response = await authedFetch("/api/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          papers: state.papers.map((p) => ({ name: p.name, text: p.text })),
        }),
      });

      if (!response.ok) {
        const errText = await readApiError(response, "Failed to compare papers. Please try again.");
        if (response.status === 401 || response.status === 403) {
          if (el.guestPromptBanner) el.guestPromptBanner.hidden = false;
        }
        throw new Error(errText);
      }

      const data = await safeReadJson(response);
      if (!data?.comparison) {
        throw new Error("The server returned an invalid comparison response. Please click Regenerate.");
      }

      state.comparison = data.comparison;
      state.savedComparisonId = null;
      state.reviewText = "";
      state.reviewMeta = null;
      renderComparison(data.comparison);
      state.step = 2;
      updateStepUI();

      // Auto-save for signed-in users, or show signup prompt for guests
      if (data.authenticated) {
        await saveComparisonToSupabase({ includeReview: false });
      } else {
        hideSaveStatus();
        if (el.guestPromptBanner) el.guestPromptBanner.hidden = false;
      }
    } catch (err) {
      showError(err.message || "An error occurred while comparing papers.");
    } finally {
      setLoading(false);
    }
  }

  function setComparisonView(mode) {
    const isCards = mode === "cards";
    if (el.comparisonTableCard) el.comparisonTableCard.hidden = isCards;
    if (el.comparisonCardsView) el.comparisonCardsView.hidden = !isCards;
    if (el.viewTableBtn) {
      el.viewTableBtn.classList.toggle("is-active", !isCards);
      el.viewTableBtn.setAttribute("aria-pressed", String(!isCards));
    }
    if (el.viewCardsBtn) {
      el.viewCardsBtn.classList.toggle("is-active", isCards);
      el.viewCardsBtn.setAttribute("aria-pressed", String(isCards));
    }
  }

  if (el.viewTableBtn) el.viewTableBtn.addEventListener("click", () => setComparisonView("table"));
  if (el.viewCardsBtn) el.viewCardsBtn.addEventListener("click", () => setComparisonView("cards"));

  function appendFormattedCell(parent, rawValue) {
    const val = String(rawValue || "Not mentioned").trim() || "Not mentioned";
    if (/^not mentioned\.?$/i.test(val)) {
      const pill = document.createElement("span");
      pill.className = "missing-pill";
      pill.textContent = "Not mentioned";
      parent.appendChild(pill);
      return true;
    }

    const lines = val
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const hasBullets = lines.some((l) => /^[-*•]\s+/.test(l));
    if (hasBullets || lines.length > 1) {
      const list = document.createElement("ul");
      list.className = "cell-list";
      lines.forEach((line) => {
        const li = document.createElement("li");
        appendInlineFormatted(li, line.replace(/^[-*•]\s+/, ""));
        list.appendChild(li);
      });
      parent.appendChild(list);
      return false;
    }

    const p = document.createElement("p");
    p.className = "cell-text";
    appendInlineFormatted(p, val);
    parent.appendChild(p);
    return false;
  }

  function renderBulletList(listEl, items) {
    listEl.textContent = "";
    items.forEach((text) => {
      const li = document.createElement("li");
      appendInlineFormatted(li, String(text));
      listEl.appendChild(li);
    });
  }

  function renderComparison(comparison) {
    const papers = Array.isArray(comparison?.papers) ? comparison.papers : [];

    // Executive Summary
    const execSum = String(comparison?.executiveSummary || "").trim();
    if (execSum) {
      el.executiveSummaryText.textContent = execSum;
      el.executiveSummaryCard.hidden = false;
    } else {
      el.executiveSummaryCard.hidden = true;
    }

    // Table header (includes label + short title so columns stay identifiable)
    el.comparisonHead.textContent = "";
    const headRow = document.createElement("tr");
    const cornerTh = document.createElement("th");
    cornerTh.className = "col-label";
    cornerTh.scope = "col";
    cornerTh.textContent = "Dimension";
    headRow.appendChild(cornerTh);

    papers.forEach((paper, idx) => {
      const th = document.createElement("th");
      th.scope = "col";
      const labelSpan = document.createElement("span");
      labelSpan.className = "th-paper-label";
      labelSpan.textContent = paper.label || `Paper ${idx + 1}`;
      th.appendChild(labelSpan);

      const pTitle = String(paper?.title || "").trim();
      if (pTitle && !/^not mentioned\.?$/i.test(pTitle)) {
        const titleSpan = document.createElement("span");
        titleSpan.className = "th-paper-title";
        titleSpan.textContent = pTitle.length > 68 ? `${pTitle.slice(0, 68)}…` : pTitle;
        th.appendChild(titleSpan);
      }
      headRow.appendChild(th);
    });
    el.comparisonHead.appendChild(headRow);

    // Table body (9 crisp formatted rows)
    el.comparisonBody.textContent = "";
    COMPARISON_ROWS.forEach(([rowLabel, key]) => {
      const tr = document.createElement("tr");
      const labelTh = document.createElement("th");
      labelTh.className = "row-label";
      labelTh.scope = "row";
      labelTh.textContent = rowLabel;
      tr.appendChild(labelTh);

      papers.forEach((paper) => {
        const td = document.createElement("td");
        const isMissing = appendFormattedCell(td, paper?.[key]);
        if (isMissing) td.classList.add("is-missing");
        tr.appendChild(td);
      });

      el.comparisonBody.appendChild(tr);
    });

    // Cards view (clean paper-by-paper reading mode)
    el.comparisonCardsView.textContent = "";
    papers.forEach((paper, idx) => {
      const card = document.createElement("article");
      card.className = "card paper-compare-card";

      const head = document.createElement("div");
      head.className = "paper-compare-head";
      const badge = document.createElement("span");
      badge.className = "meta-pill";
      badge.textContent = paper.label || `Paper ${idx + 1}`;
      const h3 = document.createElement("h3");
      h3.textContent = paper.title && !/^not mentioned\.?$/i.test(paper.title)
        ? paper.title
        : paper.label || `Paper ${idx + 1}`;
      const authors = document.createElement("p");
      authors.className = "muted small-text";
      authors.textContent = paper.authorsAndYear || "Not mentioned";
      head.append(badge, h3, authors);
      card.appendChild(head);

      const grid = document.createElement("dl");
      grid.className = "paper-compare-dl";
      COMPARISON_ROWS.slice(2).forEach(([rowLabel, key]) => {
        const wrap = document.createElement("div");
        wrap.className = "paper-compare-field";
        const dt = document.createElement("dt");
        dt.textContent = rowLabel;
        const dd = document.createElement("dd");
        appendFormattedCell(dd, paper?.[key]);
        wrap.append(dt, dd);
        grid.appendChild(wrap);
      });
      card.appendChild(grid);
      el.comparisonCardsView.appendChild(card);
    });

    // Structured Insights (Key Similarities / Key Differences / Open Research Gaps / Best For)
    const sims = Array.isArray(comparison?.similarities) ? comparison.similarities.filter(Boolean) : [];
    const diffs = Array.isArray(comparison?.differences) ? comparison.differences.filter(Boolean) : [];
    const gaps = Array.isArray(comparison?.researchGaps) ? comparison.researchGaps.filter(Boolean) : [];
    const bestFor = Array.isArray(comparison?.bestFor) ? comparison.bestFor.filter((b) => b?.recommendation) : [];

    if (sims.length > 0 || diffs.length > 0) {
      el.structuredInsightsGrid.hidden = false;
      el.legacySummaryGrid.hidden = true;
      renderBulletList(el.similaritiesList, sims.length ? sims : ["Not mentioned"]);
      renderBulletList(el.differencesList, diffs.length ? diffs : ["Not mentioned"]);
    } else {
      el.structuredInsightsGrid.hidden = true;
      el.legacySummaryGrid.hidden = false;
      el.similaritiesText.textContent = String(comparison?.similaritiesAndDifferences || "Not mentioned");
      el.researchGapText.textContent = String(comparison?.researchGap || "Not mentioned");
    }

    if (gaps.length > 0) {
      el.researchGapsCard.hidden = false;
      renderBulletList(el.researchGapsList, gaps);
    } else {
      el.researchGapsCard.hidden = true;
    }

    if (bestFor.length > 0) {
      el.bestForGrid.textContent = "";
      bestFor.forEach((item) => {
        const box = document.createElement("div");
        box.className = "best-for-item";
        const tag = document.createElement("span");
        tag.className = "best-for-tag";
        tag.textContent = item.label || "Paper";
        const p = document.createElement("p");
        p.textContent = item.recommendation;
        box.append(tag, p);
        el.bestForGrid.appendChild(box);
      });
      el.bestForCard.hidden = false;
    } else {
      el.bestForCard.hidden = true;
    }

    // Default to Cards on narrow mobile screens for instant readability, Table on desktop
    setComparisonView(window.innerWidth < 700 ? "cards" : "table");
  }

  function formatComparisonAsPlainText(comparison) {
    const papers = Array.isArray(comparison?.papers) ? comparison.papers : [];
    const lines = ["PAPERLENS — RESEARCH PAPER COMPARISON", "=".repeat(42), ""];

    if (comparison?.executiveSummary) {
      lines.push("QUICK TAKEAWAY", "-".repeat(20), comparison.executiveSummary, "");
    }

    papers.forEach((p, idx) => {
      lines.push(`[${p.label || `Paper ${idx + 1}`}]`);
      COMPARISON_ROWS.forEach(([label, key]) => {
        lines.push(`  ${label}:`);
        String(p?.[key] || "Not mentioned")
          .split(/\r?\n/)
          .filter(Boolean)
          .forEach((ln) => lines.push(`    ${ln.trim()}`));
      });
      lines.push("");
    });

    if (Array.isArray(comparison?.similarities) && comparison.similarities.length > 0) {
      lines.push("KEY SIMILARITIES", "-".repeat(20));
      comparison.similarities.forEach((s) => lines.push(`- ${s}`));
      lines.push("");
    }
    if (Array.isArray(comparison?.differences) && comparison.differences.length > 0) {
      lines.push("KEY DIFFERENCES", "-".repeat(20));
      comparison.differences.forEach((d) => lines.push(`- ${d}`));
      lines.push("");
    }
    if (!(comparison?.similarities?.length || comparison?.differences?.length)) {
      lines.push("SIMILARITIES AND DIFFERENCES", "-".repeat(30));
      lines.push(comparison?.similaritiesAndDifferences || "Not mentioned", "");
    }

    if (Array.isArray(comparison?.researchGaps) && comparison.researchGaps.length > 0) {
      lines.push("OPEN RESEARCH GAPS", "-".repeat(20));
      comparison.researchGaps.forEach((g) => lines.push(`- ${g}`));
      lines.push("");
    } else {
      lines.push("RESEARCH GAP", "-".repeat(30));
      lines.push(comparison?.researchGap || "Not mentioned", "");
    }

    if (Array.isArray(comparison?.bestFor) && comparison.bestFor.length > 0) {
      lines.push("WHICH PAPER FITS BEST?", "-".repeat(24));
      comparison.bestFor.forEach((b) => lines.push(`- ${b.label}: ${b.recommendation}`));
    }

    return lines.join("\n");
  }

  el.compareBtn.addEventListener("click", runComparison);
  el.regenerateCompareBtn.addEventListener("click", runComparison);

  el.copyCompareBtn.addEventListener("click", async () => {
    if (!state.comparison) return;
    await copyText(formatComparisonAsPlainText(state.comparison), el.copyCompareBtn, "Copy Table");
  });

  el.downloadCompareTxtBtn.addEventListener("click", () => {
    if (!state.comparison) return;
    downloadBlob(
      new Blob([formatComparisonAsPlainText(state.comparison)], { type: "text/plain;charset=utf-8" }),
      "PaperLens-Comparison.txt"
    );
    showToast("Downloaded PaperLens-Comparison.txt");
  });

  el.downloadCompareDocxBtn.addEventListener("click", async () => {
    if (!state.comparison) return;
    await exportDocx(
      { type: "comparison", comparison: state.comparison },
      "PaperLens-Comparison.docx"
    );
  });

  // ========================================================================
  // Step 3: Literature Review Options, Generation & Safe Markdown Renderer
  // ========================================================================
  document.querySelectorAll(".segmented").forEach((group) => {
    const optionKey = group.getAttribute("data-option");
    const buttons = group.querySelectorAll(".seg-btn");
    buttons.forEach((btn) => {
      btn.addEventListener("click", () => {
        buttons.forEach((b) => {
          b.classList.remove("is-active");
          b.setAttribute("aria-checked", "false");
        });
        btn.classList.add("is-active");
        btn.setAttribute("aria-checked", "true");
        state.options[optionKey] = btn.getAttribute("data-value");
      });
    });
  });

  async function runLiteratureReview() {
    if (state.busy) return;
    clearError();
    if (state.papers.length < MIN_PAPERS) {
      showError("Please upload or paste at least 2 papers first.");
      return;
    }

    setLoading(
      true,
      "Writing your literature review...",
      `Length: ${capitalize(state.options.length)} • Citation: ${state.options.citationStyle} • Tone: ${capitalize(state.options.tone)}`
    );

    try {
      const response = await authedFetch("/api/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          papers: state.papers.map((p) => ({ name: p.name, text: p.text })),
          length: state.options.length,
          citationStyle: state.options.citationStyle,
          tone: state.options.tone,
        }),
      });

      if (!response.ok) {
        throw new Error(await readApiError(response, "Failed to generate the literature review."));
      }

      const data = await safeReadJson(response);
      if (!data?.review) {
        throw new Error("The server returned an empty literature review. Please click Regenerate.");
      }

      state.reviewText = data.review;
      state.reviewMeta = data.meta || { ...state.options, paperCount: state.papers.length };
      renderReview(state.reviewText, state.reviewMeta);
      el.reviewOutputCard.hidden = false;
      el.generateReviewBtnText.textContent = "Regenerate Literature Review";
      updateStepUI();
      el.reviewOutputCard.scrollIntoView({ behavior: "smooth", block: "start" });

      await saveComparisonToSupabase({ includeReview: true });
    } catch (err) {
      showError(err.message || "An error occurred while generating the literature review.");
    } finally {
      setLoading(false);
    }
  }

  /**
   * Safely append inline **bold** and *italic* text using DOM nodes (no innerHTML).
   */
  function appendInlineFormatted(parent, text) {
    const regex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let lastIndex = 0;
    let match;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
      }
      const token = match[0];
      if (token.startsWith("**") && token.endsWith("**")) {
        const strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if (token.startsWith("*") && token.endsWith("*")) {
        const em = document.createElement("em");
        em.textContent = token.slice(1, -1);
        parent.appendChild(em);
      }
      lastIndex = regex.lastIndex;
    }

    if (lastIndex < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
  }

  function renderReview(text, meta) {
    el.reviewMeta.textContent = "";
    const pills = [
      `${meta.citationStyle || state.options.citationStyle} Style`,
      `${capitalize(meta.tone || state.options.tone)} Tone`,
      `${capitalize(meta.length || state.options.length)} Length`,
    ];
    if (meta.wordCount) pills.push(`${meta.wordCount.toLocaleString()} words`);
    pills.forEach((label) => {
      const span = document.createElement("span");
      span.className = "meta-pill";
      span.textContent = label;
      el.reviewMeta.appendChild(span);
    });

    el.reviewProse.textContent = "";
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    let currentList = null;
    let inReferences = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        currentList = null;
        continue;
      }

      if (/^#\s+literature review\s*$/i.test(line)) continue;

      const h2Match = line.match(/^#{1,2}\s+(.+)$/);
      if (h2Match) {
        currentList = null;
        const headingText = h2Match[1].replace(/\*\*/g, "").trim();
        inReferences = /^references?\b/i.test(headingText);
        const h2 = document.createElement("h2");
        h2.textContent = headingText;
        el.reviewProse.appendChild(h2);
        continue;
      }

      const h3Match = line.match(/^###+\s+(.+)$/);
      if (h3Match) {
        currentList = null;
        const h3 = document.createElement("h3");
        h3.textContent = h3Match[1].replace(/\*\*/g, "").trim();
        el.reviewProse.appendChild(h3);
        continue;
      }

      const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
      if (bulletMatch) {
        if (!currentList) {
          currentList = document.createElement("ul");
          el.reviewProse.appendChild(currentList);
        }
        const li = document.createElement("li");
        appendInlineFormatted(li, bulletMatch[1]);
        currentList.appendChild(li);
        continue;
      }

      currentList = null;
      const p = document.createElement("p");
      if (inReferences) p.className = "reference-item";
      appendInlineFormatted(p, line);
      el.reviewProse.appendChild(p);
    }
  }

  function stripMarkdown(md) {
    return String(md || "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .trim();
  }

  el.generateReviewBtn.addEventListener("click", runLiteratureReview);
  el.regenerateReviewBtn.addEventListener("click", runLiteratureReview);

  el.copyReviewBtn.addEventListener("click", async () => {
    if (!state.reviewText) return;
    await copyText(stripMarkdown(state.reviewText), el.copyReviewBtn, "Copy");
  });

  el.downloadReviewTxtBtn.addEventListener("click", () => {
    if (!state.reviewText) return;
    downloadBlob(
      new Blob([stripMarkdown(state.reviewText)], { type: "text/plain;charset=utf-8" }),
      "PaperLens-Literature-Review.txt"
    );
    showToast("Downloaded PaperLens-Literature-Review.txt");
  });

  el.downloadReviewDocxBtn.addEventListener("click", async () => {
    if (!state.reviewText) return;
    await exportDocx(
      { type: "review", review: state.reviewText, meta: state.reviewMeta },
      "PaperLens-Literature-Review.docx"
    );
  });

  if (el.downloadReviewPdfBtn) {
    el.downloadReviewPdfBtn.addEventListener("click", async () => {
      if (!state.reviewText) return;
      await exportPdf(
        { type: "review", review: state.reviewText, meta: state.reviewMeta },
        "PaperLens-Literature-Review.pdf"
      );
    });
  }

  // ========================================================================
  // Shared Helpers (Copy, Download, DOCX Export, Fetch)
  // ========================================================================
  async function copyText(text, buttonEl, defaultLabel) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.className = "clipboard-fallback";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      buttonEl.textContent = "Copied!";
      showToast("Copied to clipboard");
      setTimeout(() => {
        buttonEl.textContent = defaultLabel;
      }, 1800);
    } catch {
      showError("Could not copy automatically. Please select the text and copy manually.");
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportPdf(payload, filename) {
    if (state.busy) return;
    clearError();
    setLoading(true, "Preparing PDF document...", `Building ${filename} for download.`);
    try {
      const response = await authedFetch("/api/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(await readApiError(response, "Failed to generate PDF document."));
      }

      const blob = await response.blob();
      downloadBlob(blob, filename);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showError(err.message || "Could not download .pdf file. Try downloading as .docx or .txt instead.");
    } finally {
      setLoading(false);
    }
  }

  async function exportDocx(payload, filename) {
    if (state.busy) return;
    clearError();
    setLoading(true, "Preparing Word document...", `Building ${filename} for download.`);
    try {
      const response = await authedFetch("/api/export-docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(await readApiError(response, "Failed to generate Word document."));
      }

      const blob = await response.blob();
      downloadBlob(blob, filename);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showError(err.message || "Could not download .docx file. Try downloading as .txt instead.");
    } finally {
      setLoading(false);
    }
  }

  async function safeReadJson(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  async function readApiError(response, fallback) {
    try {
      const text = await response.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed?.error) return parsed.error;
        } catch {
          // Non-JSON response (e.g., Vercel platform 413 / 504 page)
        }
      }
    } catch {
      // Ignore body read error and fall back to status-based message
    }

    if (response.status === 413) {
      return "The uploaded file exceeds Vercel's 4.5 MB request size limit. Try pasting the paper's text or using a smaller PDF.";
    }
    if (response.status === 504) {
      return "The request timed out on the server. Try fewer papers or click Regenerate.";
    }
    if (response.status === 429) {
      return "Too many requests right now. Please wait a minute and try again.";
    }
    return fallback || `Request failed (HTTP ${response.status}).`;
  }

  function capitalize(str) {
    if (!str) return "";
    const s = String(str);
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }

  // Check backend health & whether API_KEY is set
  async function checkHealth() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) return;
      const data = await res.json();
      el.apiKeyBanner.hidden = Boolean(data?.apiKeyConfigured);
    } catch {
      // Silently ignore during initial offline preview
    }
  }

  renderPaperList();
  checkHealth();
})();
