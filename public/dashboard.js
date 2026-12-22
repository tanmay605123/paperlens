/* ==========================================================================
   PaperLens – Protected Dashboard Logic
   ========================================================================== */

(() => {
  "use strict";

  const Auth = window.PaperLensAuth;
  if (!Auth) return;

  const PAGE_SIZE = 10;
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

  const state = {
    client: null,
    user: null,
    profile: null,
    allItems: [], // Full fetched list metadata + results (paginated fetch with Load more)
    totalCount: 0,
    offset: 0,
    hasMore: false,
    searchQuery: "",
    sort: "newest",
    activeItem: null,
    renameTarget: null,
    deleteTarget: null,
    lastFocusEl: null,
  };

  const el = {
    dashLoading: document.getElementById("dashLoading"),
    dashContent: document.getElementById("dashContent"),
    welcomeHeading: document.getElementById("welcomeHeading"),
    dashAlert: document.getElementById("dashAlert"),

    tabHistory: document.getElementById("tabHistory"),
    tabSettings: document.getElementById("tabSettings"),
    panelHistory: document.getElementById("panelHistory"),
    panelSettings: document.getElementById("panelSettings"),

    statTotal: document.getElementById("statTotal"),
    statPapers: document.getElementById("statPapers"),
    statLastDate: document.getElementById("statLastDate"),

    lastComparisonCard: document.getElementById("lastComparisonCard"),
    lastCompTitle: document.getElementById("lastCompTitle"),
    lastCompMeta: document.getElementById("lastCompMeta"),
    lastCompPreview: document.getElementById("lastCompPreview"),
    openLastCompBtn: document.getElementById("openLastCompBtn"),

    historySearch: document.getElementById("historySearch"),
    historySort: document.getElementById("historySort"),
    emptyState: document.getElementById("emptyState"),
    noMatchesState: document.getElementById("noMatchesState"),
    historyList: document.getElementById("historyList"),
    loadMoreWrap: document.getElementById("loadMoreWrap"),
    loadMoreBtn: document.getElementById("loadMoreBtn"),

    settingsEmail: document.getElementById("settingsEmail"),
    settingsName: document.getElementById("settingsName"),
    profileForm: document.getElementById("profileForm"),
    profileAlert: document.getElementById("profileAlert"),
    saveNameBtn: document.getElementById("saveNameBtn"),

    changePasswordForm: document.getElementById("changePasswordForm"),
    settingsNewPassword: document.getElementById("settingsNewPassword"),
    settingsConfirmPassword: document.getElementById("settingsConfirmPassword"),
    passwordAlert: document.getElementById("passwordAlert"),
    savePasswordBtn: document.getElementById("savePasswordBtn"),

    deleteAccountBtn: document.getElementById("deleteAccountBtn"),

    viewModal: document.getElementById("viewModal"),
    viewModalTitle: document.getElementById("viewModalTitle"),
    viewModalMeta: document.getElementById("viewModalMeta"),
    viewModalBody: document.getElementById("viewModalBody"),
    closeViewModalBtn: document.getElementById("closeViewModalBtn"),
    modalCopyBtn: document.getElementById("modalCopyBtn"),
    modalDocxBtn: document.getElementById("modalDocxBtn"),
    modalTxtBtn: document.getElementById("modalTxtBtn"),
    modalReviewDocxBtn: document.getElementById("modalReviewDocxBtn"),
    modalReviewPdfBtn: document.getElementById("modalReviewPdfBtn"),
    modalReviewTxtBtn: document.getElementById("modalReviewTxtBtn"),

    renameModal: document.getElementById("renameModal"),
    renameForm: document.getElementById("renameForm"),
    renameInput: document.getElementById("renameInput"),
    closeRenameModalBtn: document.getElementById("closeRenameModalBtn"),
    cancelRenameBtn: document.getElementById("cancelRenameBtn"),
    confirmRenameBtn: document.getElementById("confirmRenameBtn"),

    deleteCompModal: document.getElementById("deleteCompModal"),
    deleteCompMessage: document.getElementById("deleteCompMessage"),
    closeDeleteCompBtn: document.getElementById("closeDeleteCompBtn"),
    cancelDeleteCompBtn: document.getElementById("cancelDeleteCompBtn"),
    confirmDeleteCompBtn: document.getElementById("confirmDeleteCompBtn"),

    deleteAccountModal: document.getElementById("deleteAccountModal"),
    deleteAccountForm: document.getElementById("deleteAccountForm"),
    deleteConfirmInput: document.getElementById("deleteConfirmInput"),
    deleteAccountAlert: document.getElementById("deleteAccountAlert"),
    closeDeleteAccountBtn: document.getElementById("closeDeleteAccountBtn"),
    cancelDeleteAccountBtn: document.getElementById("cancelDeleteAccountBtn"),
    confirmDeleteAccountBtn: document.getElementById("confirmDeleteAccountBtn"),

    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.toast.hidden = true;
    }, 2600);
  }

  function showInlineAlert(targetEl, msg, type = "error") {
    if (!targetEl) return;
    targetEl.className = `alert alert-${type}`;
    targetEl.textContent = msg;
    targetEl.hidden = false;
  }

  function clearInlineAlert(targetEl) {
    if (!targetEl) return;
    targetEl.textContent = "";
    targetEl.hidden = true;
  }

  function formatDate(iso) {
    if (!iso) return "—";
    try {
      return new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
      }).format(new Date(iso));
    } catch {
      return String(iso).slice(0, 10);
    }
  }

  function formatComparisonPlainText(item) {
    const comp = item?.comparison_result || {};
    const papers = Array.isArray(comp.papers) ? comp.papers : [];
    const lines = [
      `PAPERLENS — ${item?.title || "RESEARCH PAPER COMPARISON"}`,
      "=".repeat(44),
      "",
    ];
    if (comp.executiveSummary) {
      lines.push("QUICK TAKEAWAY", "-".repeat(20), comp.executiveSummary, "");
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
    if (Array.isArray(comp.similarities) && comp.similarities.length > 0) {
      lines.push("KEY SIMILARITIES", "-".repeat(20));
      comp.similarities.forEach((s) => lines.push(`- ${s}`));
      lines.push("");
    }
    if (Array.isArray(comp.differences) && comp.differences.length > 0) {
      lines.push("KEY DIFFERENCES", "-".repeat(20));
      comp.differences.forEach((d) => lines.push(`- ${d}`));
      lines.push("");
    }
    if (!(comp.similarities?.length || comp.differences?.length)) {
      lines.push("SIMILARITIES AND DIFFERENCES", "-".repeat(30));
      lines.push(comp.similaritiesAndDifferences || "Not mentioned", "");
    }
    if (Array.isArray(comp.researchGaps) && comp.researchGaps.length > 0) {
      lines.push("OPEN RESEARCH GAPS", "-".repeat(20));
      comp.researchGaps.forEach((g) => lines.push(`- ${g}`));
      lines.push("");
    } else {
      lines.push("RESEARCH GAP", "-".repeat(30));
      lines.push(comp.researchGap || "Not mentioned", "");
    }
    if (Array.isArray(comp.bestFor) && comp.bestFor.length > 0) {
      lines.push("WHICH PAPER FITS BEST?", "-".repeat(24));
      comp.bestFor.forEach((b) => lines.push(`- ${b.label}: ${b.recommendation}`));
    }

    if (item?.literature_review) {
      lines.push("", "LITERATURE REVIEW", "=".repeat(24), stripMarkdown(item.literature_review));
    }
    return lines.join("\n");
  }

  function stripMarkdown(md) {
    return String(md || "")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .trim();
  }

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
      } else {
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

  async function copyText(text) {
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
      showToast("Copied to clipboard");
    } catch {
      showInlineAlert(el.dashAlert, "Could not copy automatically. Open the comparison and select the text manually.");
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

  function safeFilename(title, suffix) {
    const clean = String(title || "PaperLens")
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return `${clean || "PaperLens"}-${suffix}`;
  }

  async function exportDocx(payload, filename) {
    clearInlineAlert(el.dashAlert);
    try {
      const response = await Auth.authFetch("/api/export-docx", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "Failed to generate Word document.");
      }
      const blob = await response.blob();
      downloadBlob(blob, filename);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showInlineAlert(el.dashAlert, err.message || "Could not export .docx file.");
    }
  }

  // Modal helpers with Escape + focus restoration
  function openModal(modalEl, focusTarget) {
    state.lastFocusEl = document.activeElement;
    modalEl.hidden = false;
    document.body.style.overflow = "hidden";
    if (focusTarget) setTimeout(() => focusTarget.focus(), 20);
  }

  function closeModal(modalEl) {
    modalEl.hidden = true;
    document.body.style.overflow = "";
    if (state.lastFocusEl && typeof state.lastFocusEl.focus === "function") {
      state.lastFocusEl.focus();
    }
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    [el.viewModal, el.renameModal, el.deleteCompModal, el.deleteAccountModal].forEach((m) => {
      if (m && !m.hidden) closeModal(m);
    });
  });

  // Tabs
  function switchTab(name) {
    const isHistory = name === "history";
    el.tabHistory.classList.toggle("is-active", isHistory);
    el.tabHistory.setAttribute("aria-selected", String(isHistory));
    el.panelHistory.hidden = !isHistory;

    el.tabSettings.classList.toggle("is-active", !isHistory);
    el.tabSettings.setAttribute("aria-selected", String(!isHistory));
    el.panelSettings.hidden = isHistory;
  }

  el.tabHistory.addEventListener("click", () => switchTab("history"));
  el.tabSettings.addEventListener("click", () => switchTab("settings"));

  // Stats & Last comparison summary (via same-origin /api/comparisons)
  async function loadStatsAndLatest() {
    try {
      const res = await Auth.authFetch("/api/comparisons?sort=newest&offset=0&limit=1", {
        cache: "no-store",
      });
      if (!res.ok) {
        showInlineAlert(el.dashAlert, "Could not load your saved comparisons right now.");
        return;
      }
      const data = await res.json();
      state.totalCount = Number(data?.totalCount || 0);
      el.statTotal.textContent = String(state.totalCount);
      el.statPapers.textContent = String(data?.totalPapers || 0);

      const latest = Array.isArray(data?.items) && data.items.length > 0 ? data.items[0] : null;
      if (latest) {
        el.statLastDate.textContent = formatDate(data?.latestActivity || latest.created_at);
        el.lastCompTitle.textContent = latest.title;
        const paperNames = Array.isArray(latest.paper_names) ? latest.paper_names.join(", ") : "";
        el.lastCompMeta.textContent = `${formatDate(latest.created_at)}${paperNames ? ` • ${paperNames}` : ""}`;
        el.lastCompPreview.textContent =
          latest.comparison_result?.similaritiesAndDifferences || "Click Open to inspect the full comparison table.";
        el.lastComparisonCard.hidden = false;
        el.openLastCompBtn.onclick = () => openComparisonModal(latest);
      } else {
        el.statLastDate.textContent = "—";
        el.lastComparisonCard.hidden = true;
      }
    } catch {
      showInlineAlert(el.dashAlert, "Could not load your saved comparisons right now.");
    }
  }

  // Paginated history fetch (via same-origin /api/comparisons)
  async function loadHistory({ reset = false } = {}) {
    clearInlineAlert(el.dashAlert);
    if (reset) {
      state.offset = 0;
      state.allItems = [];
    }

    el.loadMoreBtn.disabled = true;
    el.loadMoreBtn.textContent = "Loading...";

    try {
      const qs = new URLSearchParams({
        sort: state.sort,
        offset: String(state.offset),
        limit: String(PAGE_SIZE),
      });
      const res = await Auth.authFetch(`/api/comparisons?${qs.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || "Could not load comparison history.");
      }

      const rows = Array.isArray(data?.items) ? data.items : [];
      state.allItems = reset ? rows : [...state.allItems, ...rows];
      state.totalCount = typeof data?.totalCount === "number" ? data.totalCount : state.allItems.length;
      state.offset = state.allItems.length;
      state.hasMore = state.allItems.length < state.totalCount;

      renderHistoryList();
    } catch (err) {
      showInlineAlert(el.dashAlert, Auth.friendlyAuthError(err, "Could not load comparison history."));
    } finally {
      el.loadMoreBtn.disabled = false;
      el.loadMoreBtn.textContent = "Load more";
    }
  }

  function renderHistoryList() {
    el.historyList.textContent = "";

    if (state.totalCount === 0 && state.allItems.length === 0) {
      el.emptyState.hidden = false;
      el.noMatchesState.hidden = true;
      el.loadMoreWrap.hidden = true;
      return;
    }

    el.emptyState.hidden = true;

    const q = state.searchQuery.trim().toLowerCase();
    const visible = q
      ? state.allItems.filter((item) => {
          const title = String(item.title || "").toLowerCase();
          const papers = Array.isArray(item.paper_names)
            ? item.paper_names.join(" ").toLowerCase()
            : "";
          return title.includes(q) || papers.includes(q);
        })
      : state.allItems;

    if (visible.length === 0) {
      el.noMatchesState.hidden = false;
    } else {
      el.noMatchesState.hidden = true;
    }

    visible.forEach((item) => {
      const card = document.createElement("article");
      card.className = "card history-card";

      const head = document.createElement("div");
      head.className = "history-card-head";

      const info = document.createElement("div");
      info.className = "history-card-info";

      const title = document.createElement("h3");
      title.className = "history-card-title";
      title.textContent = item.title;

      const meta = document.createElement("div");
      meta.className = "history-card-meta muted small-text";
      meta.textContent = formatDate(item.created_at);

      if (item.citation_style) {
        const badge = document.createElement("span");
        badge.className = "meta-pill";
        badge.textContent = `${item.citation_style} Review`;
        meta.append(" ", badge);
      }

      const paperTags = document.createElement("div");
      paperTags.className = "paper-tags";
      (Array.isArray(item.paper_names) ? item.paper_names : []).forEach((name) => {
        const chip = document.createElement("span");
        chip.className = "paper-chip";
        chip.textContent = name;
        paperTags.appendChild(chip);
      });

      info.append(title, meta, paperTags);
      head.appendChild(info);

      const actions = document.createElement("div");
      actions.className = "history-card-actions";

      const mkBtn = (label, cls, onClick) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `btn ${cls} btn-sm`;
        b.textContent = label;
        b.addEventListener("click", onClick);
        return b;
      };

      actions.append(
        mkBtn("Open", "btn-primary", () => openComparisonModal(item)),
        mkBtn("Rename", "btn-secondary", () => openRenameModal(item)),
        mkBtn("Copy", "btn-secondary", () => copyText(formatComparisonPlainText(item))),
        mkBtn(".docx", "btn-secondary", () =>
          exportDocx({ type: "comparison", comparison: item.comparison_result }, safeFilename(item.title, "Comparison.docx"))
        ),
        mkBtn(".txt", "btn-secondary", () => {
          downloadBlob(
            new Blob([formatComparisonPlainText(item)], { type: "text/plain;charset=utf-8" }),
            safeFilename(item.title, "Comparison.txt")
          );
          showToast("Downloaded .txt file");
        }),
        mkBtn("Delete", "btn-ghost danger-text", () => openDeleteModal(item))
      );

      card.append(head, actions);
      el.historyList.appendChild(card);
    });

    el.loadMoreWrap.hidden = !state.hasMore || Boolean(q);
  }

  // Open full viewer modal
  function openComparisonModal(item) {
    state.activeItem = item;
    el.viewModalTitle.textContent = item.title;
    const names = Array.isArray(item.paper_names) ? item.paper_names.join(" • ") : "";
    el.viewModalMeta.textContent = `${formatDate(item.created_at)}${names ? `  —  ${names}` : ""}`;

    el.modalReviewDocxBtn.hidden = !item.literature_review;
    if (el.modalReviewPdfBtn) el.modalReviewPdfBtn.hidden = !item.literature_review;
    el.modalReviewTxtBtn.hidden = !item.literature_review;

    el.viewModalBody.textContent = "";
    const comp = item.comparison_result || {};
    const papers = Array.isArray(comp.papers) ? comp.papers : [];

    // Executive summary inside modal
    if (comp.executiveSummary) {
      const execBox = document.createElement("div");
      execBox.className = "executive-summary-card modal-exec-box";
      const execLbl = document.createElement("span");
      execLbl.className = "exec-label";
      execLbl.textContent = "Quick Takeaway";
      const execP = document.createElement("p");
      execP.className = "exec-text";
      execP.textContent = comp.executiveSummary;
      execBox.append(execLbl, execP);
      el.viewModalBody.appendChild(execBox);
    }

    // Table with bullet formatting & paper title subtitles
    if (papers.length > 0) {
      const tableWrap = document.createElement("div");
      tableWrap.className = "table-scroll modal-table-wrap";
      const table = document.createElement("table");
      table.className = "comparison-table";

      const thead = document.createElement("thead");
      const hRow = document.createElement("tr");
      const corner = document.createElement("th");
      corner.className = "col-label";
      corner.scope = "col";
      corner.textContent = "Dimension";
      hRow.appendChild(corner);

      papers.forEach((p, idx) => {
        const th = document.createElement("th");
        th.scope = "col";
        const ls = document.createElement("span");
        ls.className = "th-paper-label";
        ls.textContent = p?.label || `Paper ${idx + 1}`;
        th.appendChild(ls);
        const pt = String(p?.title || "").trim();
        if (pt && !/^not mentioned\.?$/i.test(pt)) {
          const ts = document.createElement("span");
          ts.className = "th-paper-title";
          ts.textContent = pt.length > 60 ? `${pt.slice(0, 60)}…` : pt;
          th.appendChild(ts);
        }
        hRow.appendChild(th);
      });
      thead.appendChild(hRow);

      const tbody = document.createElement("tbody");
      COMPARISON_ROWS.forEach(([label, key]) => {
        const tr = document.createElement("tr");
        const rth = document.createElement("th");
        rth.className = "row-label";
        rth.scope = "row";
        rth.textContent = label;
        tr.appendChild(rth);

        papers.forEach((p) => {
          const td = document.createElement("td");
          const val = String(p?.[key] || "Not mentioned").trim() || "Not mentioned";
          if (/^not mentioned\.?$/i.test(val)) {
            td.classList.add("is-missing");
            const pill = document.createElement("span");
            pill.className = "missing-pill";
            pill.textContent = "Not mentioned";
            td.appendChild(pill);
          } else {
            const lines = val.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            if (lines.length > 1 || lines.some((l) => /^[-*•]\s+/.test(l))) {
              const ul = document.createElement("ul");
              ul.className = "cell-list";
              lines.forEach((ln) => {
                const li = document.createElement("li");
                appendInlineFormatted(li, ln.replace(/^[-*•]\s+/, ""));
                ul.appendChild(li);
              });
              td.appendChild(ul);
            } else {
              const para = document.createElement("p");
              para.className = "cell-text";
              appendInlineFormatted(para, val);
              td.appendChild(para);
            }
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });

      table.append(thead, tbody);
      tableWrap.appendChild(table);
      el.viewModalBody.appendChild(tableWrap);
    }

    // Structured Insights inside modal (with fallback for older saved rows)
    const sims = Array.isArray(comp.similarities) ? comp.similarities.filter(Boolean) : [];
    const diffs = Array.isArray(comp.differences) ? comp.differences.filter(Boolean) : [];
    const gaps = Array.isArray(comp.researchGaps) ? comp.researchGaps.filter(Boolean) : [];
    const bestFor = Array.isArray(comp.bestFor) ? comp.bestFor.filter((b) => b?.recommendation) : [];

    const appendBulletSection = (heading, items, extraClass = "") => {
      const box = document.createElement("div");
      box.className = `insight-card modal-insight-box ${extraClass}`.trim();
      const h = document.createElement("h3");
      h.className = "modal-section-heading";
      h.textContent = heading;
      const ul = document.createElement("ul");
      ul.className = "insight-list";
      items.forEach((it) => {
        const li = document.createElement("li");
        appendInlineFormatted(li, String(it));
        ul.appendChild(li);
      });
      box.append(h, ul);
      el.viewModalBody.appendChild(box);
    };

    if (sims.length > 0 || diffs.length > 0) {
      if (sims.length > 0) appendBulletSection("Key Similarities", sims, "insight-similar");
      if (diffs.length > 0) appendBulletSection("Key Differences", diffs, "insight-diff");
    } else {
      const simH = document.createElement("h3");
      simH.className = "modal-section-heading";
      simH.textContent = "Similarities and Differences";
      const simP = document.createElement("p");
      simP.className = "summary-text";
      simP.textContent = comp.similaritiesAndDifferences || "Not mentioned";
      el.viewModalBody.append(simH, simP);
    }

    if (gaps.length > 0) {
      appendBulletSection("Open Research Gaps", gaps, "insight-gap");
    } else {
      const gapH = document.createElement("h3");
      gapH.className = "modal-section-heading";
      gapH.textContent = "Research Gap";
      const gapP = document.createElement("p");
      gapP.className = "summary-text";
      gapP.textContent = comp.researchGap || "Not mentioned";
      el.viewModalBody.append(gapH, gapP);
    }

    if (bestFor.length > 0) {
      const bfH = document.createElement("h3");
      bfH.className = "modal-section-heading";
      bfH.textContent = "Which Paper Fits Best?";
      const bfGrid = document.createElement("div");
      bfGrid.className = "best-for-grid";
      bestFor.forEach((b) => {
        const itemBox = document.createElement("div");
        itemBox.className = "best-for-item";
        const tag = document.createElement("span");
        tag.className = "best-for-tag";
        tag.textContent = b.label || "Paper";
        const p = document.createElement("p");
        p.textContent = b.recommendation;
        itemBox.append(tag, p);
        bfGrid.appendChild(itemBox);
      });
      el.viewModalBody.append(bfH, bfGrid);
    }

    // Literature Review
    if (item.literature_review) {
      const revH = document.createElement("h3");
      revH.className = "modal-section-heading";
      revH.textContent = `Literature Review${item.citation_style ? ` (${item.citation_style})` : ""}`;
      el.viewModalBody.appendChild(revH);

      const prose = document.createElement("article");
      prose.className = "review-prose modal-review-prose";
      const lines = String(item.literature_review).replace(/\r\n/g, "\n").split("\n");
      let ul = null;
      let inRefs = false;
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) {
          ul = null;
          continue;
        }
        const h2m = line.match(/^#{1,2}\s+(.+)$/);
        if (h2m) {
          ul = null;
          const txt = h2m[1].replace(/\*\*/g, "").trim();
          inRefs = /^references?\b/i.test(txt);
          const h2 = document.createElement("h2");
          h2.textContent = txt;
          prose.appendChild(h2);
          continue;
        }
        const bm = line.match(/^[-*•]\s+(.+)$/);
        if (bm) {
          if (!ul) {
            ul = document.createElement("ul");
            prose.appendChild(ul);
          }
          const li = document.createElement("li");
          appendInlineFormatted(li, bm[1]);
          ul.appendChild(li);
          continue;
        }
        ul = null;
        const p = document.createElement("p");
        if (inRefs) p.className = "reference-item";
        appendInlineFormatted(p, line);
        prose.appendChild(p);
      }
      el.viewModalBody.appendChild(prose);
    }

    openModal(el.viewModal, el.closeViewModalBtn);
  }

  el.closeViewModalBtn.addEventListener("click", () => closeModal(el.viewModal));
  el.viewModal.addEventListener("click", (e) => {
    if (e.target === el.viewModal) closeModal(el.viewModal);
  });

  el.modalCopyBtn.addEventListener("click", () => {
    if (state.activeItem) copyText(formatComparisonPlainText(state.activeItem));
  });
  el.modalDocxBtn.addEventListener("click", () => {
    if (state.activeItem) {
      exportDocx(
        { type: "comparison", comparison: state.activeItem.comparison_result },
        safeFilename(state.activeItem.title, "Comparison.docx")
      );
    }
  });
  el.modalTxtBtn.addEventListener("click", () => {
    if (state.activeItem) {
      downloadBlob(
        new Blob([formatComparisonPlainText(state.activeItem)], { type: "text/plain;charset=utf-8" }),
        safeFilename(state.activeItem.title, "Comparison.txt")
      );
      showToast("Downloaded .txt file");
    }
  });
  async function exportPdf(payload, filename) {
    clearInlineAlert(el.dashAlert);
    try {
      const response = await Auth.authFetch("/api/export-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || "Failed to generate PDF document.");
      }
      const blob = await response.blob();
      downloadBlob(blob, filename);
      showToast(`Downloaded ${filename}`);
    } catch (err) {
      showInlineAlert(el.dashAlert, err.message || "Could not export .pdf file.");
    }
  }

  el.modalReviewDocxBtn.addEventListener("click", () => {
    if (state.activeItem?.literature_review) {
      exportDocx(
        {
          type: "review",
          review: state.activeItem.literature_review,
          meta: {
            citationStyle: state.activeItem.citation_style || undefined,
            paperCount: state.activeItem.paper_names?.length || undefined,
          },
        },
        safeFilename(state.activeItem.title, "Review.docx")
      );
    }
  });
  if (el.modalReviewPdfBtn) {
    el.modalReviewPdfBtn.addEventListener("click", () => {
      if (state.activeItem?.literature_review) {
        exportPdf(
          {
            type: "review",
            review: state.activeItem.literature_review,
            meta: {
              citationStyle: state.activeItem.citation_style || undefined,
              paperCount: state.activeItem.paper_names?.length || undefined,
            },
          },
          safeFilename(state.activeItem.title, "Review.pdf")
        );
      }
    });
  }
  el.modalReviewTxtBtn.addEventListener("click", () => {
    if (state.activeItem?.literature_review) {
      downloadBlob(
        new Blob([stripMarkdown(state.activeItem.literature_review)], { type: "text/plain;charset=utf-8" }),
        safeFilename(state.activeItem.title, "Review.txt")
      );
      showToast("Downloaded review .txt");
    }
  });

  // Rename flow
  function openRenameModal(item) {
    state.renameTarget = item;
    el.renameInput.value = item.title || "";
    openModal(el.renameModal, el.renameInput);
  }
  el.closeRenameModalBtn.addEventListener("click", () => closeModal(el.renameModal));
  el.cancelRenameBtn.addEventListener("click", () => closeModal(el.renameModal));
  el.renameModal.addEventListener("click", (e) => {
    if (e.target === el.renameModal) closeModal(el.renameModal);
  });

  el.renameForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.renameTarget) return;
    const newTitle = el.renameInput.value.trim();
    if (!newTitle) {
      el.renameInput.focus();
      return;
    }

    el.confirmRenameBtn.disabled = true;
    el.confirmRenameBtn.textContent = "Saving...";
    try {
      const res = await Auth.authFetch(`/api/comparisons/${encodeURIComponent(state.renameTarget.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: newTitle }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not rename comparison.");

      state.renameTarget.title = newTitle;
      closeModal(el.renameModal);
      renderHistoryList();
      await loadStatsAndLatest();
      showToast("Comparison renamed");
    } catch (err) {
      showInlineAlert(el.dashAlert, Auth.friendlyAuthError(err, "Could not rename comparison."));
    } finally {
      el.confirmRenameBtn.disabled = false;
      el.confirmRenameBtn.textContent = "Save title";
    }
  });

  // Delete comparison flow
  function openDeleteModal(item) {
    state.deleteTarget = item;
    el.deleteCompMessage.textContent = `Permanently delete "${item.title}"? This action cannot be undone.`;
    openModal(el.deleteCompModal, el.cancelDeleteCompBtn);
  }
  el.closeDeleteCompBtn.addEventListener("click", () => closeModal(el.deleteCompModal));
  el.cancelDeleteCompBtn.addEventListener("click", () => closeModal(el.deleteCompModal));
  el.deleteCompModal.addEventListener("click", (e) => {
    if (e.target === el.deleteCompModal) closeModal(el.deleteCompModal);
  });

  el.confirmDeleteCompBtn.addEventListener("click", async () => {
    if (!state.deleteTarget) return;
    el.confirmDeleteCompBtn.disabled = true;
    el.confirmDeleteCompBtn.textContent = "Deleting...";
    try {
      const id = state.deleteTarget.id;
      const res = await Auth.authFetch(`/api/comparisons/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not delete comparison.");

      state.allItems = state.allItems.filter((i) => i.id !== id);
      state.totalCount = Math.max(0, state.totalCount - 1);
      state.offset = state.allItems.length;
      closeModal(el.deleteCompModal);
      renderHistoryList();
      await loadStatsAndLatest();
      showToast("Comparison deleted");
    } catch (err) {
      showInlineAlert(el.dashAlert, Auth.friendlyAuthError(err, "Could not delete comparison."));
    } finally {
      el.confirmDeleteCompBtn.disabled = false;
      el.confirmDeleteCompBtn.textContent = "Delete";
    }
  });

  // Search & Sort & Load More
  el.historySearch.addEventListener("input", (e) => {
    state.searchQuery = e.target.value || "";
    renderHistoryList();
  });
  el.historySort.addEventListener("change", (e) => {
    state.sort = e.target.value === "oldest" ? "oldest" : "newest";
    loadHistory({ reset: true });
  });
  el.loadMoreBtn.addEventListener("click", () => loadHistory({ reset: false }));

  // Settings: Change Name
  el.profileForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearInlineAlert(el.profileAlert);
    const fullName = el.settingsName.value.trim();
    if (fullName.length < 2) {
      showInlineAlert(el.profileAlert, "Please enter a name with at least 2 characters.");
      return;
    }

    el.saveNameBtn.disabled = true;
    el.saveNameBtn.textContent = "Saving...";
    try {
      const res = await Auth.authFetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name: fullName }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not update your name.");

      state.profile = { ...(state.profile || {}), full_name: fullName };
      el.welcomeHeading.textContent = `Welcome back, ${fullName}!`;
      await Auth.renderHeaderAuth("headerAuth");
      showInlineAlert(el.profileAlert, "Name updated successfully.", "success");
    } catch (err) {
      showInlineAlert(el.profileAlert, Auth.friendlyAuthError(err, "Could not update your name."));
    } finally {
      el.saveNameBtn.disabled = false;
      el.saveNameBtn.textContent = "Save name";
    }
  });

  // Settings: Change Password
  Auth.bindPasswordStrength("settingsNewPassword", "settingsStrength", "settingsStrengthLabel");
  el.changePasswordForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearInlineAlert(el.passwordAlert);
    const pw = el.settingsNewPassword.value || "";
    const confirmPw = el.settingsConfirmPassword.value || "";
    if (pw.length < 8) {
      showInlineAlert(el.passwordAlert, "Password must be at least 8 characters long.");
      return;
    }
    if (pw !== confirmPw) {
      showInlineAlert(el.passwordAlert, "Passwords do not match.");
      return;
    }

    el.savePasswordBtn.disabled = true;
    el.savePasswordBtn.textContent = "Updating...";
    try {
      const res = await Auth.authFetch("/api/auth/update-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: pw }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not update your password.");
      el.changePasswordForm.reset();
      showInlineAlert(el.passwordAlert, "Password updated successfully.", "success");
    } catch (err) {
      showInlineAlert(el.passwordAlert, Auth.friendlyAuthError(err, "Could not update your password."));
    } finally {
      el.savePasswordBtn.disabled = false;
      el.savePasswordBtn.textContent = "Update password";
    }
  });

  // Settings: Delete Account
  el.deleteAccountBtn.addEventListener("click", () => {
    clearInlineAlert(el.deleteAccountAlert);
    el.deleteConfirmInput.value = "";
    openModal(el.deleteAccountModal, el.deleteConfirmInput);
  });
  el.closeDeleteAccountBtn.addEventListener("click", () => closeModal(el.deleteAccountModal));
  el.cancelDeleteAccountBtn.addEventListener("click", () => closeModal(el.deleteAccountModal));
  el.deleteAccountModal.addEventListener("click", (e) => {
    if (e.target === el.deleteAccountModal) closeModal(el.deleteAccountModal);
  });

  el.deleteAccountForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearInlineAlert(el.deleteAccountAlert);
    if (el.deleteConfirmInput.value.trim() !== "DELETE") {
      showInlineAlert(el.deleteAccountAlert, 'Please type "DELETE" exactly to confirm.');
      return;
    }

    el.confirmDeleteAccountBtn.disabled = true;
    el.confirmDeleteAccountBtn.textContent = "Deleting...";
    try {
      const response = await Auth.authFetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data?.error || "Could not delete your account right now.");
      }

      await Auth.signOut("/login?deleted=1");
    } catch (err) {
      showInlineAlert(el.deleteAccountAlert, err.message || "Could not delete your account.");
    } finally {
      el.confirmDeleteAccountBtn.disabled = false;
      el.confirmDeleteAccountBtn.textContent = "Delete account";
    }
  });

  // Init (protected route guard)
  async function init() {
    const configured = await Auth.isConfigured();
    if (!configured) {
      el.dashLoading.hidden = true;
      el.dashContent.hidden = false;
      showInlineAlert(
        el.dashAlert,
        "Supabase is not configured yet. Add SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to your environment variables and redeploy.",
        "warning"
      );
      return;
    }

    const { session, error: authErr } = await Auth.resolveSession(7000);
    if (authErr && !session?.user) {
      window.location.replace(`/login?next=/dashboard&auth_error=${encodeURIComponent(authErr)}`);
      return;
    }

    const user = session?.user || null;

    if (!user) {
      window.location.replace("/login?next=/dashboard");
      return;
    }

    state.user = user;
    state.profile = await Auth.fetchProfile(user);

    // Ensure Google/OAuth users or pre-trigger users always have a profiles row via same-origin API
    if (!state.profile) {
      const fallbackName = Auth.getDisplayName(user, "");
      try {
        await Auth.authFetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ full_name: fallbackName.slice(0, 120) }),
        });
      } catch {}
      state.profile = { id: user.id, full_name: fallbackName };
    }

    const displayName = Auth.getDisplayName(user, state.profile?.full_name);
    el.welcomeHeading.textContent = `Welcome back, ${displayName}!`;
    el.settingsEmail.value = user.email || "";
    el.settingsName.value = state.profile?.full_name || displayName;

    el.dashLoading.hidden = true;
    el.dashContent.hidden = false;

    await Promise.all([loadStatsAndLatest(), loadHistory({ reset: true })]);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
