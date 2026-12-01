// Shared Chart.js helpers for the NEPSE Intelligence dashboard.
// Chart colors are read live from the page's CSS custom properties (see
// :root / :root[data-theme="dark"] / the prefers-color-scheme block in
// tokens.css) so charts stay readable across the light/dark/system toggle.

function _computeChartColors() {
  const cs = getComputedStyle(document.documentElement);
  const get = (name, fallback) => {
    const v = cs.getPropertyValue(name);
    return v && v.trim() ? v.trim() : fallback;
  };
  // Fallbacks are the light-theme design tokens (tokens.css), used only if a variable is missing.
  const red = get("--red", "#C23A28");
  return {
    accent: get("--accent", "#3D47B8"),
    green: get("--green", "#0B7A55"),
    red: red,
    redFillTransparent: _hexToRgba(red, 0.15),
    amber: get("--amber", "#8C5A00"),
    grid: get("--border", "#DCE2E6"),
    text: get("--text-dim", "#56636E"),
    bg: get("--card-bg", "#FFFFFF"),
  };
}

function _rgbTriplet(hex) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(String(hex || "").trim());
  return m ? [m[1], m[2], m[3]].map(h => parseInt(h, 16)).join(",") : "61,71,184";
}

function _hexToRgba(hex, alpha) {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return `rgba(239,68,68,${alpha})`; // fallback: --red default
  const [r, g, b] = [m[1], m[2], m[3]].map(h => parseInt(h, 16));
  return `rgba(${r},${g},${b},${alpha})`;
}

function _isDarkTheme() {
  const t = _currentTheme();
  if (t === "dark") return true;
  if (t === "light") return false;
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

// Mutated in place (never reassigned) so every chart config/plugin that
// closed over this object picks up new colors automatically on theme change.
const CHART_COLORS = _computeChartColors();

function _applyChartTheme() {
  Object.assign(CHART_COLORS, _computeChartColors());
  Chart.defaults.color = CHART_COLORS.text;
  Chart.defaults.borderColor = CHART_COLORS.grid;
}

_applyChartTheme();
Chart.defaults.font.family = "'IBM Plex Sans', system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// --- Theme toggle (Light / Dark / System) ---------------------------------
// Baked-in Chart.js dataset colors (borderColor/backgroundColor strings)
// don't update themselves when CHART_COLORS changes -- only a fresh
// new Chart(...) picks up the new values. So each render*Chart function
// below registers a "redraw with current data" closure here, and switching
// themes replays whichever charts are currently on the page.
// Phone-width check used to thin out axis labels so they stop overlapping.
function _shortDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return iso;
  return ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m[2] - 1] + " " + m[1].slice(2);
}
function _isPhone() { return window.matchMedia("(max-width: 640px)").matches; }
// Crossing the phone/desktop breakpoint (rotating a phone, resizing a window)
// rebuilds the charts so tick density and legend placement match the new width.
try {
  window.matchMedia("(max-width: 640px)").addEventListener("change", () => {
    try { _redrawForTheme(); } catch (e) {}
    try { _renderForecastChart(); } catch (e) {}
  });
} catch (e) {}

const _themeRedraws = {};
function _registerThemeRedraw(key, fn) { _themeRedraws[key] = fn; }

function _currentTheme() {
  try { return localStorage.getItem("nepse-theme") || "system"; } catch (e) { return "system"; }
}

function _updateThemeToggleUI(theme) {
  const wrap = document.getElementById("theme-toggle");
  if (!wrap) return;
  wrap.querySelectorAll("button").forEach(b => {
    b.classList.toggle("active", b.dataset.themeChoice === theme);
  });
}

function _redrawForTheme() {
  _applyChartTheme();
  Object.values(_themeRedraws).forEach(fn => {
    try { fn(); } catch (e) { console.error("Theme redraw failed", e); }
  });
}

function setTheme(theme) {
  try { localStorage.setItem("nepse-theme", theme); } catch (e) { /* private mode, etc. */ }
  document.documentElement.setAttribute("data-theme", theme);
  _updateThemeToggleUI(theme);
  _redrawForTheme();
}

function wireThemeToggle() {
  const wrap = document.getElementById("theme-toggle");
  if (!wrap) return;
  _updateThemeToggleUI(_currentTheme());
  wrap.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => setTheme(btn.dataset.themeChoice));
  });
  // "System" stays live-synced to the OS setting while the tab is open.
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => { if (_currentTheme() === "system") _redrawForTheme(); };
    if (mq.addEventListener) mq.addEventListener("change", handler);
    else if (mq.addListener) mq.addListener(handler); // older Safari
  }
}

wireThemeToggle();

let _backtestChartInstance = null;

function renderBacktestChart(canvasId, rows) {
  const ctx = document.getElementById(canvasId);
  if (!ctx || !rows || !rows.length) return;

  if (_backtestChartInstance) {
    _backtestChartInstance.destroy();
  }
  _backtestChartInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: rows.map(r => r.sector),
      datasets: [
        {
          label: "Model rule",
          data: rows.map(r => r.ml_return_pct),
          backgroundColor: CHART_COLORS.accent,
          borderRadius: 2,
        },
        {
          label: "Buy and hold",
          data: rows.map(r => r.bnh_return_pct),
          backgroundColor: CHART_COLORS.text,
          borderRadius: 2,
        },
      ],
    },
    options: {
      // Horizontal bars: sector names stay readable on phones instead of being rotated.
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      animation: window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? false : undefined,
      plugins: {
        legend: { position: "top", align: "start" },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.x > 0 ? "+" : ""}${c.parsed.x}%` } },
      },
      scales: {
        x: { title: { display: true, text: "Return over the test window (%)" }, grid: { color: CHART_COLORS.grid } },
        y: { grid: { display: false }, ticks: { autoSkip: false, font: { size: _isPhone() ? 11 : 12 } } },
      },
    },
  });
  _registerThemeRedraw("backtest", () => renderBacktestChart(canvasId, rows));
}




// ShareHub-style crosshair: a dashed vertical + horizontal line through the
// hovered point, plus a small value badge on the y-axis. Chart.js has no
// built-in crosshair, so this is a small custom plugin rather than pulling
// in an extra dependency.
const _pointY = (p) => (p !== null && typeof p === "object" ? p.y : p);

const crosshairPlugin = {
  id: "crosshair",
  afterDraw(chart) {
    const active = chart.getActiveElements();
    if (!active || !active.length) return;
    const { ctx, chartArea } = chart;
    const point = active[0].element;
    const x = point.x;
    const y = point.y;

    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = CHART_COLORS.text;
    ctx.lineWidth = 1;

    // vertical line
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();

    // horizontal line
    ctx.beginPath();
    ctx.moveTo(chartArea.left, y);
    ctx.lineTo(chartArea.right, y);
    ctx.stroke();
    ctx.restore();

    // y-axis value badge
    const yScale = chart.scales.y;
    if (yScale) {
      const value = yScale.getValueForPixel(y);
      const label = Number.isFinite(value) ? value.toFixed(2) : "";
      ctx.save();
      ctx.setLineDash([]);
      const isDown = point.$context && point.$context.dataIndex > 0 &&
        _pointY(chart.data.datasets[0].data[point.$context.dataIndex]) <
        _pointY(chart.data.datasets[0].data[point.$context.dataIndex - 1]);
      ctx.fillStyle = isDown ? CHART_COLORS.red : CHART_COLORS.green;
      const textWidth = ctx.measureText(label).width + 12;
      ctx.fillRect(chartArea.right, y - 9, textWidth, 18);
      ctx.fillStyle = "#fff";
      ctx.font = "11px -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText(label, chartArea.right + 6, y);
      ctx.restore();
    }
  },
};




function setSignalBadge(signalData) {
  const badge = document.getElementById("signal-badge");
  const conf = document.getElementById("signal-confidence");
  if (!badge) return;

  if (!signalData || signalData.error) {
    badge.innerHTML = `<span class="text-dim">Unavailable</span>`;
    if (conf) conf.textContent = signalData && signalData.error ? signalData.error : "";
    return;
  }

  const cls = { Buy: "badge-buy", Sell: "badge-sell", Hold: "badge-hold" }[signalData.signal] || "badge-hold";
  const rel = signalData.reliability || null;
  const level = rel ? rel.level : "unknown";
  // A Hold from a model that says Hold almost every day is not a real call, so it is shown muted.
  const muted = level === "no_edge" ? " is-muted" : "";
  badge.innerHTML = `<span class="badge-pill ${cls}${muted}">${_escapeHTML(signalData.signal)}</span>` +
    (rel ? ` <span class="rel-chip lvl-${_escapeHTML(level)}" title="${_escapeHTML(rel.caveat)}">${_escapeHTML(rel.label)}</span>` : "");
  if (conf) {
    const p = signalData.probabilities || {};
    const probs = ["Sell", "Hold", "Buy"].filter(k => k in p).map(k => `${k} ${(p[k] * 100).toFixed(0)}%`).join(" · ");
    conf.innerHTML =
      (probs ? `<div>Model probabilities: ${_escapeHTML(probs)}</div>` : "") +
      (rel ? `<div class="rel-text lvl-${_escapeHTML(level)}"><strong>${_escapeHTML(rel.headline)}</strong> ${_escapeHTML(rel.caveat)}</div>` : "");
  }
}

async function loadStockDetail(ticker) {
  // Daily candles and volume (stock.js, TradingView Lightweight Charts)
  if (typeof initStockChart === "function") initStockChart(ticker);

  try {
    const sigResp = await fetch(`/api/signal/${ticker}`);
    const sigData = await sigResp.json();
    setSignalBadge(sigData);
    // The analysis report (analysis.js) shows the same signal in its model section.
    document.dispatchEvent(new CustomEvent("signal:loaded", { detail: sigData }));
  } catch (e) {
    console.error("Failed to load signal", e);
    setSignalBadge(null);
    document.dispatchEvent(new CustomEvent("signal:loaded", { detail: null }));
  }
}

// --- Live market panel ------------------------------------------------------
// Polls /api/live, which is served from a short server-side cache. NEPSE is
// never contacted per page load. The panel is display-only: these intraday
// values are intentionally kept out of the model signals, which run on
// completed daily candles.

const LIVE_POLL_MS = 60000;

function _liveBreadth(b) {
  if (!b) return "";
  const adv = +b.advancing || 0, dec = +b.declining || 0, unc = +b.unchanged || 0;
  const total = b.total != null ? +b.total : adv + dec + unc;
  const sum = adv + dec + unc;
  const C = 2 * Math.PI * 44;
  let off = 0;
  const seg = (n, cls) => {
    if (!sum || !n) return "";
    const len = (n / sum) * C;
    const out = `<circle class="${cls}" cx="50" cy="50" r="44" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"></circle>`;
    off += len;
    return out;
  };
  // Each row opens a pop-up listing the scrips behind its number.
  const pill = (cls, bucket, n, label) =>
    `<button type="button" class="breadth-pill ${cls}" data-bucket="${bucket}" title="Show the ${label.toLowerCase()} stocks">
       <span class="dot" aria-hidden="true"></span>${label}<span class="n">${n}</span><span class="chev" aria-hidden="true">›</span></button>`;
  return `<div class="breadth-wrap">
    <div class="breadth-donut" role="img" aria-label="${adv} advancing, ${dec} declining, ${unc} unchanged">
      <svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="44"></circle>${seg(adv, "seg-adv")}${seg(dec, "seg-dec")}${seg(unc, "seg-unc")}</svg>
      <div class="breadth-total"><b>${total}</b><span>stocks</span></div>
    </div>
    <div class="breadth-legend">
      ${pill("adv", "advancing", adv, "Advancing")}
      ${pill("dec", "declining", dec, "Declining")}
      ${pill("unc", "unchanged", unc, "Unchanged")}
    </div>
  </div>
  ${adv && dec ? `<div class="breadth-ratio">Advance–decline ratio <b>${(adv / dec).toFixed(2)}</b>
    <span class="basis-chip basis-calculated" title="Advancing divided by declining, from the counts above">Calculated</span>
    <span>${adv >= dec ? `${(adv / dec).toFixed(1)} rose for every one that fell` : `${(dec / adv).toFixed(1)} fell for every one that rose`}</span></div>` : ""}
  <p class="breadth-hint">Select a group to list its stocks.</p>`;
}

