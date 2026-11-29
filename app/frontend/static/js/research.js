// Compare stocks (/compare) and the stock screener (/screener).
// All numbers come from /api/compare and /api/screener (ml/analysis); model
// signals come from the existing /api/signal endpoint and are labelled as such.

function _rEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function _rPct(x, signed = true) {
  if (x === null || x === undefined) return '<span class="text-dim">n/a</span>';
  if (signed && typeof _chgHTML === "function") return _chgHTML(x);
  const cls = x > 0 ? "pos" : x < 0 ? "neg" : "";
  return `<span class="${cls}">${signed && x > 0 ? "+" : ""}${Number(x).toFixed(2)}%</span>`;
}
function _rNum(x, d = 2) {
  if (x === null || x === undefined) return '<span class="text-dim">n/a</span>';
  return Number(x).toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
}
function _rBig(x) {
  if (x === null || x === undefined) return '<span class="text-dim">n/a</span>';
  for (const [div, unit] of [[1e9, "arba"], [1e7, "crore"], [1e5, "lakh"]]) {
    if (Math.abs(x) >= div) return `Rs ${(x / div).toFixed(2)} ${unit}`;
  }
  return "Rs " + _rNum(x, 0);
}
function _rCss(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

// ------------------------------------------------------------------ compare
const _cmp = { tickers: [], period: "6M", chart: null, data: null };
const CMP_MAX = 5;

// Series colours from the design tokens. Up/down colours are left out on purpose:
// a stock's line colour must not read as "rising" or "falling".
function _cmpColors() {
  // calc and model are both purple-ish in the dark theme, so they are kept apart (1st and 4th).
  return [_rCss("--c-calc"), _rCss("--c-rule"), _rCss("--c-ink"), _rCss("--c-model"), _rCss("--c-ink-muted")];
}

function _cmpSyncUrl() {
  const u = new URL(location.href);
  if (_cmp.tickers.length) u.searchParams.set("t", _cmp.tickers.join(",")); else u.searchParams.delete("t");
  u.searchParams.set("period", _cmp.period);
  history.replaceState(null, "", u);
}

function _cmpRenderChips() {
  const colors = _cmpColors();
  document.getElementById("cmp-chips").innerHTML = _cmp.tickers.map((t, i) =>
    `<span class="cmp-chip" style="border-color:${colors[i]}"><span class="dot" style="background:${colors[i]}"></span>${_rEsc(t)}
      <button type="button" aria-label="Remove ${_rEsc(t)}" data-rm="${_rEsc(t)}">×</button></span>`).join("");
  document.querySelectorAll("#cmp-chips [data-rm]").forEach((b) => b.addEventListener("click", () => {
    _cmp.tickers = _cmp.tickers.filter((t) => t !== b.dataset.rm);
    _cmpLoad();
  }));
}

function _cmpFmt(key, v) {
  if (v === null || v === undefined) return '<span class="text-dim">n/a</span>';
  if (key === "trend") return `<span class="trend-${_rEsc(v)}">${_rEsc(v)}</span>`;
  if (key === "avg_turnover_20d") return _rBig(v);
  if (["close", "support", "resistance"].includes(key)) return "Rs " + _rNum(v);
  if (key === "rsi_14") return _rNum(v, 1);
  if (key === "relative_volume") return _rNum(v) + "x";
  if (key === "vs_sector_1m") return `${v > 0 ? "+" : v < 0 ? "\u2212" : ""}${Math.abs(Number(v)).toFixed(2)} pts`;
  if (key === "volatility_20d") return _rNum(v) + "%";
  if (["eps", "pe", "pbv"].includes(key)) return _rNum(v);
  if (key === "book_value") return "Rs " + _rNum(v);
  if (key === "cash_dividend") return _rNum(v) + "%";
  return _rPct(v);
}

function _cmpRenderChart(d) {
  const colors = _cmpColors();
  const el = document.getElementById("cmp-chart");
  if (_cmp.chart) _cmp.chart.destroy();
  if (!window.Chart) return;
  _cmp.chart = new Chart(el, {
    type: "line",
    data: {
      labels: d.chart.dates,
      datasets: d.tickers.map((t, i) => ({ label: t, data: d.chart.series[t], borderColor: colors[i],
        backgroundColor: colors[i], pointRadius: 0, borderWidth: 2, tension: 0.15 })),
    },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { labels: { color: _rCss("--text-dim") } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y.toFixed(1)} (${(c.parsed.y - 100).toFixed(1)}%)` } } },
      scales: { x: { ticks: { color: _rCss("--text-dim"), maxTicksLimit: _isPhoneR() ? 4 : 8, maxRotation: 0 }, grid: { display: false } },
                y: { ticks: { color: _rCss("--text-dim") }, grid: { color: _rCss("--border") } } },
    },
  });
  if (typeof _registerThemeRedraw === "function") _registerThemeRedraw("compare", () => _cmp.data && (_cmpRenderChips(), _cmpRenderChart(_cmp.data)));
  const n = d.chart.dates.length;
  document.getElementById("cmp-chart-note").textContent = n
    ? `Each line starts at 100 on ${d.chart.dates[0]} and runs to ${d.chart.dates[n - 1]} (${n - 1} common trading sessions).`
    : "These stocks have no trading days in common in this period.";
}

function _isPhoneR() { return window.matchMedia && window.matchMedia("(max-width: 640px)").matches; }

function _cmpRenderTable(d) {
  const head = `<thead><tr><th>Measure</th>${d.tickers.map((t) =>
    `<th class="num"><a href="/stock/${encodeURIComponent(t)}">${_rEsc(t)}</a><div class="cmp-sub">${_rEsc(d.stocks[t].sector || "")}</div></th>`).join("")}</tr></thead>`;
  const rows = d.table.map((r) => {
    const vals = d.tickers.map((t) => r.values[t]).filter((v) => typeof v === "number");
    // Where "better" is clear, each value gets a small bar placing it between the group's
    // lowest and highest, and the best and weakest are named in words, not by colour alone.
    let best = null, worst = null, lo = null, hi = null;
    if (r.better && vals.length >= 2 && new Set(vals).size > 1) {
      lo = Math.min(...vals); hi = Math.max(...vals);
      best = r.better === "high" ? hi : lo;
      worst = r.better === "high" ? lo : hi;
    }
    return `<tr><td>${_rEsc(r.label)}</td>${d.tickers.map((t) => {
      const v = r.values[t];
      if (best === null || typeof v !== "number") return `<td class="num">${_cmpFmt(r.key, v)}</td>`;
      const w = Math.round(((v - lo) / (hi - lo)) * 100);
      const tag = v === best ? `<span class="cmp-tag">Best</span>` : v === worst ? `<span class="cmp-tag worst">Weakest</span>` : "";
      return `<td class="num${v === best ? " cmp-best" : ""}"><span class="cmp-cell">${_cmpFmt(r.key, v)}
        <span class="cmp-bar" aria-hidden="true"><i style="width:${Math.max(w, 4)}%"></i></span>${tag}</span></td>`;
    }).join("")}</tr>`;
  }).join("");
  const sig = `<tr class="cmp-model"><td>Model signal <span class="basis-chip basis-model">Model</span></td>${d.tickers.map((t) =>
    `<td class="num" id="cmp-sig-${_rEsc(t)}"><span class="text-dim">…</span></td>`).join("")}</tr>`;
  document.getElementById("cmp-table").innerHTML = head + `<tbody>${rows}${sig}</tbody>`;
  document.getElementById("cmp-asof").textContent = d.as_of;
  d.tickers.forEach(async (t) => {
    const cell = document.getElementById(`cmp-sig-${t}`);
    try {
      const s = await (await fetch(`/api/signal/${encodeURIComponent(t)}`)).json();
      if (!s || !s.signal) { cell.innerHTML = '<span class="text-dim">n/a</span>'; return; }
      const cls = { Buy: "badge-buy", Sell: "badge-sell", Hold: "badge-hold" }[s.signal] || "badge-hold";
      const rel = s.reliability || {};
      cell.innerHTML = `<span class="badge-pill sm ${cls}${rel.level === "no_edge" ? " is-muted" : ""}">${_rEsc(s.signal)}</span>` +
        (rel.label ? `<div class="cmp-sub" title="${_rEsc(rel.caveat || "")}">${_rEsc(rel.label)}</div>` : "");
    } catch (e) { cell.innerHTML = '<span class="text-dim">n/a</span>'; }
  });
}

function _cmpRenderRel(d) {
  document.getElementById("cmp-rel").innerHTML = d.tickers.map((t) => {
    const r = d.relative[t] || { strengths: [], weaknesses: [] };
    const li = (a, cls) => a.length ? `<ul class="an-obs ${cls}">${a.map((x) => `<li>${_rEsc(x)}</li>`).join("")}</ul>` : '<p class="text-dim an-empty">None in this group.</p>';
    return `<div class="cmp-rel-card"><h3><a href="/stock/${encodeURIComponent(t)}">${_rEsc(t)}</a> <span class="cmp-sub">${_rEsc(d.stocks[t].name)}</span></h3>
      <h4 class="an-bull">Relative strengths</h4>${li(r.strengths, "bull")}
      <h4 class="an-bear">Relative weaknesses</h4>${li(r.weaknesses, "bear")}
      ${d.stocks[t].traded_on_market_date === false ? `<p class="text-dim an-note">Did not trade in the latest session; figures are from ${_rEsc(d.stocks[t].as_of)}.</p>` : ""}
      <a class="an-note" href="/stock/${encodeURIComponent(t)}">Full analysis report →</a></div>`;
  }).join("");
  document.getElementById("cmp-note").textContent = d.note;
}

async function _cmpLoad() {
  _cmpRenderChips();
  _cmpSyncUrl();
  const msg = document.getElementById("cmp-msg"), box = document.getElementById("cmp-result");
  if (_cmp.tickers.length < 2) {
    box.style.display = "none";
    msg.textContent = "Pick at least two stocks. Tip: try NABIL, NICA and GBIME.";
    return;
  }
  msg.innerHTML = `<span class="ui-skeleton w-60"></span>`;
  try {
    const d = await (await fetch(`/api/compare?t=${encodeURIComponent(_cmp.tickers.join(","))}&period=${_cmp.period}`)).json();
    if (d.error) { msg.textContent = d.error; box.style.display = "none"; return; }
    if (d.missing && d.missing.length) {
      _cmp.tickers = _cmp.tickers.filter((t) => !d.missing.includes(t));
      _cmpRenderChips(); _cmpSyncUrl();
    }
    msg.textContent = d.missing && d.missing.length ? `No price history for: ${d.missing.join(", ")}.` : "";
    if (d.tickers.length < 2) { box.style.display = "none"; return; }
    box.style.display = "";
    _cmp.data = d;
    _cmpRenderChart(d); _cmpRenderTable(d); _cmpRenderRel(d);
  } catch (e) {
    msg.innerHTML = `<div class="ui-error" role="alert"><strong>The comparison couldn't load</strong>Check your connection, then change the period or reload to try again.</div>`;
  }
}

async function initCompare() {
  const params = new URLSearchParams(location.search);
  _cmp.tickers = (params.get("t") || "").split(",").map((t) => t.trim().toUpperCase()).filter(Boolean).slice(0, CMP_MAX);
  const p = params.get("period");
  if (["1M", "3M", "6M", "1Y"].includes(p)) _cmp.period = p;
  document.querySelectorAll("#cmp-period button").forEach((b) => {
    b.classList.toggle("active", b.dataset.p === _cmp.period);
    b.setAttribute("aria-pressed", b.dataset.p === _cmp.period ? "true" : "false");
    b.addEventListener("click", () => {
      _cmp.period = b.dataset.p;
      document.querySelectorAll("#cmp-period button").forEach((x) => { x.classList.toggle("active", x === b); x.setAttribute("aria-pressed", x === b ? "true" : "false"); });
      _cmpLoad();
    });
  });
  document.getElementById("cmp-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("cmp-input");
    const t = inp.value.trim().split(/\s|—|-/)[0].toUpperCase();
    inp.value = "";
    if (!t || _cmp.tickers.includes(t)) return;
    if (_cmp.tickers.length >= CMP_MAX) { document.getElementById("cmp-msg").textContent = `Up to ${CMP_MAX} stocks at a time.`; return; }
    _cmp.tickers.push(t);
    _cmpLoad();
  });
  try {
    const list = await (await fetch("/api/tickers")).json();
    document.getElementById("cmp-tickers").innerHTML = list.map((o) => `<option value="${_rEsc(o.t)}">${_rEsc(o.n)}</option>`).join("");
  } catch (e) { /* the input still accepts typed symbols */ }
  _cmpLoad();
}

// ------------------------------------------------------------------ screener
const _scr = { preset: "", sort: null, order: null, presets: {}, selected: new Set(), timer: null, seq: 0 };

// Number of filters set (the preset counts as one), shown on the phone "Filters" button.
function _scrCountFilters() {
  const form = document.getElementById("scr-form");
  if (!form) return;
  let n = _scr.preset ? 1 : 0;
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === "checkbox" ? el.checked : el.value !== "") n += 1;
  }
  const badge = document.getElementById("scr-count");
  if (badge) badge.textContent = n ? String(n) : "";
}

