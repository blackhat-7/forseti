/* Forseti public site — vanilla JS, no dependencies. Data only via data.json. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var NF = new Intl.NumberFormat();
  var PCT = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
  var PCT0 = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });
  var TIERS = ["basic", "standard", "hard"];

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  function pct(v, d) { var n = num(v); return n === null ? "—" : (d ? PCT : PCT0).format(n); }
  function int(v) { var n = num(v); return n === null ? "—" : NF.format(Math.round(n)); }
  function dur(ms) {
    var n = num(ms); if (n === null) return "—";
    if (n < 1000) return NF.format(Math.round(n)) + " ms";
    if (n < 60000) return NF.format(Math.round(n / 1000)) + "s";
    var m = Math.floor(n / 60000), s = Math.round((n % 60000) / 1000);
    return m + "m " + NF.format(s) + "s";
  }
  function money(v) {
    var n = num(v); if (n === null) return "—";
    return "$" + new Intl.NumberFormat(undefined, { style: "decimal", minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso); return isNaN(d.getTime()) ? "—" : d.toLocaleString();
  }
  function fmtDateShort(iso) {
    if (!iso) return "—";
    var d = new Date(iso); return isNaN(d.getTime()) ? "—" : d.toLocaleDateString();
  }
  function isNum(v) { return typeof v === "number" && isFinite(v); }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function bar(pctVal, cls) {
    var wrap = el("div", "bar" + (cls ? " " + cls : ""));
    var fill = el("div", "bar-fill");
    fill.style.width = "0%";
    wrap.appendChild(fill);
    requestAnimationFrame(function () {
      fill.style.width = (isNum(pctVal) ? Math.max(0, Math.min(1, pctVal)) * 100 : 0) + "%";
    });
    return wrap;
  }
  function chip(text) { return el("span", "chip", text); }
  function table(headers, rows) {
    var t = el("table", "data-table");
    var h = document.createElement("thead");
    var hr = document.createElement("tr");
    headers.forEach(function (x) { var c = document.createElement("th"); c.textContent = x; hr.appendChild(c); });
    h.appendChild(hr); t.appendChild(h);
    var b = document.createElement("tbody");
    rows.forEach(function (r) {
      var tr = document.createElement("tr");
      r.forEach(function (cell) {
        var td = document.createElement("td");
        if (typeof cell === "string" || typeof cell === "number") td.textContent = cell;
        else if (cell && cell.nodeType) td.appendChild(cell);
        else if (Array.isArray(cell)) cell.forEach(function (n) { td.appendChild(n); });
        tr.appendChild(td);
      });
      b.appendChild(tr);
    });
    t.appendChild(b);
    return t;
  }
  function emptyMsg(parent, text) {
    parent.appendChild(el("p", "empty", text));
  }
  function setText(id, text) { var e = $(id); if (e) e.textContent = text; }
  // Where a harness sub-line follows, the title's "· via Claude Code" / "· local"
  // suffix repeats it; show the bare model name there.
  function shortLabel(m) { return String(m.label || m.id || "").replace(/\s*·\s*(via Claude Code|local)$/i, ""); }

  var data = null;
  var allVersions = null;
  var compare = []; // model ids, max 4
  var selectedTask = null;
  var selectedModel = null;


  /* ---------------- Rendering ---------------- */
  function renderStats() {
    var s = (data && data.stats) || {};
    setText("stat-runs", int(s.runs));
    setText("stat-trials", int(s.trials));
    setText("stat-models", int(s.models));
    // tasks: prefer activeTasks, fall back to tasks array length
    setText("stat-tasks", int(isNum(s.activeTasks) ? s.activeTasks : (data.tasks ? data.tasks.length : null)));
    setText("generatedAt", data && data.generatedAt ? fmtDate(data.generatedAt) : "");
  }

  var activeTier = "hard";
  // Tier score: mean of per-task solved rates within the tier (matches the
  // overall score's weighting), not a pooled trial rate.
  function tierScore(m, tier) {
    var rates = (data.tasks || []).filter(function (t) { return t.tier === tier; })
      .map(function (t) { var c = (m.tasks || {})[t.id] || {}; return isNum(c.rate) ? c.rate : null; })
      .filter(isNum);
    return rates.length ? rates.reduce(function (a, b) { return a + b; }, 0) / rates.length : null;
  }
  function tierAttempts(m, tier) {
    var pt = m.perTier && m.perTier[tier];
    return pt && isNum(pt.attempted) ? pt.attempted : 0;
  }
  function tierError(m, tier) {
    var pt = m.perTier && m.perTier[tier];
    if (!pt || !isNum(pt.rate) || !pt.attempted) return 0;
    return Math.sqrt((pt.rate * (1 - pt.rate)) / pt.attempted);
  }
  function filteredModels() {
    var list = (data.models || []).slice();
    if ($("hideSynthetic") && $("hideSynthetic").checked) list = list.filter(function (m) { return !m.synthetic; });
    list = list.filter(function (m) { return tierAttempts(m, activeTier) > 0; });
    var sort = $("sortBy") ? $("sortBy").value : "score";
    var asc = function (a, b) {
      var va = isNum(a) ? a : Infinity, vb = isNum(b) ? b : Infinity;
      return va - vb;
    };
    if (sort === "fast") list.sort(function (a, b) { return asc(a.medianSolveMs, b.medianSolveMs); });
    else if (sort === "cost") list.sort(function (a, b) { return asc(a.costPerCorrect, b.costPerCorrect); });
    else if (sort === "attempts") list.sort(function (a, b) { return tierAttempts(b, activeTier) - tierAttempts(a, activeTier); });
    else list.sort(function (a, b) {
      var sa = tierScore(a, activeTier), sb = tierScore(b, activeTier);
      if (sa == null && sb == null) return 0;
      if (sa == null) return 1; if (sb == null) return -1;
      return sb - sa;
    });
    return list;
  }

  function renderVersionOverview(selectModels) {
    var host = $("versionBoards"), legacyHeading = $("legacyBoardHeading");
    if (!host || !legacyHeading) return;
    host.hidden = !allVersions;
    legacyHeading.hidden = !allVersions;
    host.innerHTML = "";
    if (!allVersions) return;
    var legacy = data;
    try {
      Object.keys(allVersions).reverse().forEach(function (version) {
        data = allVersions[version];
        var models = selectModels();
        if (!models.length) return;
        var url = new URL(location.href);
        url.searchParams.set("version", version);
        url.hash = "leaderboard";
        var heading = el("h3", null);
        var link = el("a", null, "Harness v" + version + " · " + models.length + (models.length === 1 ? " model" : " models"));
        link.href = url.href;
        heading.appendChild(link);
        host.appendChild(heading);
        var wrap = el("div", "table-wrap"), table = el("table", null), headers = el("tr", null);
        ["Model", "Solved", "Attempts"].forEach(function (name) { headers.appendChild(el("th", null, name)); });
        var head = el("thead", null); head.appendChild(headers); table.appendChild(head);
        var body = el("tbody", null);
        models.forEach(function (m) {
          var row = el("tr", null), cell = el("td", null), name = el("a", null, m.label || m.id);
          name.href = url.href;
          cell.appendChild(name); row.appendChild(cell);
          row.appendChild(el("td", null, pct(tierScore(m, activeTier))));
          row.appendChild(el("td", null, int(tierAttempts(m, activeTier))));
          body.appendChild(row);
        });
        table.appendChild(body); wrap.appendChild(table); host.appendChild(wrap);
      });
    } finally { data = legacy; }
  }

  function renderLeaderboard() {
    renderVersionOverview(filteredModels);
    var host = $("leaderboardRows"), empty = $("leaderboardEmpty");
    if (!host) return;
    host.innerHTML = "";
    var list = filteredModels();
    if (empty) empty.hidden = list.length > 0;
    if (!list.length) { if (host) host.appendChild(el("p", "empty", "No models match the current filters.")); return; }

    // Tie detection on tier score, within each other's approximate ±error.
    function tiedWith(m) {
      var s = tierScore(m, activeTier);
      if (!isNum(s)) return false;
      return list.some(function (o) {
        if (o.id === m.id) return false;
        var os = tierScore(o, activeTier);
        return isNum(os) && Math.abs(os - s) <= Math.max(tierError(m, activeTier), tierError(o, activeTier));
      });
    }
    list.forEach(function (m, idx) {
      var row = el("article", "leader-row");
      row.setAttribute("data-model-id", m.id || "");
      row.setAttribute("tabindex", "0");
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", "Open details for " + (m.label || m.id || "model"));
      row.appendChild(el("span", "rank", NF.format(idx + 1)));
      var name = el("div", "leader-name");
      var titleRow = el("div", "leader-title");
      titleRow.appendChild(el("strong", null, shortLabel(m) || "Unknown model"));
      if (tiedWith(m)) titleRow.appendChild(chip("≈ tied"));
      if (m.synthetic) titleRow.appendChild(chip("synthetic"));
      if (tierAttempts(m, activeTier) < 10) titleRow.appendChild(chip("thin evidence"));
      name.appendChild(titleRow);
      name.appendChild(el("div", "leader-sub", [m.harness, m.thinking].filter(Boolean).join(" · ") || "—"));
      row.appendChild(name);
      var score = tierScore(m, activeTier);
      var cell = el("div", "leader-score");
      cell.appendChild(bar(isNum(score) ? score : null));
      var sv = el("span", "score-value", isNum(score) ? pct(score, true) : "—");
      cell.appendChild(sv);
      // Always reserve the error slot so every bar track has the same width.
      cell.appendChild(el("span", "score-error", isNum(score) && tierError(m, activeTier) > 0 ? "± " + pct(tierError(m, activeTier), true) : ""));
      row.appendChild(cell);
      row.appendChild(el("span", "leader-num", int(tierAttempts(m, activeTier))));
      row.appendChild(el("span", "leader-num", dur(m.medianSolveMs)));
      row.appendChild(el("span", "leader-num", int(m.tokensPerCorrect)));
      row.appendChild(el("span", "leader-num", money(m.costPerCorrect)));
      host.appendChild(row);
    });
    var note = $("leaderNote");
    if (note) note.textContent = "± is an approximate standard error on this tier's attempts; ≈ tied means within each other's error. Budget/timeout counts as unsolved; auth, crash and cancellation count as not run.";
  }

  function renderTasks() {
    var host = $("taskGrid"); if (!host) return;
    host.innerHTML = "";
    var q = (($("taskSearch") && $("taskSearch").value) || "").trim().toLowerCase();
    var tier = ($("taskTier") && $("taskTier").value) || "all";
    var tasks = (data.tasks || []).filter(function (t) {
      if (tier !== "all" && t.tier !== tier) return false;
      if (q && !(String(t.title || "").toLowerCase().indexOf(q) >= 0 ||
        (t.tags || []).some(function (x) { return String(x).toLowerCase().indexOf(q) >= 0; }) ||
        String(t.id || "").toLowerCase().indexOf(q) >= 0)) return false;
      return true;
    });
    if (!tasks.length) { host.appendChild(el("p", "empty", "No tasks match.")); return; }
    tasks.forEach(function (t) {
      var card = el("article", "task-card"); card.tabIndex = 0; card.setAttribute("role", "button");
      card.setAttribute("data-task-id", t.id || "");
      var top = el("div", "task-top");
      top.appendChild(chip(t.tier || "—"));
      if (t.retired) top.appendChild(chip("retired"));
      if (t.hardest) top.appendChild(chip("hardest"));
      card.appendChild(top);
      card.appendChild(el("h3", null, t.title || t.id || "Untitled task"));
      var tags = el("div", "tags");
      (t.tags || []).forEach(function (tag) { tags.appendChild(chip(tag)); });
      if ((t.tags || []).length) card.appendChild(tags);
      card.appendChild(bar(isNum(t.solvedRate) ? t.solvedRate : null));
      card.appendChild(el("div", "task-meta", "Solved " + pct(t.solvedRate) + " · " + int(t.attempts) + " attempts"));
      var open = function () { openTaskDetail(t.id); };
      card.addEventListener("click", open);
      card.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      host.appendChild(card);
    });
  }

  function openTaskDetail(id) {
    var t = (data.tasks || []).filter(function (x) { return x.id === id; })[0];
    var panel = $("taskDetail"), body = $("taskDetailBody");
    if (!t || !panel || !body) return;
    selectedTask = id;
    body.innerHTML = "";
    var h = document.createElement("h2"); h.textContent = t.title || t.id || "Task"; body.appendChild(h);
    var meta = el("div", "detail-meta", (t.tier || "—") + " · " + int(t.attempts) + " attempts · Solved " + pct(t.solvedRate));
    body.appendChild(meta);
    if ((t.capabilities || []).length) {
      body.appendChild(el("h3", null, "Capabilities"));
      var caps = el("div", "tags");
      t.capabilities.forEach(function (c) { caps.appendChild(chip(c)); });
      body.appendChild(caps);
    }
    if ((t.dimensions || []).length) {
      body.appendChild(el("h3", null, "Dimensions"));
      body.appendChild(el("p", null, t.dimensions.join(", ")));
    }
    if (t.prompt) {
      body.appendChild(el("h3", null, "Prompt"));
      var pre = document.createElement("pre"); pre.className = "prompt"; pre.textContent = t.prompt;
      body.appendChild(pre);
    }
    if (t.graded) {
      body.appendChild(el("h3", null, "Graded"));
      body.appendChild(el("p", null, "Passed " + int(t.graded.passed) + " · Failed " + int(t.graded.failed) +
        " · Budget " + int(t.graded.budget) + " · Timeout " + int(t.graded.timeout) + " · Not-run " + int(t.graded.notRun)));
    }
    body.appendChild(el("h3", null, "Per model"));
    var rows = (data.models || []).map(function (m) {
      var cell = (m.tasks || {})[id] || {};
      return { label: m.label || m.id || "—", rate: isNum(cell.rate) ? cell.rate : null,
        solved: cell.solved, attempted: cell.attempted, checkRate: cell.checkRate, medianMs: cell.medianMs };
    }).filter(function (r) { return isNum(r.attempted) && r.attempted > 0; })
      .sort(function (a, b) {
        if (a.rate === null && b.rate === null) return 0;
        if (a.rate === null) return 1; if (b.rate === null) return -1;
        return b.rate - a.rate;
      });
    if (rows.length) {
      body.appendChild(table(["Model", "Solved", "Attempted", "Rate", "Check rate", "Median"],
        rows.map(function (r) { return [r.label, int(r.solved), int(r.attempted), pct(r.rate, true), pct(r.checkRate, true), dur(r.medianMs)]; })));
    } else {
      body.appendChild(el("p", "empty", "No counted attempts for this task yet."));
    }
    panel.hidden = false;
    if ($("taskDetailClose")) $("taskDetailClose").focus();
  }
  function closeTaskDetail() {
    var p = $("taskDetail"); if (p) p.hidden = true;
    selectedTask = null;
  }

  function renderModels() {
    var host = $("modelGrid"); if (!host) return;
    host.innerHTML = "";
    var list = (data.models || []).slice().sort(function (a, b) {
      if (a.score == null && b.score == null) return 0;
      if (a.score == null) return 1; if (b.score == null) return -1;
      return b.score - a.score;
    });
    if (!list.length) { host.appendChild(el("p", "empty", "No models yet.")); return; }
    list.forEach(function (m) {
      var card = el("article", "model-card"); card.tabIndex = 0; card.setAttribute("role", "button");
      card.setAttribute("data-model-id", m.id || "");
      card.appendChild(el("h3", null, shortLabel(m) || "Unknown model"));
      card.appendChild(el("div", "leader-sub", [m.harness, m.thinking].filter(Boolean).join(" · ") || "—"));
      // Score ring (SVG) with text fallback via aria-label; bar as backup visual.
      var ring = document.createElement("div"); ring.className = "score-ring";
      var pctVal = isNum(m.score) ? m.score : null;
      var circ = 2 * Math.PI * 34;
      ring.innerHTML = "";
      var svgNS = "http://www.w3.org/2000/svg";
      var svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 80 80"); svg.setAttribute("width", "80"); svg.setAttribute("height", "80");
      svg.setAttribute("aria-label", "Score " + (pctVal === null ? "n/a" : pct(pctVal, true)));
      function circle(r, stroke, dash, offset, cls) {
        var c = document.createElementNS(svgNS, "circle");
        c.setAttribute("cx", "40"); c.setAttribute("cy", "40"); c.setAttribute("r", String(r));
        c.setAttribute("fill", "none"); c.setAttribute("stroke", stroke); c.setAttribute("stroke-width", "8");
        if (dash) { c.setAttribute("stroke-dasharray", String(dash)); c.setAttribute("stroke-dashoffset", String(offset)); }
        c.setAttribute("transform", "rotate(-90 40 40)"); if (cls) c.setAttribute("class", cls);
        return c;
      }
      svg.appendChild(circle(34, "rgba(128,128,128,.25)", null, 0, "ring-bg"));
      svg.appendChild(circle(34, "#6ea8fe", circ, pctVal === null ? circ : circ * (1 - Math.max(0, Math.min(1, pctVal))), "ring-fg"));
      var txt = document.createElementNS(svgNS, "text");
      txt.setAttribute("x", "40"); txt.setAttribute("y", "45"); txt.setAttribute("text-anchor", "middle");
      txt.setAttribute("class", "ring-text"); txt.textContent = pctVal === null ? "—" : pct(pctVal, true);
      svg.appendChild(txt);
      ring.appendChild(svg);
      card.appendChild(ring);
      var tiers = el("div", "tier-bars");
      TIERS.forEach(function (t) {
        var pt = m.perTier && m.perTier[t];
        var cell = el("div", "tier-bar");
        cell.appendChild(el("span", "tier-name", t));
        cell.appendChild(bar(pt && isNum(pt.rate) ? pt.rate : null));
        cell.appendChild(el("span", "tier-val", pt ? pct(pt.rate) : "—"));
        tiers.appendChild(cell);
      });
      card.appendChild(tiers);
      card.appendChild(el("div", "task-meta", "Counted " + int(m.counted) + " · Median solve " + dur(m.medianSolveMs) + " · Tokens/correct " + int(m.tokensPerCorrect)));
      var open = function () { openModelDrawer(m.id); };
      card.addEventListener("click", open);
      card.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      host.appendChild(card);
    });
  }

  function openModelDrawer(id) {
    var m = (data.models || []).filter(function (x) { return x.id === id; })[0];
    var drawer = $("modelDrawer"), body = $("modelDrawerBody");
    if (!m || !drawer || !body) return;
    selectedModel = id;
    body.innerHTML = "";
    var h = document.createElement("h2"); h.textContent = m.label || m.id || "Model"; body.appendChild(h);
    body.appendChild(el("p", null, [m.provider, m.model, m.auth, m.harness, m.thinking].filter(Boolean).join(" · ") || "—"));
    body.appendChild(el("p", null, "Score " + (isNum(m.score) ? pct(m.score, true) + (isNum(m.scoreError) ? " ± " + pct(m.scoreError, true) : "") : "—") +
      " · Tries " + int(m.tries) + " · Counted " + int(m.counted) + " · Not-run " + int(m.notRun) + " · Stalled " + int(m.stalled)));
    body.appendChild(el("p", null, "Median solve " + dur(m.medianSolveMs) + " · Median wall " + dur(m.medianWallMs) +
      " · Tokens/correct " + int(m.tokensPerCorrect) + " · Cost/correct " + money(m.costPerCorrect)));
    body.appendChild(el("p", null, "First run " + fmtDate(m.firstRun) + " · Last run " + fmtDate(m.lastRun) + " · Runs " + int(m.runs)));
    body.appendChild(el("h3", null, "Per tier"));
    body.appendChild(table(["Tier", "Solved", "Attempted", "Rate"], TIERS.map(function (t) {
      var pt = m.perTier && m.perTier[t];
      return [t, pt ? int(pt.solved) : "—", pt ? int(pt.attempted) : "—", pt ? pct(pt.rate, true) : "—"];
    })));
    body.appendChild(el("h3", null, "Dimensions"));
    var dimKeys = Object.keys(m.dimensions || {});
    if (dimKeys.length) {
      body.appendChild(table(["Dimension", "Passed", "Total", "Rate"], dimKeys.map(function (k) {
        var d = m.dimensions[k] || {};
        return [k, int(d.passed), int(d.total), pct(d.rate, true)];
      })));
    } else body.appendChild(el("p", "empty", "No dimension data."));
    body.appendChild(el("h3", null, "Per task"));
    var taskIds = Object.keys(m.tasks || {});
    var rows = taskIds.map(function (tid) {
      var c = m.tasks[tid] || {};
      var t = (data.tasks || []).filter(function (x) { return x.id === tid; })[0];
      return { title: t ? (t.title || tid) : tid, rate: isNum(c.rate) ? c.rate : null,
        solved: c.solved, attempted: c.attempted, checkRate: c.checkRate, medianMs: c.medianMs };
    }).sort(function (a, b) {
      if (a.rate === null && b.rate === null) return 0;
      if (a.rate === null) return 1; if (b.rate === null) return -1;
      return b.rate - a.rate;
    });
    if (rows.length) {
      body.appendChild(table(["Task", "Solved", "Attempted", "Rate", "Check rate", "Median"],
        rows.map(function (r) { return [r.title, int(r.solved), int(r.attempted), pct(r.rate, true), pct(r.checkRate, true), dur(r.medianMs)]; })));
    } else body.appendChild(el("p", "empty", "No task data."));
    drawer.hidden = false;
    if ($("modelDrawerClose")) $("modelDrawerClose").focus();
  }
  function closeModelDrawer() {
    var d = $("modelDrawer"); if (d) d.hidden = true;
    selectedModel = null;
  }

  function renderCompare() {
    var listEl = $("compareList"), tableHost = $("compareTable"), empty = $("compareEmpty");
    if (listEl) {
      listEl.innerHTML = "";
      (data.models || []).forEach(function (m) {
        var label = document.createElement("label"); label.className = "compare-item";
        var cb = document.createElement("input");
        cb.type = "checkbox"; cb.value = m.id || ""; cb.checked = compare.indexOf(m.id) >= 0;
        cb.disabled = !cb.checked && compare.length >= 4;
        cb.addEventListener("change", function () {
          if (cb.checked) { if (compare.length < 4) compare.push(m.id); else cb.checked = false; }
          else compare = compare.filter(function (x) { return x !== m.id; });
          renderCompare();
        });
        label.appendChild(cb);
        label.appendChild(document.createTextNode(" " + (m.label || m.id || "—")));
        listEl.appendChild(label);
      });
    }
    if (!tableHost) return;
    tableHost.innerHTML = "";
    var selected = (data.models || []).filter(function (m) { return compare.indexOf(m.id) >= 0; });
    if (empty) empty.hidden = selected.length > 0;
    if (!selected.length) { if (tableHost) tableHost.appendChild(el("p", "empty", "Pick up to four models to compare.")); return; }

    var headers = ["Metric"].concat(selected.map(function (m) { return m.label || m.id || "—"; }));
    var rows = [];
    rows.push(["Score", ].concat(selected.map(function (m) {
      return isNum(m.score) ? pct(m.score, true) + (isNum(m.scoreError) ? " ± " + pct(m.scoreError, true) : "") : "—";
    })));
    TIERS.forEach(function (t) {
      rows.push(["Tier: " + t].concat(selected.map(function (m) {
        var pt = m.perTier && m.perTier[t];
        return pt ? pct(pt.rate, true) + " (" + int(pt.solved) + "/" + int(pt.attempted) + ")" : "—";
      })));
    });
    var dimNames = [];
    selected.forEach(function (m) { Object.keys(m.dimensions || {}).forEach(function (k) { if (dimNames.indexOf(k) < 0) dimNames.push(k); }); });
    dimNames.forEach(function (k) {
      rows.push(["Dimension: " + k].concat(selected.map(function (m) {
        var d = m.dimensions && m.dimensions[k];
        return d ? pct(d.rate, true) + " (" + int(d.passed) + "/" + int(d.total) + ")" : "—";
      })));
    });
    rows.push(["Median solve"].concat(selected.map(function (m) { return dur(m.medianSolveMs); })));
    rows.push(["Tokens / correct"].concat(selected.map(function (m) { return int(m.tokensPerCorrect); })));
    rows.push(["Cost / correct"].concat(selected.map(function (m) { return money(m.costPerCorrect); })));
    rows.push(["Counted"].concat(selected.map(function (m) { return int(m.counted); })));
    rows.push(["Not-run"].concat(selected.map(function (m) { return int(m.notRun); })));
    tableHost.appendChild(table(headers, rows));

    // Top tasks per model (by rate, then attempted).
    var top = el("h3", null, "Top tasks"); tableHost.appendChild(top);
    selected.forEach(function (m) {
      tableHost.appendChild(el("h4", null, m.label || m.id || "—"));
      var entries = Object.keys(m.tasks || {}).map(function (tid) {
        var c = m.tasks[tid] || {};
        var t = (data.tasks || []).filter(function (x) { return x.id === tid; })[0];
        return { title: t ? (t.title || tid) : tid, rate: isNum(c.rate) ? c.rate : null, attempted: isNum(c.attempted) ? c.attempted : 0 };
      }).filter(function (r) { return r.attempted > 0; })
        .sort(function (a, b) { return ((b.rate || -1) - (a.rate || -1)) || (b.attempted - a.attempted); })
        .slice(0, 5);
      if (entries.length) {
        tableHost.appendChild(table(["Task", "Rate", "Attempted"], entries.map(function (r) {
          return [r.title, pct(r.rate, true), int(r.attempted)];
        })));
      } else tableHost.appendChild(el("p", "empty", "No task data."));
    });
  }

  function renderRuns() {
    var body = $("runsBody"); if (!body) return;
    body.innerHTML = "";
    var runs = (data.runs || []).slice().sort(function (a, b) {
      return String(b.created || "").localeCompare(String(a.created || ""));
    });
    if (!runs.length) {
      var tr = document.createElement("tr"), td = document.createElement("td");
      td.colSpan = 6; td.textContent = "No runs yet."; tr.appendChild(td); body.appendChild(tr);
      return;
    }
    runs.forEach(function (r) {
      var tr = document.createElement("tr");
      [fmtDateShort(r.created), (r.models || []).join(", ") || "—", int(r.taskCount), int(r.trials),
       int(r.passed) + " / " + int(r.failed) + " / " + int(r.notRun), r.status || "—"].forEach(function (v) {
        var td = document.createElement("td"); td.textContent = v; tr.appendChild(td);
      });
      body.appendChild(tr);
    });
  }

  function renderAll() {
    renderStats(); renderLeaderboard(); renderTasks(); renderModels(); renderCompare(); renderRuns();
  }

  function showError(msg) {
    setText("generatedAt", msg || "Could not load data.json.");
    ["leaderboardRows", "taskGrid", "modelGrid", "compareTable"].forEach(function (id) {
      var e = $(id); if (e) emptyMsg(e, "Data could not be loaded. Please try again later.");
    });
  }

  function bind() {
    document.querySelectorAll(".nav-links a").forEach(function (a) {
      a.addEventListener("click", function () {
        document.querySelectorAll(".nav-links a").forEach(function (x) { x.classList.toggle("is-active", x === a); });
      });
    });
    document.querySelectorAll(".tier-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        activeTier = btn.getAttribute("data-tier") || "hard";
        document.querySelectorAll(".tier-tab").forEach(function (b) {
          var on = b === btn;
          b.classList.toggle("is-active", on);
          b.setAttribute("aria-selected", on ? "true" : "false");
        });
        renderLeaderboard();
        notifyScene();
      });
    });
    var sortEl = $("sortBy"); if (sortEl) sortEl.addEventListener("change", renderLeaderboard);
    var hide = $("hideSynthetic"); if (hide) hide.addEventListener("change", function () { renderLeaderboard(); notifyScene(); });
    // Keep the 3D field in step with the board, and rows openable like model cards.
    var rows = $("leaderboardRows");
    if (rows) {
      rows.addEventListener("mouseover", function (e) {
        var row = e.target.closest && e.target.closest(".leader-row");
        window.dispatchEvent(new CustomEvent("forseti:highlight", { detail: row ? row.getAttribute("data-model-id") : null }));
      });
      rows.addEventListener("mouseout", function () {
        window.dispatchEvent(new CustomEvent("forseti:highlight", { detail: null }));
      });
      rows.addEventListener("click", function (e) {
        var row = e.target.closest && e.target.closest(".leader-row");
        if (row) openModelDrawer(row.getAttribute("data-model-id"));
      });
      rows.addEventListener("keydown", function (e) {
        if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("leader-row")) {
          e.preventDefault(); openModelDrawer(e.target.getAttribute("data-model-id"));
        }
      });
    }
    window.addEventListener("forseti:select-model", function (e) { openModelDrawer(e.detail); });
    var ts = $("taskSearch"); if (ts) ts.addEventListener("input", renderTasks);
    var tt = $("taskTier"); if (tt) tt.addEventListener("change", renderTasks);
    var tc = $("taskDetailClose"); if (tc) tc.addEventListener("click", closeTaskDetail);
    var mc = $("modelDrawerClose"); if (mc) mc.addEventListener("click", closeModelDrawer);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeTaskDetail(); closeModelDrawer(); }
      if (e.key === "/" && !/^(input|textarea|select)$/i.test((document.activeElement && document.activeElement.tagName) || "")) {
        var s = $("taskSearch");
        if (s) { e.preventDefault(); s.focus(); }
      }
    });
  }

  function notifyScene() {
    window.dispatchEvent(new CustomEvent("forseti:board", {
      detail: { tier: activeTier, hideSynthetic: !!($("hideSynthetic") && $("hideSynthetic").checked) }
    }));
  }

  document.addEventListener("DOMContentLoaded", function () {
    bind();
    fetch("data.json")
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (json) {
        if (!json || typeof json !== "object") throw new Error("Invalid data");
        var versions = $("benchmarkVersion"), selected = new URLSearchParams(location.search).get("version");
        var boards = json.boards || {};
        selected = selected === "legacy" || Object.hasOwn(boards, selected) ? selected : "all";
        allVersions = selected === "all" ? boards : null;
        if (versions) {
          Object.keys(boards).forEach(function (version) {
            var option = document.createElement("option");
            option.value = version;
            option.textContent = "v" + version + " · time-based";
            versions.appendChild(option);
          });
          versions.value = selected;
          versions.addEventListener("change", function () {
            var url = new URL(location.href);
            url.searchParams.set("version", versions.value);
            location.href = url.href;
          });
        }
        data = Object.hasOwn(boards, selected) ? boards[selected] : json;
        renderAll();
        notifyScene();
      })
      .catch(function () { showError(); });
  });
})();