// Signed change with an arrow, so direction never depends on colour alone.
// Same markup as the ui.change() Jinja macro.
function _chgHTML(pct, pts) {
  if (pct == null || isNaN(pct)) return `<span class="chg chg-flat">—</span>`;
  pct = Number(pct);
  const k = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
  const sign = pct > 0 ? "+" : pct < 0 ? "−" : "";
  const arrow = k === "up" ? `<span class="arrow" aria-hidden="true">▲</span>`
    : k === "down" ? `<span class="arrow" aria-hidden="true">▼</span>` : "";
  const head = pts == null || isNaN(pts) ? "" : `${sign}${_px(Math.abs(Number(pts)))} (`;
  const tail = head ? ")" : "";
  const word = k === "up" ? "up" : k === "down" ? "down" : "unchanged";
  return `<span class="chg chg-${k}">${arrow}${head}${sign}${Math.abs(pct).toFixed(2)}%${tail}<span class="visually-hidden"> ${word}</span></span>`;
}

// --- Breadth pop-up (Advancing / Declining / Unchanged lists) ----------------
const BREADTH_PAGE_SIZE = 10;
const _breadthState = { bucket: null, rows: [], page: 1 };
const _BREADTH_TITLES = { advancing: "Advancing", declining: "Declining", unchanged: "Unchanged" };

// NEPSE-style short units: K = thousand, L = lakh, Cr = crore.
function _shortNum(v) {
  if (v == null || isNaN(v)) return "—";
  const a = Math.abs(v);
  const f = (x) => String(+x.toFixed(2));
  if (a >= 1e7) return `${f(v / 1e7)} Cr`;
  if (a >= 1e5) return `${f(v / 1e5)} L`;
  if (a >= 1e3) return `${f(v / 1e3)} K`;
  return f(v);
}
const _px = (v) => (v == null || isNaN(v) ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));

function _breadthPageWindow(page, pages, around = 2) {
  const out = [];
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= around) out.push(n);
    else if (out[out.length - 1] !== null) out.push(null);
  }
  return out;
}