function _scrReset(alsoPreset) {
  const form = document.getElementById("scr-form");
  form.reset();
  if (alsoPreset) {
    _scr.preset = ""; _scr.sort = null; _scr.order = null;
    document.querySelectorAll("#scr-presets .scr-chip").forEach((x) => x.classList.toggle("active", x.dataset.preset === ""));
    const rule = document.getElementById("scr-rule");
    if (rule) rule.textContent = "Showing every stock that matches the filters.";
  }
  _scrLoad();
}

// Phones and tablets: the filters open as a bottom sheet over the results.
function _scrSheet() {
  const sheet = document.getElementById("scr-filters");
  const back = document.getElementById("scr-backdrop");
  const openBtn = document.getElementById("scr-open-filters");
  if (!sheet || !openBtn) return;
  const mq = window.matchMedia("(max-width: 1099.98px)");
  const setModal = () => {
    if (mq.matches) { sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); }
    else { sheet.removeAttribute("role"); sheet.removeAttribute("aria-modal"); close(); }
  };
  const open = () => {
    sheet.classList.add("open"); back.classList.add("open"); document.body.classList.add("sheet-open");
    openBtn.setAttribute("aria-expanded", "true");
    const first = sheet.querySelector("select, input, button");
    if (first) setTimeout(() => first.focus(), 60);
  };
  function close() {
    if (!sheet.classList.contains("open")) return;
    sheet.classList.remove("open"); back.classList.remove("open"); document.body.classList.remove("sheet-open");
    openBtn.setAttribute("aria-expanded", "false");
    openBtn.focus();
  }
  openBtn.addEventListener("click", open);
  back.addEventListener("click", close);
  document.getElementById("scr-sheet-done").addEventListener("click", close);
  document.getElementById("scr-sheet-reset").addEventListener("click", () => _scrReset(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sheet.classList.contains("open")) close(); });
  if (mq.addEventListener) mq.addEventListener("change", setModal);
  setModal();
}
const SCR_COLS = [
  ["ticker", "Stock"], ["sector", "Sector"], ["close", "Close", "num"], ["change_pct", "Day", "num"],
  ["ret_1m", "1M", "num"], ["ret_3m", "3M", "num"], ["avg_turnover_20d", "Avg turnover", "num"],
  ["relative_volume", "Vol vs avg", "num"], ["rsi_14", "RSI", "num"], ["pe", "P/E", "num"], ["trend", "Trend"],
];
const SCR_EXTRA = {
  near_support: ["support_pct", "To support", "num"], near_resistance: ["resistance_pct", "To resistance", "num"],
  outperform_sector: ["vs_sector_1m", "1M vs sector", "num"], underperform_sector: ["vs_sector_1m", "1M vs sector", "num"],
  near_high: ["from_high_pct", "From 1Y high", "num"], near_low: ["from_low_pct", "From 1Y low", "num"],
};

