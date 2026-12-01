// Stock page: daily candles + volume with TradingView Lightweight Charts
// (Apache-2.0; attribution shown on the chart and in its caption), the sticky
// header's offset, and the section tabs. Data: /api/forecast/<ticker>, the
// stored daily OHLCV for the last trading year, drawn exactly as published.
(function () {
  "use strict";

  const RANGES = { "1W": 5, "1M": 21, "3M": 63, "6M": 126, "1Y": 0 };
  let chart = null, candle = null, line = null, vol = null;
  let data = [], range = "6M", mode = "candle";

  const css = (name, fallback) => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  };
  const rgba = (hex, a) => {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : hex;
  };
  const fmt = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const day = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return m ? `${+m[3]} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m[2] - 1]} ${m[1]}` : iso;
  };
  const odd = (d) => d.open != null && d.high != null && d.low != null &&
    (d.open > d.high || d.open < d.low || d.close > d.high || d.close < d.low);

  function message(html) {
    const box = document.getElementById("stock-chart-msg");
    const el = document.getElementById("stock-chart");
    if (box) box.innerHTML = html;
    if (el && html) el.style.display = "none";
  }

  // --- legend: the hovered day, or the latest one -------------------------------
  function legend(index) {
    const el = document.getElementById("chart-legend");
    if (!el || !data.length) return;
    const i = index == null ? data.length - 1 : index;
    const d = data[i], prev = i > 0 ? data[i - 1] : null;
    const pct = prev && prev.close ? ((d.close - prev.close) / prev.close) * 100 : null;
    const chg = typeof _chgHTML === "function" ? _chgHTML(pct, prev ? d.close - prev.close : null) : "";
    el.innerHTML = `<b>${day(d.date)}</b>
      <span>O <b>${fmt(d.open)}</b></span><span>H <b>${fmt(d.high)}</b></span>
      <span>L <b>${fmt(d.low)}</b></span><span>C <b>${fmt(d.close)}</b></span>
      ${chg}<span>Vol <b>${d.volume == null ? "—" : Math.round(d.volume).toLocaleString("en-IN")}</b></span>`;
  }

  function oddNote() {
    const el = document.getElementById("chart-odd");
    if (!el) return;
    const n = RANGES[range];
    const shown = n ? data.slice(-n) : data;
    const k = shown.filter(odd).length;
    el.textContent = k
      ? `${k} day${k === 1 ? "" : "s"} in this range ${k === 1 ? "has" : "have"} an open or close outside that day's high–low range in the source data; they are drawn as published.`
      : "";
  }

  // The heading names the range actually shown (QA BUG-09)
  const RANGE_TITLE = { "1W": "past week", "1M": "past month", "3M": "past 3 months", "6M": "past 6 months", "1Y": "past year" };
  function setTitle() {
    const h = document.getElementById("chart-title");
    if (h && RANGE_TITLE[range]) h.textContent = `Daily price, ${RANGE_TITLE[range]}`;
  }

  function applyRange() {
    setTitle();
    if (!chart || !data.length) return;
    const n = RANGES[range], len = data.length;
    if (!n || n >= len) chart.timeScale().fitContent();
    else chart.timeScale().setVisibleLogicalRange({ from: len - n - 0.5, to: len - 0.5 });
    oddNote();
  }

  function build() {
    const el = document.getElementById("stock-chart");
    if (!el || !data.length) return;
    if (!window.LightweightCharts) {
      message(`<div class="ui-error" role="alert"><strong>The chart couldn't load</strong>The charting script didn't arrive. Reload the page to try again; the figures below are unaffected.</div>`);
      return;
    }
    const LWC = window.LightweightCharts;
    const c = {
      up: css("--c-up", "#0B7A55"), down: css("--c-down", "#C23A28"), muted: css("--c-ink-muted", "#56636E"),
      grid: css("--c-hairline", "#DCE2E6"), panel: css("--c-panel", "#FFFFFF"), calc: css("--c-calc", "#3D47B8"),
    };
    if (chart) { chart.remove(); chart = null; }
    chart = LWC.createChart(el, {
      autoSize: true,
      layout: { background: { type: "solid", color: c.panel }, textColor: c.muted, fontSize: 12,
                fontFamily: "'IBM Plex Sans', system-ui, sans-serif", attributionLogo: true },
      grid: { vertLines: { visible: false }, horzLines: { color: c.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.26 } },
      timeScale: { borderVisible: false, rightOffset: 2, fixLeftEdge: true, fixRightEdge: true },
      crosshair: { mode: LWC.CrosshairMode.Normal },
      localization: { priceFormatter: (p) => p.toFixed(2) },
      handleScale: { axisPressedMouseMove: false },
    });
    candle = chart.addSeries(LWC.CandlestickSeries, {
      upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false,
      priceLineVisible: false, visible: mode === "candle",
    });
    line = chart.addSeries(LWC.LineSeries, { color: c.calc, lineWidth: 2, priceLineVisible: false, visible: mode === "line" });
    vol = chart.addSeries(LWC.HistogramSeries, { priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    candle.setData(data.filter((d) => d.open != null && d.high != null && d.low != null)
      .map((d) => ({ time: d.date, open: d.open, high: d.high, low: d.low, close: d.close })));
    line.setData(data.map((d) => ({ time: d.date, value: d.close })));
    vol.setData(data.map((d, i) => ({ d, i })).filter(({ d }) => d.volume != null).map(({ d, i }) => ({
      time: d.date, value: d.volume,
      color: rgba(i > 0 && d.close < data[i - 1].close ? c.down : c.up, 0.35),
    })));

    const byTime = new Map(data.map((d, i) => [d.date, i]));
    chart.subscribeCrosshairMove((p) => {
      if (!p || !p.time) { legend(null); return; }
      const key = typeof p.time === "string" ? p.time
        : `${p.time.year}-${String(p.time.month).padStart(2, "0")}-${String(p.time.day).padStart(2, "0")}`;
      legend(byTime.has(key) ? byTime.get(key) : null);
    });
    applyRange();
    legend(null);
  }

  function wireControls() {
    const ranges = document.getElementById("chart-range");
    // Phones get 3 months by default: 6 months of candles is ~2px each on a 390px screen.
    if (window.matchMedia && window.matchMedia("(max-width: 640px)").matches) range = "3M";
    if (ranges) ranges.querySelectorAll("button").forEach((x) => {
      const on = x.dataset.range === range;
      x.classList.toggle("active", on);
      x.setAttribute("aria-pressed", on ? "true" : "false");
    });
    setTitle();
    if (ranges) ranges.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      range = b.dataset.range;
      ranges.querySelectorAll("button").forEach((x) => { const on = x === b; x.classList.toggle("active", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
      applyRange();
    }));
    const modes = document.getElementById("chart-mode");
    if (modes) modes.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      mode = b.dataset.mode;
      modes.querySelectorAll("button").forEach((x) => { const on = x === b; x.classList.toggle("active", on); x.setAttribute("aria-pressed", on ? "true" : "false"); });
      if (candle) candle.applyOptions({ visible: mode === "candle" });
      if (line) line.applyOptions({ visible: mode === "line" });
    }));
  }

  window.initStockChart = async function (ticker) {
    wireControls();
    try {
      const d = await forecastJSON(ticker);
      data = (d.history || []).filter((x) => x && x.date && x.close != null);
      if (!data.length) {
        message(`<div class="ui-empty"><p>No daily prices are stored for ${ticker} yet.</p></div>`);
        return;
      }
      build();
      if (typeof _registerThemeRedraw === "function") _registerThemeRedraw("stockChart", build);
    } catch (e) {
      message(`<div class="ui-error" role="alert"><strong>Couldn't load the price history</strong>Check your connection and reload the page.</div>`);
    }
  };

  // --- sticky header offset and section tabs ---------------------------------------
  window.initStockPage = function () {
    const root = document.documentElement;
    const topbar = document.querySelector(".topbar");
    const setOffset = () => root.style.setProperty("--topbar-h", (topbar ? topbar.offsetHeight : 0) + "px");
    setOffset();
    window.addEventListener("resize", setOffset);

    const tabs = document.getElementById("stock-tabs");
    if (!tabs || !("IntersectionObserver" in window)) return;
    const links = Array.from(tabs.querySelectorAll("a[href^='#']"));
    const targets = links.map((a) => document.getElementById(a.getAttribute("href").slice(1))).filter(Boolean);
    const mark = (id) => links.forEach((a) => {
      const on = a.getAttribute("href") === `#${id}`;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
    });
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (seen) mark(seen.target.id);
    }, { rootMargin: "-35% 0px -55% 0px" });
    targets.forEach((t) => io.observe(t));
    // hide the forecast tab until that panel has something to show
    const fc = document.getElementById("forecast-panel");
    const fcLink = links.find((a) => a.getAttribute("href") === "#forecast-panel");
    if (fc && fcLink) {
      const sync = () => { fcLink.hidden = fc.style.display === "none"; };
      sync();
      new MutationObserver(sync).observe(fc, { attributes: true, attributeFilter: ["style"] });
    }
  };
})();