function _renderBreadthModal() {
  const { bucket, rows, page } = _breadthState;
  const body = document.getElementById("breadth-modal-body");
  const pager = document.getElementById("breadth-modal-pager");
  if (!body || !pager) return;
  const pages = Math.max(1, Math.ceil(rows.length / BREADTH_PAGE_SIZE));
  const slice = rows.slice((page - 1) * BREADTH_PAGE_SIZE, page * BREADTH_PAGE_SIZE);

  if (!rows.length) {
    body.innerHTML = `<p class="text-dim mb-0">No ${bucket} scrips to show right now.</p>`;
    pager.innerHTML = "";
    return;
  }
  body.innerHTML = `<table class="data-table breadth-table">
    <thead><tr>
      <th>Symbol</th><th>LTP</th><th>CH</th><th>CH %</th><th>Open</th><th>High</th>
      <th>Low</th><th>Vol.</th><th>Turnover</th><th>Pr. Close</th>
    </tr></thead>
    <tbody>${slice.map(r => {
      const cp = r.change_pct;
      const cls = cp == null || cp === 0 ? "" : cp > 0 ? "pos" : "neg";
      const sign = cp > 0 ? "+" : "";
      const ch = r.change == null ? "—" : `${r.change > 0 ? "+" : ""}${_px(r.change)}`;
      const title = r.name ? ` title="${String(r.name).replace(/"/g, "&quot;")}"` : "";
      return `<tr>
        <td${title}><a href="/stock/${encodeURIComponent(r.ticker)}">${r.ticker}</a></td>
        <td>${_px(r.ltp)}</td>
        <td class="${cls}">${ch}</td>
        <td class="${cls}">${cp == null ? "—" : `${sign}${cp}%`}</td>
        <td>${_px(r.open)}</td><td>${_px(r.high)}</td><td>${_px(r.low)}</td>
        <td>${_shortNum(r.volume)}</td><td>${_shortNum(r.turnover)}</td>
        <td>${_px(r.prev_close)}</td>
      </tr>`;
    }).join("")}</tbody>
  </table>`;

  const link = (label, n, disabled) => disabled
    ? `<span class="disabled">${label}</span>`
    : `<a href="#" data-page="${n}">${label}</a>`;
  pager.innerHTML = pages <= 1 ? "" :
    link("‹ Previous", page - 1, page <= 1) +
    _breadthPageWindow(page, pages).map(n =>
      n === null ? `<span class="gap">…</span>`
        : n === page ? `<span class="current">${n}</span>`
        : `<a href="#" data-page="${n}">${n}</a>`).join("") +
    link("Next ›", page + 1, page >= pages);
}

async function openBreadthModal(bucket) {
  const modalEl = document.getElementById("breadth-modal");
  if (!modalEl || !window.bootstrap) return;
  _breadthState.bucket = bucket;
  _breadthState.rows = [];
  _breadthState.page = 1;
  document.getElementById("breadth-modal-title").textContent = _BREADTH_TITLES[bucket] || bucket;
  document.getElementById("breadth-modal-body").innerHTML = `<p class="text-dim mb-0">Loading…</p>`;
  document.getElementById("breadth-modal-pager").innerHTML = "";
  bootstrap.Modal.getOrCreateInstance(modalEl).show();
  try {
    const res = await fetch(`/api/live/breadth/${encodeURIComponent(bucket)}`);
    const data = await res.json();
    if (!data.available) {
      document.getElementById("breadth-modal-body").innerHTML =
        `<p class="text-dim mb-0">${data.reason || "Live data is unavailable right now."}</p>`;
      return;
    }
    _breadthState.rows = data.rows || [];
    const t = document.getElementById("breadth-modal-title");
    t.textContent = `${_BREADTH_TITLES[bucket] || bucket} (${_breadthState.rows.length})`;
    _renderBreadthModal();
  } catch (e) {
    document.getElementById("breadth-modal-body").innerHTML =
      `<p class="text-dim mb-0">Could not load the list. Try again in a moment.</p>`;
  }
}

function _initBreadthModal() {
  const live = document.getElementById("live-body");
  if (live) {
    live.addEventListener("click", (e) => {
      const pill = e.target.closest(".breadth-pill[data-bucket]");
      if (pill) openBreadthModal(pill.dataset.bucket);
    });
  }
  const pager = document.getElementById("breadth-modal-pager");
  if (pager) {
    pager.addEventListener("click", (e) => {
      const a = e.target.closest("a[data-page]");
      if (!a) return;
      e.preventDefault();
      _breadthState.page = parseInt(a.dataset.page, 10) || 1;
      _renderBreadthModal();
      // re-rendering drops the clicked link; keep focus inside the dialog so Esc still closes it
      const modalEl = document.getElementById("breadth-modal");
      if (modalEl) modalEl.focus();
    });
  }
}

const _IDX_ORDER = ["NEPSE Index", "Sensitive Index", "Float Index", "Sensitive Float Index"];

function _sessionSeries(raw) {
  if (!raw || raw.length < 2) return null;
  const win = _sessionWindow(raw[raw.length - 1].t);
  const inSession = raw.filter(p => p.t >= win.open && p.t <= win.close);
  return _trimTrailingFlat(inSession.length >= 2 ? inSession : raw);
}

// Tiny intraday line for the NEPSE card, drawn from the same real points as the big chart.
function _sparkSVG(series, prevClose, dir) {
  if (!series || series.length < 2) return "";
  const vals = series.map(p => p.v).concat(prevClose != null ? [prevClose] : []);
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const t0 = series[0].t, t1 = series[series.length - 1].t, tw = t1 - t0 || 1;
  const X = t => ((t - t0) / tw * 100).toFixed(2);
  const Y = v => (38 - (v - lo) / span * 36).toFixed(2);
  const line = series.map((p, i) => `${i ? "L" : "M"}${X(p.t)} ${Y(p.v)}`).join(" ");
  const ref = prevClose != null ? `<line x1="0" x2="100" y1="${Y(prevClose)}" y2="${Y(prevClose)}"></line>` : "";
  return `<svg class="idx-spark ${dir}" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
    <path class="area" d="${line} L100 40 L0 40 Z"></path>${ref}<path class="line" d="${line}"></path></svg>`;
}

function _renderIndicesStrip(rows, data) {
  const wrap = document.getElementById("indices-strip");
  if (!wrap) return;
  const byName = {};
  (rows || []).forEach(r => { byName[r.name] = r; });
  if (data && data.index && !byName[data.index.name]) byName[data.index.name] = data.index;
  const names = _IDX_ORDER.filter(n => byName[n]).concat(Object.keys(byName).filter(n => !_IDX_ORDER.includes(n)));
  if (!names.length) {
    wrap.innerHTML = _IDX_ORDER.map((n, i) => `<div class="idx-card${i ? "" : " idx-card--lead"}">
      <div class="idx-name">${n}</div><div class="idx-value">—</div>
      <div class="idx-meta text-dim">Live data unavailable</div></div>`).join("");
    return;
  }
  wrap.innerHTML = names.slice(0, 4).map((n, i) => {
    const r = byName[n];
    const isNepse = n === "NEPSE Index" && data && data.index;
    const pts = isNepse ? data.index.change : null;
    const dir = r.change_pct > 0 ? "up" : r.change_pct < 0 ? "down" : "";
    let spark = "";
    if (isNepse) {
      const prev = data.index.value != null && data.index.change != null ? data.index.value - data.index.change : null;
      spark = _sparkSVG(_sessionSeries(data.index_history), prev, dir || "up");
    }
    return `<div class="idx-card${i ? "" : " idx-card--lead"} ${dir}">
      <div class="idx-name">${_escapeHTML(n)}</div>
      <div class="idx-value">${_px(r.value)}</div>
      <div class="idx-meta">${_chgHTML(r.change_pct, pts)}</div>
      ${spark}
    </div>`;
  }).join("");
}

// "Most active" card: top 10 by turnover or by volume, switched by the tabs in the card header.
let _mostActive = { turnover: [], volume: [], view: "turnover" };

function _renderTopTurnover(rows, volumeRows) {
  const panel = document.getElementById("turnover-panel");
  const body = document.getElementById("turnover-body");
  if (!panel || !body) return;
  _mostActive.turnover = rows || [];
  _mostActive.volume = volumeRows || [];
  if (!_mostActive.turnover.length && !_mostActive.volume.length) {
    // keep the last session's table when the page was rendered with one
    if (!panel.dataset.fallback) panel.style.display = "none";
    return;
  }
  panel.style.display = "";
  const tabs = document.getElementById("active-tabs");
  if (tabs) tabs.hidden = false;
  const note = document.getElementById("active-note");
  if (note) note.textContent = "Today's top 10 by money traded (turnover) or by shares traded (volume), live from NEPSE.";
  _wireMostActiveTabs();
  _drawMostActive();
}

function _wireMostActiveTabs() {
  const tabs = document.getElementById("active-tabs");
  if (!tabs || tabs.dataset.wired) return;
  tabs.dataset.wired = "1";
  tabs.querySelectorAll("button").forEach(btn => btn.addEventListener("click", () => {
    _mostActive.view = btn.dataset.view;
    _drawMostActive();
  }));
}

function _drawMostActive() {
  const body = document.getElementById("turnover-body");
  const tabs = document.getElementById("active-tabs");
  if (!body) return;
  const byVolume = _mostActive.view === "volume" && _mostActive.volume.length;
  if (tabs) tabs.querySelectorAll("button").forEach(b => {
    const on = b.dataset.view === (byVolume ? "volume" : "turnover");
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  const rows = byVolume ? _mostActive.volume : _mostActive.turnover;
  if (!rows.length) {
    body.innerHTML = `<p class="text-dim mb-0">No data yet.</p>`;
    return;
  }
  body.innerHTML = `<div class="table-scroll"><table class="data-table">
    <thead><tr><th>#</th><th>Symbol</th><th class="num">LTP</th><th class="num">Change</th><th class="num">${byVolume ? "Volume" : "Turnover"}</th></tr></thead>
    <tbody>${rows.map((r, i) => {
      const up = (r.change_pct ?? 0) >= 0;
      const cls = up ? "pos" : "neg";
      const sign = up ? "+" : "";
      const pct = r.change_pct == null ? "—" : `${sign}${Number(r.change_pct).toFixed(2)}%`;
      const metric = byVolume
        ? (r.volume == null ? "—" : Math.round(r.volume).toLocaleString("en-IN"))
        : (r.turnover == null ? "—" : `Rs ${(r.turnover / 10000000).toFixed(2)} Cr`);
      const title = r.name ? ` title="${_escapeHTML(r.name)}"` : "";
      return `<tr>
        <td class="text-dim">${i + 1}</td>
        <td${title}><a href="/stock/${encodeURIComponent(r.ticker)}">${_escapeHTML(r.ticker)}</a></td>
        <td class="num">${_px(r.ltp)}</td>
        <td class="num">${_chgHTML(r.change_pct)}</td>
        <td class="num">${metric}</td>
      </tr>`;
    }).join("")}</tbody>
  </table></div>`;
}

const _LIVE_UNAVAILABLE = "Live NEPSE data isn't reachable right now. The tables below show the last completed session.";

function renderLiveMarket(data) {
  const statusEl = document.getElementById("live-status");
  const bodyEl = document.getElementById("live-body");
  if (!statusEl || !bodyEl) return;
  const asof = document.getElementById("breadth-asof");
  const fig = document.getElementById("chart-figure");

  if (!data || !data.available) {
    statusEl.textContent = "Unavailable";
    statusEl.className = "live-badge off";
    bodyEl.innerHTML = `<p class="text-dim mb-0">Live breadth isn't available right now.</p>`;
    if (asof) asof.textContent = "";
    if (fig) fig.innerHTML = "";
    const wrap = document.getElementById("live-chart-wrap");
    if (wrap) wrap.style.display = "none";
    const empty = document.getElementById("live-chart-empty");
    if (empty) { empty.style.display = ""; empty.innerHTML = `<p>${_LIVE_UNAVAILABLE}</p>`; }
    renderSubIndices(null);
    _renderTopTurnover(null, null);
    _renderIndicesStrip(null, null);
    const idxNote = document.getElementById("idx-note");
    if (idxNote) idxNote.textContent = "Live index values are unavailable right now.";
    _renderNavIndex(data);
    return;
  }

  if (data.stale) {
    statusEl.textContent = "Delayed";
    statusEl.className = "live-badge stale";
  } else if (data.market_open === true) {
    statusEl.textContent = "Market open";
    statusEl.className = "live-badge on";
  } else if (data.market_open === false) {
    statusEl.textContent = "Market closed";
    statusEl.className = "live-badge off";
  } else {
    // NEPSE didn't say whether the market is open: never call that "Live"
    statusEl.textContent = "Status unknown";
    statusEl.className = "live-badge off";
  }

  const when = data.fetched_at ? _nptTime(Date.parse(data.fetched_at) / 1000) + " NPT" : "";
  if (asof) asof.textContent = when ? `As of ${when}` : "";
  if (fig) {
    fig.innerHTML = data.index
      ? `<span class="v">${_px(data.index.value)}</span>${_chgHTML(data.index.change_pct, data.index.change)}${when ? `<span class="t">As of ${when}</span>` : ""}`
      : "";
  }

  bodyEl.innerHTML = _liveBreadth(data.breadth) || `<p class="text-dim mb-0">No breadth figures yet today.</p>`;

  renderLiveIndexChart(data.index_history, data.index);
  renderSubIndices(data.subindices);
  const secSrc = document.getElementById("sector-source");
  if (secSrc && data.subindices && data.subindices.length) _stampBadge("sector-source", data);
  if ((data.top_turnover || []).length || (data.top_volume || []).length) _stampBadge("active-source", data);
  const idxNote = document.getElementById("idx-note");
  if (idxNote) idxNote.textContent = `Live from NEPSE · ${_sessionText(data)}`;
  _renderIndicesStrip(data.all_indices, data);
  _renderTopTurnover(data.top_turnover, data.top_volume);
  _renderNavIndex(data);
}

// When the Top Turnover panel has nothing to show, its column stays
// display:none but Bootstrap's grid still reserves its width -- Sector
// Indices was left looking cramped against a dead strip of empty page.
// Let Sector Indices claim the full row instead when that happens.
function _layoutIndicesRow() {
  const subCol = document.getElementById("subindex-col");
  const turnoverPanel = document.getElementById("turnover-panel");
  if (!subCol) return;
  const turnoverVisible = turnoverPanel && turnoverPanel.style.display !== "none";
  subCol.classList.toggle("col-md-7", turnoverVisible);
  subCol.classList.toggle("col-12", !turnoverVisible);
}

// --- NEPSE index badge in the navbar -----------------------------------
// Shown on every page (not just the dashboard), so it polls /api/live on
// its own rather than piggybacking only on the dashboard's live panel.