function _scrCell(key, r) {
  const v = r[key];
  if (key === "ticker") return `<a href="/stock/${encodeURIComponent(v)}"><strong>${_rEsc(v)}</strong></a><div class="cmp-sub scr-name" title="${_rEsc(r.name)}">${_rEsc(r.name)}</div>`;
  if (key === "sector") return `<span class="text-dim">${_rEsc(v || "")}</span>`;
  if (key === "trend") return `<span class="trend-${_rEsc(v)}">${_rEsc(v)}</span>`;
  if (key === "close") return _rNum(v);
  if (key === "avg_turnover_20d") return _rBig(v);
  if (key === "relative_volume") return v == null ? '<span class="text-dim">n/a</span>' : _rNum(v, 1) + "x";
  if (key === "rsi_14") return _rNum(v, 1);
  if (key === "pe" || key === "pbv") return v == null ? '<span class="text-dim">n/a</span>' : _rNum(v, 1);
  if (key === "vs_sector_1m") return v == null ? "n/a" : `<span class="${v > 0 ? "pos" : "neg"}">${v > 0 ? "+" : ""}${Number(v).toFixed(2)} pts</span>`;
  return _rPct(v);
}

function _scrQuery() {
  const f = new FormData(document.getElementById("scr-form"));
  const q = new URLSearchParams();
  for (const [k, v] of f.entries()) if (v !== "") q.set(k, v);
  if (_scr.preset) q.set("preset", _scr.preset);
  if (_scr.sort) { q.set("sort", _scr.sort); q.set("order", _scr.order); }
  return q;
}