// 24-hour Nepal time, e.g. "13:42"
function _npt24(unixSeconds) {
  try {
    return new Date(unixSeconds * 1000).toLocaleTimeString("en-GB", { timeZone: "Asia/Kathmandu", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch (e) { return ""; }
}
function _nptDay(unixSeconds) {
  try {
    return new Date(unixSeconds * 1000).toLocaleDateString("en-GB", { timeZone: "Asia/Kathmandu", day: "numeric", month: "short" });
  } catch (e) { return ""; }
}

// Session line in the top bar, on every page:
//   "Open · 13:42 NPT · refreshed 13:41"  /  "Closed · 26 Nov · 15:00 NPT"
// The closing time is the last intraday point NEPSE published, not an assumed 15:00.
function _sessionText(data) {
  if (!data || !data.available) return "Live data unavailable";
  const fetched = data.fetched_at ? Date.parse(data.fetched_at) / 1000 : null;
  const hist = Array.isArray(data.index_history) ? data.index_history : [];
  const last = hist.length ? hist[hist.length - 1].t : null;
  if (data.stale) return fetched ? `Delayed · refreshed ${_npt24(fetched)} NPT` : "Delayed";
  if (data.market_open === true) {
    const now = Date.now() / 1000;
    return `Open · ${_npt24(now)} NPT` + (fetched ? ` · refreshed ${_npt24(fetched)}` : "");
  }
  if (data.market_open === false) {
    return last ? `Closed · ${_nptDay(last)} · ${_npt24(last)} NPT` : "Closed";
  }
  return fetched ? `Updated ${_npt24(fetched)} NPT` : "Market status unknown";
}

// Short dated label for a block's badge: "Live · 13:42", "Closed · 26 Nov", "Delayed · 13:41".
function _sessionStamp(data) {
  if (!data || !data.available) return "";
  const fetched = data.fetched_at ? Date.parse(data.fetched_at) / 1000 : null;
  const hist = Array.isArray(data.index_history) ? data.index_history : [];
  const last = hist.length ? hist[hist.length - 1].t : fetched;
  if (data.stale) return fetched ? `Delayed · ${_npt24(fetched)}` : "Delayed";
  if (data.market_open === false) return last ? `Closed · ${_nptDay(last)}` : "Closed";
  if (data.market_open === true) return fetched ? `Live · ${_npt24(fetched)}` : "Live";
  return fetched ? `Updated · ${_npt24(fetched)}` : "Updated";
}
function _stampBadge(id, data) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = _sessionStamp(data);
  el.className = "src-badge " + (data.stale ? "stale" : data.market_open === true ? "live" : "");
}

function _renderNavIndex(data) {
  const wrap = document.getElementById("nav-index");
  if (!wrap) return;
  const status = document.getElementById("nav-index-status");
  const quote = document.getElementById("nav-index-quote");
  const dot = document.getElementById("nav-index-dot");
  if (status) status.textContent = _sessionText(data);
  if (dot) dot.className = "nav-index-dot " + (data && data.available && data.market_open && !data.stale ? "on" : "off");
  if (!data || !data.available || !data.index) {
    wrap.className = "nav-index session-status";
    if (quote) quote.hidden = true;
    return;
  }
  const idx = data.index;
  const up = (idx.change_pct ?? 0) >= 0;
  const sign = up ? "+" : "−";
  const arrow = up ? "▲" : "▼";
  wrap.className = "nav-index session-status " + (up ? "pos" : "neg");
  if (quote) quote.hidden = false;
  const valueEl = document.getElementById("nav-index-value");
  if (valueEl) valueEl.textContent = _px(idx.value);
  const chgEl = document.getElementById("nav-index-change");
  if (chgEl) {
    const chg = idx.change == null ? "" : `${sign}${_px(Math.abs(idx.change))}`;
    const pct = idx.change_pct == null ? "" : `${arrow} ${sign}${Math.abs(idx.change_pct).toFixed(2)}%`;
    // two parts so narrow widths can drop the points and keep the %
    chgEl.textContent = "";
    if (chg) { const s1 = document.createElement("span"); s1.className = "nav-index-pts"; s1.textContent = chg; chgEl.append(s1, " "); }
    if (pct) { const s2 = document.createElement("span"); s2.textContent = pct; chgEl.append(s2); }
  }
}

async function _pollNavIndex() {
  const wrap = document.getElementById("nav-index");
  if (!wrap) return;
  // Skip if the dashboard's own live panel is already on this page and
  // will call _renderNavIndex itself from the same /api/live response.
  if (document.getElementById("live-panel")) return;
  try {
    const res = await fetch("/api/live");
    _renderNavIndex(await res.json());
  } catch (e) {
    _renderNavIndex(null);
  }
}

function initNavIndex() {
  _pollNavIndex();
  setInterval(_pollNavIndex, LIVE_POLL_MS);
}
initNavIndex();

// --- Upgrade the end-of-day sections with live data ------------------------
// The server renders yesterday's close so the page is useful immediately (and
// without JS). Once /api/live answers, these sections are swapped to live
// values. When the market closes, NEPSE keeps returning that day's final
// numbers, so the tables simply hold at the closing values until it reopens --
// no special "market closed" handling needed.

function _sourceLabel(data) {
  if (data.stale) return "delayed";
  if (data.market_open === true) return "live";
  if (data.market_open === false) return "market closed";
  return "latest from NEPSE";
}

function _moverRowHTML(m) {
  const title = m.name ? ` title="${_escapeHTML(m.name)}"` : "";
  // .num right-aligns the numbers under their right-aligned column headers
  return `<tr>
    <td${title}><a href="/stock/${encodeURIComponent(m.ticker)}">${_escapeHTML(m.ticker)}</a></td>
    <td class="num">${_px(m.ltp)}</td>
    <td class="num">${_chgHTML(m.change_pct)}</td>
  </tr>`;
}

// Top gainers / losers show up to 10 rows, but never make their row taller than the sector
// card beside them: on wide screens where the three cards share a row, the last rows are
// hidden until each card fits the sector card's own height (at least 5 rows always show).
function _naturalHeight(el) {
  const r = el.getBoundingClientRect();
  let bottom = r.top;
  for (const k of el.children) if (k.offsetParent !== null) bottom = Math.max(bottom, k.getBoundingClientRect().bottom);
  return bottom - r.top + parseFloat(getComputedStyle(el).paddingBottom || 0);
}
function _fitMovers() {
  const grid = document.getElementById("movers-grid");
  const sec = document.getElementById("subindex-panel");
  if (!grid) return;
  const cards = Array.from(grid.querySelectorAll(".movers-card"));
  cards.forEach((c) => c.querySelectorAll("tbody tr").forEach((tr) => { tr.hidden = false; }));
  const threeAcross = getComputedStyle(grid).gridTemplateColumns.split(" ").length >= 3;
  if (!threeAcross || !sec || sec.style.display === "none") return;
  const target = _naturalHeight(sec);
  cards.forEach((c) => {
    const rows = Array.from(c.querySelectorAll("tbody tr"));
    for (let i = rows.length - 1; i >= 5 && _naturalHeight(c) > target + 1; i--) rows[i].hidden = true;
  });
}
(function () {
  let t = null;
  window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(_fitMovers, 150); });
  try { document.fonts.ready.then(_fitMovers); } catch (e) { /* older browsers */ }
})();

function updateEodSectionsFromLive(data) {
  if (!data || !data.available) return;
  const label = _sourceLabel(data);

  const gBody = document.getElementById("gainers-body");
  const lBody = document.getElementById("losers-body");
  const srcEl = document.getElementById("movers-source");

  if (gBody && data.gainers && data.gainers.length) {
    gBody.innerHTML = data.gainers.slice(0, 10).map(m => _moverRowHTML(m, true)).join("");
  }
  if (lBody && data.losers && data.losers.length) {
    lBody.innerHTML = data.losers.slice(0, 10).map(m => _moverRowHTML(m, false)).join("");
  }
  _fitMovers();
  // Each list's badge changes only when that list was replaced: a list NEPSE left out
  // keeps the last session's rows and its own dated label (QA BUG-15)
  if (srcEl && (data.gainers || []).length) _stampBadge("movers-source", data);
  if ((data.losers || []).length) _stampBadge("losers-source", data);

  // Site-wide ticker strip, so it doesn't sit next to live tables showing
  // yesterday's numbers.
  const strip = document.querySelector(".ticker-strip");
  const stripSource = (data.gainers || []).concat(data.losers || []).slice(0, 8);
  if (strip && stripSource.length) {
    const item = m => {
      const cls = (m.change_pct ?? 0) >= 0 ? "pos" : "neg";
      const sign = (m.change_pct ?? 0) >= 0 ? "+" : "";
      const pct = m.change_pct == null ? "—" : `${sign}${m.change_pct}%`;
      const title = m.name ? ` title="${m.name.replace(/"/g, "&quot;")}"` : "";
      return `<a class="ticker-item" href="/stock/${encodeURIComponent(m.ticker)}"${title}>
        <span class="sym">${m.ticker}</span>
        <span>Rs ${m.ltp}</span>
        <span class="chg ${cls}">${pct}</span>
      </a>`;
    };
    // duplicated for the seamless marquee loop, same as the server-rendered markup
    strip.innerHTML = stripSource.map(item).join("") + stripSource.map(item).join("");
  }
}

async function loadLiveMarket() {
  let data = null;
  try {
    const resp = await fetch("/api/live");
    data = await resp.json();
    renderLiveMarket(data);
    updateEodSectionsFromLive(data);
  } catch (e) {
    console.error("Live market fetch failed", e);
    renderLiveMarket(null);
  }
  try { document.dispatchEvent(new CustomEvent("nepse:live", { detail: data })); } catch (e) { /* old browsers */ }
}

function initLiveMarket() {
  if (!document.getElementById("live-panel")) return;
  _initBreadthModal();
  loadLiveMarket();
  setInterval(loadLiveMarket, LIVE_POLL_MS);
}

// --- Intraday NEPSE index chart (ShareHub-style 1D view) --------------------
// Data comes from getDailyNepseIndexGraph(), which returns genuine intraday
// points (~one every 30s through the session), so this is a real intraday
// curve rather than a line joining daily closes.


// NEPSE trades in Nepal Time. The server may run in another region and the
// viewer may be anywhere, so timestamps are always formatted as NPT rather
// than the viewer's locale -- otherwise the session would appear to start at
// the wrong hour.
function _nptTime(unixSeconds) {
  return new Date(unixSeconds * 1000).toLocaleTimeString("en-US", {
    timeZone: "Asia/Kathmandu",
    hour: "numeric",
    minute: "2-digit",
  });
}

// After the market closes, NEPSE keeps appending points at the same closing
// value while we keep polling -- which drew as an ugly flat line stretching
// to "now" on the chart. Trim that trailing repeated-value run down to a
// single point, so the line stops where the price actually stopped moving.
function _trimTrailingFlat(series) {
  if (!series || series.length < 3) return series;
  let end = series.length - 1;
  const lastVal = series[end].v;
  while (end > 0 && series[end - 1].v === lastVal) {
    end -= 1;
  }
  // Keep one point past the last real move so the line still reaches it.
  const cutoff = Math.min(end + 1, series.length - 1);
  return series.slice(0, cutoff + 1);
}



// NEPSE's regular session runs 11:00-15:00 Nepal Time (UTC+5:45). The x-axis
// always spans that whole window, so mid-session the curve stops at "now"
// with empty space to 3 PM, the way ShareHub draws it.
const NPT_OFFSET_S = 5.75 * 3600;
const SESSION_OPEN_H = 11, SESSION_CLOSE_H = 15;

function _sessionWindow(unixSeconds) {
  const nptMidnight = Math.floor((unixSeconds + NPT_OFFSET_S) / 86400) * 86400 - NPT_OFFSET_S;
  return { open: nptMidnight + SESSION_OPEN_H * 3600, close: nptMidnight + SESSION_CLOSE_H * 3600 };
}


// Drawn with TradingView Lightweight Charts, like the stock page. Line shows every
// intraday point; Candles groups them into 5-minute open/high/low/close bars, worked
// out here from the same points (NEPSE publishes no intraday candles for the index).
const INDEX_CANDLE_S = 300;
const _idx = { chart: null, line: null, area: null, candle: null, prevLine: null, mode: "line",
               raw: null, info: null, series: [], candles: [], down: false, wired: false };

function _indexCandles(series) {
  const out = [];
  for (const p of series) {
    const b = Math.floor(p.t / INDEX_CANDLE_S) * INDEX_CANDLE_S;
    const last = out[out.length - 1];
    if (last && last.b === b) {
      last.high = Math.max(last.high, p.v); last.low = Math.min(last.low, p.v); last.close = p.v;
    } else out.push({ b, open: p.v, high: p.v, low: p.v, close: p.v });
  }
  return out;
}

// Lightweight Charts shows times in UTC, so shift by Nepal's +5:45 to read as NPT.
const _npt = (t) => t + NPT_OFFSET_S;

function _indexLegend(i) {
  const el = document.getElementById("index-legend");
  if (!el) return;
  const prev = _idx.info && _idx.info.value != null && _idx.info.change != null ? _idx.info.value - _idx.info.change : null;
  const chg = (v) => prev ? _chgHTML(((v - prev) / prev) * 100, v - prev) : "";
  if (_idx.mode === "candle" && _idx.candles.length) {
    const c = _idx.candles[i == null ? _idx.candles.length - 1 : i];
    el.innerHTML = `<b>${_npt24(c.b)}–${_npt24(c.b + INDEX_CANDLE_S)} NPT</b>
      <span>O <b>${_px(c.open)}</b></span><span>H <b>${_px(c.high)}</b></span>
      <span>L <b>${_px(c.low)}</b></span><span>C <b>${_px(c.close)}</b></span>${chg(c.close)}`;
  } else if (_idx.series.length) {
    const p = _idx.series[i == null ? _idx.series.length - 1 : i];
    el.innerHTML = `<b>${_npt24(p.t)} NPT</b><span>NEPSE <b>${_px(p.v)}</b></span>${chg(p.v)}`;
  }
}

function _indexMode(mode) {
  _idx.mode = mode;
  document.querySelectorAll("#index-mode button").forEach((b) => {
    const on = b.dataset.mode === mode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", on ? "true" : "false");
  });
  if (_idx.area) _idx.area.applyOptions({ visible: mode === "line" });
  if (_idx.candle) _idx.candle.applyOptions({ visible: mode === "candle" });
  if (_idx.chart && _idx.series.length) _fillIndexChart(); else _indexLegend(null);
}

function _buildIndexChart() {
  const el = document.getElementById("index-chart");
  const LWC = window.LightweightCharts;
  if (!el || !LWC) return false;
  if (_idx.chart) { _idx.chart.remove(); _idx.chart = null; }
  const c = CHART_COLORS;
  const css = (n, f) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || f;
  const up = css("--c-up", c.green), down = css("--c-down", c.red), panel = css("--c-panel", c.bg);
  const lineColor = _idx.down ? down : up;
  _idx.chart = LWC.createChart(el, {
    autoSize: true,
    layout: { background: { type: "solid", color: panel }, textColor: c.text, fontSize: 12,
              fontFamily: "'IBM Plex Sans', system-ui, sans-serif", attributionLogo: true },
    grid: { vertLines: { visible: false }, horzLines: { color: c.grid } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.08 } },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
    crosshair: { mode: LWC.CrosshairMode.Normal },
    localization: { priceFormatter: (p) => p.toFixed(2) },
    handleScale: false, handleScroll: false,
  });
  _idx.area = _idx.chart.addSeries(LWC.AreaSeries, {
    lineColor, lineWidth: 2, topColor: _hexToRgba(lineColor, 0.28), bottomColor: _hexToRgba(lineColor, 0.02),
    priceLineVisible: true, priceLineStyle: LWC.LineStyle.Dashed, visible: _idx.mode === "line",
  });
  _idx.candle = _idx.chart.addSeries(LWC.CandlestickSeries, {
    upColor: up, downColor: down, wickUpColor: up, wickDownColor: down, borderVisible: false,
    priceLineVisible: true, priceLineStyle: LWC.LineStyle.Dashed, visible: _idx.mode === "candle",
  });
  _idx.chart.subscribeCrosshairMove((p) => {
    if (!p || p.time == null) { _indexLegend(null); return; }
    const t = p.time - NPT_OFFSET_S;
    const list = _idx.mode === "candle" ? _idx.candles.map((x) => x.b) : _idx.series.map((x) => x.t);
    const k = list.lastIndexOf(t);
    _indexLegend(k >= 0 ? k : null);
  });
  return true;
}

function _fillIndexChart() {
  const LWC = window.LightweightCharts;
  const candles = _idx.mode === "candle";
  // Only the visible series holds data: the time axis spaces bars by slot, so mixing the
  // minute-by-minute line with 5-minute candles would leave thin candles with gaps.
  const step = candles ? INDEX_CANDLE_S : 60;
  const lastT = _idx.series[_idx.series.length - 1].t;
  const win = _sessionWindow(lastT);
  let data;
  if (candles) {
    data = _idx.candles.map((k) => ({ time: _npt(k.b), open: k.open, high: k.high, low: k.low, close: k.close }));
  } else {
    // NEPSE sometimes sends several points with the same timestamp; keep the latest one.
    const byT = new Map();
    _idx.series.forEach((p) => byT.set(p.t, p.v));
    data = Array.from(byT, ([t, v]) => ({ time: _npt(t), value: v }));
  }
  // empty slots to 3 PM, so the axis always shows the whole 11:00-15:00 session
  const lastTime = data[data.length - 1].time;
  for (let t = Math.ceil((lastT + 1) / step) * step; t <= win.close; t += step) {
    if (_npt(t) > lastTime) data.push({ time: _npt(t) });
  }
  (candles ? _idx.candle : _idx.area).setData(data);
  (candles ? _idx.area : _idx.candle).setData([]);
  const prev = _idx.info && _idx.info.value != null && _idx.info.change != null ? _idx.info.value - _idx.info.change : null;
  [_idx.area, _idx.candle].forEach((s) => {
    if (s.$prev) { s.removePriceLine(s.$prev); s.$prev = null; }
    if (prev != null) s.$prev = s.createPriceLine({ price: prev, color: CHART_COLORS.text, lineWidth: 1,
      lineStyle: LWC.LineStyle.Dotted, axisLabelVisible: true, title: "prev close" });
  });
  _idx.chart.timeScale().setVisibleLogicalRange({ from: -0.5, to: data.length - 0.5 });
  _indexLegend(null);
}

function renderLiveIndexChart(rawSeries, indexInfo) {
  const wrap = document.getElementById("live-chart-wrap");
  const empty = document.getElementById("live-chart-empty");
  if (!wrap) return;
  if (!rawSeries || rawSeries.length < 2) {
    wrap.style.display = "none";
    if (empty) { empty.style.display = ""; empty.innerHTML = `<p>No intraday points yet today. The chart starts when the session opens at 11:00 NPT.</p>`; }
    return;
  }
  if (!window.LightweightCharts) {
    wrap.style.display = "none";
    if (empty) { empty.style.display = ""; empty.innerHTML = `<div class="ui-error" role="alert"><strong>The chart couldn't load</strong>The charting script didn't arrive. Reload the page to try again; the figures around it are unaffected.</div>`; }
    return;
  }
  const win = _sessionWindow(rawSeries[rawSeries.length - 1].t);
  // drop pre-open / after-close ticks so the curve lives inside 11 AM - 3 PM
  const inSession = rawSeries.filter((p) => p.t >= win.open && p.t <= win.close);
  _idx.series = _trimTrailingFlat(inSession.length >= 2 ? inSession : rawSeries);
  _idx.candles = _indexCandles(_idx.series);
  _idx.raw = rawSeries; _idx.info = indexInfo;
  const down = indexInfo && indexInfo.change_pct != null ? indexInfo.change_pct < 0
    : _idx.series[_idx.series.length - 1].v < _idx.series[0].v;
  wrap.style.display = "";
  if (empty) empty.style.display = "none";

  if (!_idx.wired) {
    _idx.wired = true;
    document.querySelectorAll("#index-mode button").forEach((b) => b.addEventListener("click", () => _indexMode(b.dataset.mode)));
    _registerThemeRedraw("liveIndex", () => { if (_idx.raw) { _idx.chart && _idx.chart.remove(); _idx.chart = null; renderLiveIndexChart(_idx.raw, _idx.info); } });
  }
  // Each 60s poll refreshes the data in place; the chart is rebuilt only when the day's direction flips.
  if (!_idx.chart || _idx.down !== down) {
    _idx.down = down;
    if (!_buildIndexChart()) return;
  }
  _fillIndexChart();
}

// --- Live quote on the stock detail page -----------------------------------
// Upgrades the server-rendered end-of-day figures to live values. Backed by
// /api/live/quote/<ticker>, which reads the same cached getLiveMarket payload
// the dashboard uses -- so this adds no extra load on NEPSE.