function _scrUpdateCompare() {
  const a = document.getElementById("scr-compare");
  const n = _scr.selected.size;
  a.style.display = n >= 2 ? "" : "none";
  a.textContent = `Compare selected (${n})`;
  a.href = "/compare?t=" + encodeURIComponent([..._scr.selected].join(","));
}

async function _scrLoad() {
  const table = document.getElementById("scr-table"), meta = document.getElementById("scr-meta");
  const q = _scrQuery();
  history.replaceState(null, "", "?" + q.toString());
  _scrCountFilters();
  table.setAttribute("aria-busy", "true");
  table.innerHTML = `<tbody>${'<tr class="row-skel"><td colspan="12"><span class="ui-skeleton"></span></td></tr>'.repeat(6)}</tbody>`;
  const my = ++_scr.seq;
  let d;
  try {
    const r = await fetch("/api/screener?" + q.toString());
    d = await r.json();
  } catch (e) {
    if (my !== _scr.seq) return;
    table.removeAttribute("aria-busy");
    table.innerHTML = `<tbody><tr><td><div class="ui-error" role="alert"><strong>The screener couldn't load</strong>Check your connection. <button type="button" class="btn-link-sm" data-retry>Try again</button></div></td></tr></tbody>`;
    table.querySelector("[data-retry]").addEventListener("click", _scrLoad);
    meta.textContent = "";
    return;
  }
  if (my !== _scr.seq) return;   // a newer request has started
  table.removeAttribute("aria-busy");
  if (d.error) { table.innerHTML = `<tbody><tr><td><div class="ui-error" role="alert"><strong>These filters can't be used</strong>${_rEsc(d.error)}</div></td></tr></tbody>`; return; }
  const cols = [...SCR_COLS];
  if (SCR_EXTRA[_scr.preset]) cols.splice(2, 0, SCR_EXTRA[_scr.preset]);
  const head = `<thead><tr><th class="scr-sel"><span class="visually-hidden">Select</span></th>${cols.map(([k, label, cls]) => {
    const active = d.sort === k;
    return `<th class="${cls || ""} scr-sort${active ? " active" : ""}" data-sort="${k}"
      aria-sort="${active ? (d.descending ? "descending" : "ascending") : "none"}"><button type="button" class="th-sort">${_rEsc(label)}${active ? (d.descending ? " ▾" : " ▴") : ""}</button></th>`;
  }).join("")}</tr></thead>`;
  const body = d.rows.length ? d.rows.map((r) => `<tr><td class="scr-sel"><input type="checkbox" data-t="${_rEsc(r.ticker)}"
      ${_scr.selected.has(r.ticker) ? "checked" : ""} aria-label="Select ${_rEsc(r.ticker)} to compare"></td>
      ${cols.map(([k, , cls]) => `<td class="${cls || ""}">${_scrCell(k, r)}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="${cols.length + 1}"><div class="ui-empty"><p>No stocks match these filters today.</p>
        <button type="button" class="btn-ghost-sm" data-clear-filters>Clear filters</button></div></td></tr>`;
  table.innerHTML = head + `<tbody>${body}</tbody>`;
  const clr = table.querySelector("[data-clear-filters]");
  if (clr) clr.addEventListener("click", () => _scrReset(true));
  document.getElementById("scr-title").textContent =
    `${(_scr.presets[_scr.preset] || {}).label || "All stocks"}: ${d.count} match${d.count === 1 ? "" : "es"}`;
  const asof = document.getElementById("scr-asof");
  if (asof) asof.textContent = d.as_of ? `Last session · ${d.as_of}` : "";
  const done = document.getElementById("scr-sheet-done");
  if (done) done.textContent = `Show ${d.count} result${d.count === 1 ? "" : "s"}`;
  meta.innerHTML = `Data as of ${_rEsc(d.as_of)}. Filters applied: ${d.applied.map((a) => _rEsc(a.replace(/\.$/, ""))).join(" · ") || "none"}.` +
    (d.count > d.rows.length ? ` Showing the first ${d.rows.length}.` : "") + ` <strong>${_rEsc(d.note)}</strong> Tick up to 5 rows to compare them.`;
  table.querySelectorAll("th.scr-sort").forEach((th) => {
    th.querySelector("button").addEventListener("click", () => {
      if (_scr.sort === th.dataset.sort) _scr.order = _scr.order === "desc" ? "asc" : "desc";
      else { _scr.sort = th.dataset.sort; _scr.order = th.dataset.sort === "ticker" ? "asc" : "desc"; }
      _scrLoad();
    });
  });
  table.querySelectorAll("input[data-t]").forEach((cb) => cb.addEventListener("change", () => {
    if (cb.checked) {
      if (_scr.selected.size >= CMP_MAX) { cb.checked = false; return; }
      _scr.selected.add(cb.dataset.t);
    } else _scr.selected.delete(cb.dataset.t);
    _scrUpdateCompare();
  }));
}

function initScreener() {
  document.querySelectorAll("#scr-presets .scr-chip").forEach((b) => {
    _scr.presets[b.dataset.preset] = { label: b.textContent.trim(), rule: b.title };
  });
  const params = new URLSearchParams(location.search);
  const form = document.getElementById("scr-form");
  for (const [k, v] of params.entries()) {
    const el = form.elements[k];
    if (!el) continue;
    if (el.type === "checkbox") el.checked = v === "1"; else el.value = v;
  }
  if (params.get("preset") in _scr.presets) _scr.preset = params.get("preset");
  if (params.get("sort")) { _scr.sort = params.get("sort"); _scr.order = params.get("order") || "desc"; }
  const setRule = () => {
    const p = _scr.presets[_scr.preset];
    const el = document.getElementById("scr-rule");
    if (_scr.preset && p) el.innerHTML = `<b>${_rEsc(p.label)}:</b> ${_rEsc(p.rule)}`;
    else el.textContent = "Showing every stock that matches the filters.";
  };
  document.querySelectorAll("#scr-presets .scr-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.preset === _scr.preset);
    b.addEventListener("click", () => {
      _scr.preset = b.dataset.preset; _scr.sort = null; _scr.order = null;
      document.querySelectorAll("#scr-presets .scr-chip").forEach((x) => x.classList.toggle("active", x === b));
      setRule(); _scrLoad();
    });
  });
  form.addEventListener("input", () => { clearTimeout(_scr.timer); _scr.timer = setTimeout(_scrLoad, 350); });
  form.addEventListener("submit", (e) => e.preventDefault());
  const reset = document.getElementById("scr-reset");
  if (reset) reset.addEventListener("click", () => _scrReset(true));
  _scrSheet();
  setRule();
  _scrLoad();
}