function _fmtRs(v) {
  return v == null ? "—" : `Rs ${_px(v)}`;
}

function _fmtInt(v) {
  return v == null ? "—" : Math.round(v).toLocaleString();
}

// Large rupee amounts the Nepali way: Rs 6.11 crore, Rs 45.20 lakh, Rs 1.20 arba
function _fmtRsBig(v) {
  if (v == null || isNaN(v)) return "—";
  const n = Number(v);
  if (Math.abs(n) >= 1e9) return `Rs ${(n / 1e9).toFixed(2)} arba`;
  if (Math.abs(n) >= 1e7) return `Rs ${(n / 1e7).toFixed(2)} crore`;
  if (Math.abs(n) >= 1e5) return `Rs ${(n / 1e5).toFixed(2)} lakh`;
  return `Rs ${Math.round(n).toLocaleString("en-IN")}`;
}

function _setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function renderLiveQuote(q) {
  // Leave the server-rendered end-of-day values untouched when there's no
  // live data (market never opened for this scrip, NEPSE unreachable, etc.)
  if (!q || !q.available) return;

  _setText("q-ltp", _fmtRs(q.ltp));
  // say which session the tiles now show, so they don't seem to contradict the chart (QA BUG-10)
  _setText("day-asof", q.stale ? "Delayed figures from NEPSE"
    : q.market_open === true ? "Today, live"
    : q.market_open === false ? "Latest session, from NEPSE" : "Latest from NEPSE");

  const chgEl = document.getElementById("q-change");
  if (chgEl) chgEl.innerHTML = (q.change == null && q.change_pct == null) ? "" : _chgHTML(q.change_pct, q.change);

  _setText("q-open", _fmtRs(q.open));
  _setText("q-high", _fmtRs(q.high));
  _setText("q-low", _fmtRs(q.low));
  _setText("q-prev", _fmtRs(q.prev_close));
  _setText("q-volume", _fmtInt(q.volume));
  _setText("q-turnover", _fmtRsBig(q.turnover));

  if (q.avg_price != null) {
    const wrap = document.getElementById("q-avg-wrap");
    if (wrap) wrap.style.display = "";
    _setText("q-avg", _fmtRs(q.avg_price));
  }

  const label = q.stale ? "Delayed"
    : q.market_open === false ? "Market closed"
    : q.market_open === true ? "Live" : "Latest from NEPSE";
  const srcEl = document.getElementById("q-source");
  if (srcEl) {
    srcEl.textContent = label;
    srcEl.className = "src-badge " + (q.stale ? "stale" : q.market_open === true ? "live" : "");
  }
  _setText("q-asof", q.market_open === false
    ? "Latest traded values from NEPSE (market closed)"
    : q.market_open === true ? "Live from NEPSE, refreshed about once a minute"
    : "Latest values from NEPSE; it didn't say whether the market is open");
}

async function loadLiveQuote(ticker) {
  try {
    const resp = await fetch(`/api/live/quote/${encodeURIComponent(ticker)}`);
    renderLiveQuote(await resp.json());
  } catch (e) {
    console.error("Live quote fetch failed", e);
  }
}

function initLiveQuote(ticker) {
  if (!ticker || !document.getElementById("q-ltp")) return;
  loadLiveQuote(ticker);
  setInterval(() => loadLiveQuote(ticker), LIVE_POLL_MS);
}

// --- Sector sub-indices -----------------------------------------------------
// NEPSE publishes a live index per sector. Sectors this project models are
// marked, tying live sector moves back to the sector-wise classifiers.

function renderSubIndices(rows) {
  const panel = document.getElementById("subindex-panel");
  const body = document.getElementById("subindex-body");
  if (!panel || !body) return;

  if (!rows || !rows.length) {
    // keep the last session's sector medians when the page was rendered with them
    if (!panel.dataset.fallback) panel.style.display = "none";
    return;
  }
  panel.style.display = "";
  const short = n => String(n).replace(/\s*(Sub)?Index$/i, "").replace(/\s+And\s+/g, " & ");
  body.innerHTML = `<div class="sec-grid">${rows.map(r => {
    const pct = r.change_pct;
    const k = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
    const sign = (r.change ?? 0) > 0 ? "+" : (r.change ?? 0) < 0 ? "−" : "";
    const tip = `${r.name}: ${_px(r.value)}${r.change == null ? "" : ` (${sign}${_px(Math.abs(r.change))} points)`}` +
      (r.model_sector ? `. This site has a ${r.model_sector} model.` : "");
    const dot = r.model_sector ? `<span class="model-dot" role="img" aria-label="Modelled sector"></span>` : "";
    return `<div class="sec-tile ${k}" title="${_escapeHTML(tip)}">${dot}
      <span class="sec-name">${_escapeHTML(short(r.name))}</span>
      ${_chgHTML(pct)}
      <span class="sec-val">${_px(r.value)}</span>
    </div>`;
  }).join("")}</div>
  <p class="panel-foot">NEPSE's live sector sub-indices. <span class="model-dot" aria-hidden="true"></span> marks sectors with a model on this site.</p>`;
}

// --- Ticker search (navbar, watchlist, portfolio) ------------------------------
// A custom autocomplete rather than a native <datalist>: browsers dump every
// option on focus, which meant all ~270 tickers appeared before typing a
// character. This renders a short, ranked list as you type; on an empty
// field it shows your last 5 searches and (signed in) a few stock ideas.

const NAV_SEARCH_LIMIT = 8;
const SEARCH_HISTORY_SHOWN = 5;
const _LOCAL_HISTORY_KEY = "nepse-search-history";
let _tickerIndex = null;      // [{t, n}], fetched once
let _tickerIndexPromise = null;

async function _loadTickerIndex() {
  if (_tickerIndex) return _tickerIndex;
  if (!_tickerIndexPromise) {
    _tickerIndexPromise = fetch("/api/tickers")
      .then(r => r.json())
      .then(rows => { _tickerIndex = Array.isArray(rows) ? rows : []; return _tickerIndex; })
      .catch(() => { _tickerIndex = []; return _tickerIndex; });
  }
  return _tickerIndexPromise;
}

function _matchTickers(query) {
  const q = (query || "").trim().toLowerCase();
  if (!q || !_tickerIndex) return [];
  // exact symbol first, then symbol prefix, then name prefix / word prefix, then substring
  // (a symbol prefix that is also the company's first word -- "nab" -> NABIL,
  // Nabil Bank -- outranks a symbol-only prefix like NABBC)
  const buckets = [[], [], [], [], []];
  for (const row of _tickerIndex) {
    const t = row.t.toLowerCase();
    const n = (row.n || "").toLowerCase();
    const namePrefix = n.startsWith(q);
    if (t === q) buckets[0].push(row);
    else if (t.startsWith(q) && namePrefix) buckets[1].push(row);
    else if (t.startsWith(q)) buckets[2].push(row);
    else if (namePrefix || n.includes(" " + q)) buckets[3].push(row);
    else if (t.includes(q) || n.includes(q)) buckets[4].push(row);
  }
  return buckets.flat().slice(0, NAV_SEARCH_LIMIT);
}

function _escapeHTML(s) {
  return String(s ?? "").replace(/[&<>"']/g, ch => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}

function _highlight(text, q) {
  const s = String(text || "");
  const i = q ? s.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return _escapeHTML(s);
  return _escapeHTML(s.slice(0, i)) + "<mark>" + _escapeHTML(s.slice(i, i + q.length)) + "</mark>"
    + _escapeHTML(s.slice(i + q.length));
}

const _metaContent = (name) => (document.querySelector(`meta[name="${name}"]`) || {}).content || "";
const _isSignedIn = () => _metaContent("signed-in") === "1";

// Search history: kept on the server for signed-in users (so it follows them
// across devices and feeds their stock ideas), in this browser otherwise.
function _localHistory() {
  try { return JSON.parse(localStorage.getItem(_LOCAL_HISTORY_KEY) || "[]").slice(0, SEARCH_HISTORY_SHOWN); }
  catch (e) { return []; }
}
function _saveLocalHistory(rows) {
  try { localStorage.setItem(_LOCAL_HISTORY_KEY, JSON.stringify(rows.slice(0, SEARCH_HISTORY_SHOWN))); } catch (e) { /* storage off */ }
}

let _historyCache = null;
async function _loadHistory() {
  if (_historyCache) return _historyCache;
  if (_isSignedIn()) {
    try {
      const r = await fetch("/api/me/search-history", { credentials: "same-origin" });
      const d = await r.json();
      if (d.ok) { _historyCache = d.items; return _historyCache; }
    } catch (e) { /* fall back to local */ }
  }
  _historyCache = _localHistory();
  return _historyCache;
}

function _recordSearch(row) {
  const next = [row, ...(_historyCache || _localHistory()).filter(h => h.t !== row.t)].slice(0, SEARCH_HISTORY_SHOWN);
  _historyCache = next;
  _saveLocalHistory(next);
  if (_isSignedIn()) {
    // keepalive lets the request finish while the page navigates away
    fetch("/api/me/search-history", {
      method: "POST", keepalive: true, credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": _metaContent("csrf-token") },
      body: JSON.stringify({ ticker: row.t }),
    }).catch(() => {});
  }
}

async function _clearHistory() {
  _historyCache = [];
  _saveLocalHistory([]);
  if (_isSignedIn()) {
    try {
      await fetch("/api/me/search-history", {
        method: "DELETE", credentials: "same-origin", headers: { "X-CSRF-Token": _metaContent("csrf-token") },
      });
    } catch (e) { /* already cleared locally */ }
  }
}

let _ideasPromise = null;
function _loadIdeas() {
  if (!_isSignedIn()) return Promise.resolve([]);
  if (!_ideasPromise) {
    _ideasPromise = fetch("/api/me/recommendations?limit=3", { credentials: "same-origin" })
      .then(r => r.json()).then(d => (d.ok ? d.items : [])).catch(() => []);
  }
  return _ideasPromise;
}

/**
 * Attach the autocomplete to an <input> and its results <div>.
 * opts.onPick(row)       called with {t, n} when a symbol is chosen
 * opts.showHistory       show recent searches + ideas on an empty field
 * opts.record            save picks to the search history
 */
function attachTickerSearch(input, box, opts = {}) {
  if (!input || !box || input.dataset.tsReady) return;
  input.dataset.tsReady = "1";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  if (box.id) input.setAttribute("aria-controls", box.id);
  box.setAttribute("role", "listbox");

  let rows = [];        // rows currently selectable, in display order
  let active = -1;
  let timer = null;
  let seq = 0;          // drops stale async renders

  const open = () => { box.classList.add("open"); input.setAttribute("aria-expanded", "true"); };
  const close = () => {
    box.classList.remove("open");
    input.setAttribute("aria-expanded", "false");
    active = -1;
  };

  const pageItem = (r, i, q) => `
    <div class="nav-search-item is-page${i === active ? " active" : ""}" role="option" id="${box.id || "ts"}-opt-${i}"
         aria-selected="${i === active}" data-index="${i}">
      <span class="sym">Go to</span>
      <span class="nm">${_highlight(r.label, q)}</span>
    </div>`;
  const pagesFor = (q) => {
    if (!opts.pages || !q) return [];
    const needle = q.toLowerCase();
    return opts.pages.filter(p => p.label.toLowerCase().includes(needle) ||
      (p.keys || "").split(/\s+/).some(k => k.startsWith(needle))).slice(0, 4).map(p => ({ page: p.url, label: p.label }));
  };
  const item = (r, i, q, extra = "") => `
    <div class="nav-search-item${i === active ? " active" : ""}" role="option" id="${box.id || "ts"}-opt-${i}"
         aria-selected="${i === active}" data-index="${i}">
      <span class="sym">${_highlight(r.t, q)}</span>
      <span class="nm">${_highlight(r.n || "", q)}</span>${extra}
    </div>`;

  function paintActive() {
    box.querySelectorAll(".nav-search-item").forEach((el) => {
      const on = Number(el.dataset.index) === active;
      el.classList.toggle("active", on);
      el.setAttribute("aria-selected", on ? "true" : "false");
      if (on) el.scrollIntoView({ block: "nearest" });
    });
    input.setAttribute("aria-activedescendant", active >= 0 ? `${box.id || "ts"}-opt-${active}` : "");
  }

  async function renderEmpty() {
    if (!opts.showHistory) { close(); return; }
    const my = ++seq;
    const [hist, ideas] = await Promise.all([_loadHistory(), _loadIdeas()]);
    if (my !== seq || input.value.trim()) return;
    rows = [];
    let html = "";
    if (hist.length) {
      html += `<div class="ts-head"><span>Recent searches</span><button type="button" class="ts-clear" data-clear>Clear</button></div>`;
      html += hist.map(h => { rows.push(h); return item(h, rows.length - 1, "", `<span class="ts-ico" aria-hidden="true">↺</span>`); }).join("");
    }
    if (ideas.length) {
      html += `<div class="ts-head"><span>Ideas for you</span><a href="/portfolio#ideas" class="ts-clear">See why</a></div>`;
      html += ideas.map(r => {
        const row = { t: r.ticker, n: r.name };
        rows.push(row);
        const cls = r.forecast_pct >= 0 ? "pos" : "neg";
        return item(row, rows.length - 1, "", `<span class="ts-tag ${cls}">${r.forecast_pct > 0 ? "+" : ""}${r.forecast_pct}%</span>`);
      }).join("");
    }
    if (!html) { close(); return; }
    box.innerHTML = html;
    open();
  }

  async function renderQuery() {
    const q = input.value.trim();
    if (!q) { renderEmpty(); return; }
    const my = ++seq;
    await _loadTickerIndex();
    if (my !== seq) return;
    const tickers = _matchTickers(q);
    const pages = pagesFor(q);
    rows = tickers.concat(pages);
    active = rows.length ? 0 : -1;   // Enter picks the best match
    let html = "";
    if (tickers.length) html += tickers.map((r, i) => item(r, i, q)).join("");
    if (pages.length) {
      html += `<div class="ts-head"><span>Pages</span></div>`;
      html += pages.map((r, i) => pageItem(r, tickers.length + i, q)).join("");
    }
    box.innerHTML = html || `<div class="ts-empty">No stock, company or page matches “${_escapeHTML(q)}”.</div>`;
    open();
    paintActive();
  }

  function pick(row) {
    if (!row) return;
    if (row.page) { close(); window.location = row.page; return; }
    if (opts.record) _recordSearch(row);
    close();
    if (opts.onPick) opts.onPick(row);
  }

  input.addEventListener("focus", () => { _loadTickerIndex(); if (!input.value.trim()) renderEmpty(); });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(renderQuery, 60);   // light debounce: smooth while typing fast
  });
  input.addEventListener("keydown", (e) => {
    const isOpen = box.classList.contains("open");
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) { input.value.trim() ? renderQuery() : renderEmpty(); return; }
      if (rows.length) { active = (active + 1) % rows.length; paintActive(); }
    } else if (e.key === "ArrowUp" && isOpen && rows.length) {
      e.preventDefault();
      active = active <= 0 ? rows.length - 1 : active - 1;
      paintActive();
    } else if (e.key === "Enter" && isOpen && active >= 0 && rows[active]) {
      e.preventDefault();
      pick(rows[active]);
    } else if (e.key === "Escape") {
      close();
    }
  });
  box.addEventListener("mousedown", async (e) => {
    // mousedown, not click -- blur would close the list first
    if (e.target.closest("[data-clear]")) {
      e.preventDefault();
      await _clearHistory();
      renderEmpty();
      return;
    }
    if (e.target.closest("a")) return;
    const el = e.target.closest(".nav-search-item");
    if (el) { e.preventDefault(); pick(rows[Number(el.dataset.index)]); }
  });
  box.addEventListener("mousemove", (e) => {
    const el = e.target.closest(".nav-search-item");
    if (el && Number(el.dataset.index) !== active) { active = Number(el.dataset.index); paintActive(); }
  });
  input.addEventListener("blur", () => setTimeout(close, 120));
}

function _gotoTicker(ticker) {
  if (ticker) window.location = `/stock/${encodeURIComponent(ticker)}`;
}

function wireNavSearch() {
  const form = document.getElementById("nav-search-form");
  const input = document.getElementById("nav-search-input");
  const box = document.getElementById("nav-search-results");
  if (!form || !input || !box) return;
  let pages = [];
  try { pages = JSON.parse((document.getElementById("nav-pages") || {}).textContent || "[]"); } catch (e) { pages = []; }
  attachTickerSearch(input, box, { showHistory: true, record: true, pages, onPick: (r) => _gotoTicker(r.t) });
  form.addEventListener("submit", async (e) => {
    // Enter with the list closed (or no match): best effort
    e.preventDefault();
    await _loadTickerIndex();
    const best = _matchTickers(input.value)[0];
    const q = input.value.trim().toLowerCase();
    const page = q && pages.find(p => p.label.toLowerCase().includes(q));
    if (best) { _recordSearch(best); _gotoTicker(best.t); }
    else if (page) window.location = page.url;
    else if (input.value.trim()) _gotoTicker(input.value.trim().toUpperCase());
  });
}

wireNavSearch();

// ── Price Forecast chart (stock detail page) ────────────────────────────
// Mirrors notebooks/forecasting_models.ipynb: actual price history (last
// ~180 days) + the forecast's dashed line + a shaded confidence band, with
// Plotly's built-in range slider and 1W/1M/3M/6M/All zoom buttons. Fetches
// its own two endpoints once and keeps its own Plotly figure -- deliberately
// separate from initLiveQuote()/loadStockDetail() above, so it never touches
// or is touched by the live-quote polling or the Chart.js price-history chart.
let _forecastHistory = null;   // [{date, close}, ...] from /api/forecast (reused -- see note in app/api.py)
let _forecastDays = null;      // [{date, forecast_price, lower_bound, upper_bound}, ...]

function _forecastPlotlyLayout() {
  const c = CHART_COLORS;
  const dark = _isDarkTheme();
  const phone = _isPhone();
  const layout = {
    title: { text: "", font: { color: c.text } },
    paper_bgcolor: "rgba(0,0,0,0)",
    plot_bgcolor: "rgba(0,0,0,0)",
    font: { color: c.text, family: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
    margin: { l: 55, r: 130, t: 30, b: 40 },
    hovermode: "x unified",
    showlegend: true,
    // Vertical, docked to the right of the plot -- the range-selector
    // buttons (1W/1M/3M/6M/All) already occupy the top-left above the
    // plot, so a horizontal top legend collided with them. Right margin
    // above is widened to make room for this legend outside the plot area.
    legend: { orientation: "v", x: 1.02, xanchor: "left", y: 1, yanchor: "top", font: { color: c.text } },
    xaxis: {
      gridcolor: c.grid, zerolinecolor: c.grid, color: c.text,
      rangeslider: { visible: true, bgcolor: "rgba(0,0,0,0)", bordercolor: c.grid, thickness: 0.08 },
      rangeselector: {
        x: 0, xanchor: "left", y: 1.12, yanchor: "bottom",
        bgcolor: dark ? "#1a1a1a" : "#f0f2f5",
        activecolor: dark ? "#3b4a63" : "#c7d7f5",
        font: { color: c.text },
        buttons: [
          { count: 7, label: "1W", step: "day", stepmode: "backward" },
          { count: 1, label: "1M", step: "month", stepmode: "backward" },
          { count: 3, label: "3M", step: "month", stepmode: "backward" },
          { count: 6, label: "6M", step: "month", stepmode: "backward" },
          { step: "all", label: "All" },
        ],
      },
    },
    yaxis: { title: "Price (Rs.)", gridcolor: c.grid, zerolinecolor: c.grid, color: c.text },
  };
  if (phone) {
    // Narrow screens: legend moves under the chart, margins shrink, axis
    // labels stay horizontal and sparse, and the range buttons get smaller.
    layout.height = 400;
    layout.margin = { l: 44, r: 10, t: 40, b: 10 };
    layout.font.size = 11;
    layout.legend = { orientation: "h", x: 0, xanchor: "left", y: -0.1, yanchor: "top", font: { color: c.text, size: 11 } };
    layout.xaxis.nticks = 4;
    layout.xaxis.tickangle = 0;
    layout.xaxis.tickformat = "%b %y";
    layout.xaxis.rangeslider.visible = false;
    layout.xaxis.rangeselector.y = 1.04;
    layout.xaxis.rangeselector.font = { color: c.text, size: 11 };
    layout.yaxis.title = "";
    layout.yaxis.nticks = 5;
    // Open zoomed on the last ~3 months + the forecast, so the 30-day
    // window isn't a thin sliver at the right edge of a narrow screen.
    const hist = _forecastHistory || [], days = _forecastDays || [];
    if (hist.length > 60 && days.length) {
      layout.xaxis.range = [hist[hist.length - 60].date, days[days.length - 1].date];
      layout.xaxis.rangeselector.buttons.forEach(b => { b.active = false; });
    }
  } else {
    layout.height = 460;
  }
  return layout;
}

function _forecastPlotlyTraces() {
  const c = CHART_COLORS;
  const hist = _forecastHistory || [];
  const days = _forecastDays || [];

  return [
    {
      x: hist.map(h => h.date), y: hist.map(h => h.close),
      name: "Actual Price", mode: "lines",
      line: { color: c.accent, width: 2 },
      hovertemplate: "<b>%{x}</b><br>Price: Rs. %{y:.1f}<extra></extra>",
    },
    {
      x: days.map(d => d.date), y: days.map(d => d.forecast_price),
      name: "Middle of range", mode: "lines",
      line: { color: c.red, width: 2 },
      hovertemplate: "<b>%{x}</b><br>Middle of range: Rs. %{y:.1f}<extra></extra>",
    },
    {
      x: days.map(d => d.date), y: days.map(d => d.upper_bound),
      name: "Upper Bound", mode: "lines",
      line: { width: 0 }, showlegend: false,
      hovertemplate: "Upper: Rs. %{y:.1f}<extra></extra>",
    },
    {
      x: days.map(d => d.date), y: days.map(d => d.lower_bound),
      name: "80% range", mode: "lines",
      line: { width: 0 }, fill: "tonexty", fillcolor: c.redFillTransparent,
      hovertemplate: "Lower: Rs. %{y:.1f}<extra></extra>",
    },
  ];
}

function _renderForecastChart() {
  const el = document.getElementById("forecast-chart");
  if (!el || typeof Plotly === "undefined") return;
  Plotly.react(el, _forecastPlotlyTraces(), _forecastPlotlyLayout(), {
    responsive: true,
    displayModeBar: !_isPhone(),
    displaylogo: false,
    // Drop the camera/download-image button and the box-zoom drag-mode
    // tool -- the +/- buttons already next to them cover zooming.
    modeBarButtonsToRemove: ["toImage", "zoom2d"],
  });
}
_registerThemeRedraw("forecast-chart", () => {
  if (_forecastDays) _renderForecastChart();
});

// One request for a stock's history, shared by the price chart (stock.js) and the
// 30-day range chart below; the page used to fetch it twice (QA BUG-11).
const _forecastRequests = {};
function forecastJSON(ticker) {
  if (!_forecastRequests[ticker]) {
    _forecastRequests[ticker] = fetch(`/api/forecast/${encodeURIComponent(ticker)}`).then((r) => r.json());
    _forecastRequests[ticker].catch(() => { delete _forecastRequests[ticker]; });
  }
  return _forecastRequests[ticker];
}

async function initForecast(ticker) {
  const panel = document.getElementById("forecast-panel");
  const chartEl = document.getElementById("forecast-chart");
  if (!panel || !chartEl) return;

  try {
    const [hist, fcRes] = await Promise.all([
      forecastJSON(ticker),
      fetch(`/api/price-forecast/${ticker}`),
    ]);
    const fc = await fcRes.json();
    if (fc.status !== "ok" || !fc.days || !fc.days.length) {
      panel.style.display = "none";
      return;
    }

    // Last ~180 days of actual closes, same cutoff as the notebook, so the
    // chart reads as "recent history -> forecast" rather than the full
    // multi-year series dwarfing the 30-day forecast window.
    _forecastHistory = (hist.history || []).slice(-180);
    _forecastDays = fc.days;

    panel.style.display = "";
    _renderForecastChart();

    const currentEl = document.getElementById("forecast-current");
    const priceEl = document.getElementById("forecast-price");
    const lowerEl = document.getElementById("forecast-lower");
    const upperEl = document.getElementById("forecast-upper");
    const lastDay = fc.days[fc.days.length - 1];
    if (currentEl) currentEl.textContent = `Rs. ${fc.current_price}`;
    if (priceEl) priceEl.textContent = `Rs. ${lastDay.forecast_price}`;
    if (lowerEl) lowerEl.textContent = `Rs. ${lastDay.lower_bound}`;
    if (upperEl) upperEl.textContent = `Rs. ${lastDay.upper_bound}`;

    const metaEl = document.getElementById("forecast-meta");
    if (metaEl) {
      metaEl.textContent = `Starting price: Rs. ${fc.current_price} `
        + `(range generated ${fc.generated_at} from the last 2 years of closing prices).`;
    }
  } catch (e) {
    panel.style.display = "none";
  }
}

// --- "Why this signal?" panel -------------------------------------------------
// Fetched only when the viewer opens the panel (the explanation is computed live
// on the server, so there is no reason to pay for it on every page view).
function _renderExplain(d) {
  const body = document.getElementById("explain-body");
  if (!body) return;
  if (!d || d.error) {
    body.innerHTML = `<span class="text-dim">${_escapeHTML((d && d.error) || "Explanation unavailable.")}</span>`;
    return;
  }
  const rel = d.reliability || null;
  const maxAbs = Math.max(...d.drivers.map(x => Math.abs(x.effect)), 1e-9);
  const rows = d.drivers.map(x => {
    const w = Math.round(48 * Math.abs(x.effect) / maxAbs);
    const side = x.toward === "Buy" ? "buy" : "sell";
    const val = x.value === null ? "" : ` <span class="text-dim">(${_escapeHTML(String(x.value))})</span>`;
    return `<div class="ex-row">
      <div class="ex-name">${_escapeHTML(x.label)}${val}</div>
      <div class="ex-bar"><span class="ex-fill ${side}" style="width:${w}%"></span></div>
      <div class="ex-share">${x.toward === "Buy" ? "&rarr; Buy" : "&rarr; Sell"} &middot; ${x.share_pct.toFixed(0)}%</div>
    </div>`;
  }).join("");
  body.innerHTML =
    (rel ? `<div class="limitation-note" style="margin-bottom:12px;"><strong>${_escapeHTML(rel.headline)}</strong>
       This panel shows what the model reacted to, not whether it is right. ${_escapeHTML(rel.caveat)}</div>` : "") +
    `<p class="text-dim" style="font-size:0.85rem;">The model's score for today is
       <strong>${d.score.toFixed(2)}</strong> (Buy minus Sell; a typical day is ${d.baseline.toFixed(2)}).
       Above zero leans Buy, below zero leans Sell, and near zero the two cancel out, which is why the signal is Hold.
       Bars show how much each input moved the score compared with ${_escapeHTML(d.compared_with)}.
       Percentages are each input's share of the total movement across all inputs; the top ${d.drivers.length} are shown.</p>` +
    `<div class="ex-list">${rows}</div>` +
    `<p class="text-dim" style="font-size:0.75rem; margin-top:8px;">${_escapeHTML(d.model_type)} model for ${_escapeHTML(d.sector)},
       data as of ${_escapeHTML(d.as_of)}. Computed with ${d.method === "tree_shap" ? "TreeSHAP" : "expected gradients (the SHAP gradient method)"}
       after market close${d.generated ? ` on ${_escapeHTML(d.generated)}` : ""}, from the same model as the signal.
       Several inputs measure nearly the same thing (for example the different moving averages), so their effects overlap.</p>`;
}

function initExplain() {
  const el = document.getElementById("explain-details");
  if (!el) return;
  let started = false;
  el.addEventListener("toggle", async () => {
    if (!el.open || started) return;
    started = true;
    try {
      const r = await fetch(`/api/explain/${encodeURIComponent(el.dataset.ticker)}`);
      _renderExplain(await r.json());
    } catch (e) {
      started = false;
      _renderExplain({ error: "Could not load the explanation. Close and reopen to retry." });
    }
  });
}

// --- Keyboard shortcut: Ctrl/Cmd + K (or "/") focuses the stock search ---------
document.addEventListener("keydown", (e) => {
  const input = document.getElementById("nav-search-input");
  if (!input) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || "") || (e.target && e.target.isContentEditable);
  if (((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) || (e.key === "/" && !typing)) {
    e.preventDefault();
    input.focus();
    input.select();
  }
});

// --- Accessibility: tables that scroll sideways get keyboard focus and a name -----
(function () {
  // Name a box after the nearest heading above it in its panel.
  function label(box) {
    const panel = box.closest("section, .card-panel") || document.body;
    let name = "Table";
    panel.querySelectorAll("h2, h3, h4").forEach((h) => {
      if (h.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING) name = h.textContent.trim();
    });
    return name;
  }
  function mark() {
    const used = new Set(Array.from(document.querySelectorAll("[role=region][aria-label]")).map((e) => e.getAttribute("aria-label")));
    document.querySelectorAll(".table-scroll, .table-responsive, .scr-scroll").forEach((box) => {
      const scrolls = box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1;
      if (scrolls && !box.hasAttribute("tabindex")) {
        box.setAttribute("tabindex", "0");
        box.setAttribute("role", "region");
        let name = `${label(box)} (scrolls)`, n = 2;
        while (used.has(name)) name = `${label(box)}, table ${n++} (scrolls)`;
        used.add(name);
        box.setAttribute("aria-label", name);
      }
    });
  }
  let t = null;
  const later = () => { clearTimeout(t); t = setTimeout(mark, 250); };
  document.addEventListener("DOMContentLoaded", mark);
  window.addEventListener("resize", later);
  try { new MutationObserver(later).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) { /* old browsers */ }
})();
