// Dashboard-only behaviour: greeting, portfolio summary, latest news, shortcuts.
// Live market panels (indices, chart, breadth, sectors, most active) are drawn
// by charts.js from /api/live; this file listens for its "nepse:live" event.
(function () {
  "use strict";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (v) => (v == null || isNaN(v) ? "—"
    : "Rs " + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

  // --- Greeting, by the hour in Nepal ---------------------------------------
  function nptHour() {
    try {
      return parseInt(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kathmandu", hour: "numeric", hourCycle: "h23" }).format(new Date()), 10);
    } catch (e) { return null; }
  }
  function greet() {
    const h1 = document.getElementById("dash-greeting");
    if (!h1) return;
    const h = nptHour();
    if (h == null || isNaN(h)) return;
    const part = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
    const name = h1.dataset.name;
    h1.textContent = name ? `${part}, ${name}` : part;
  }

  document.addEventListener("nepse:live", (e) => {
    const d = e.detail;
    const sub = document.getElementById("dash-hello-sub");
    if (!sub) return;
    if (!d || !d.available) {
      sub.textContent = "Live NEPSE data isn't reachable right now, so the figures below are from the last completed session.";
    } else if (d.market_open === true) {
      sub.textContent = "NEPSE is open. Prices, breadth and sector indices below update about once a minute.";
    } else if (d.market_open === false) {
      sub.textContent = "NEPSE is closed. The figures below are the latest session's closing values.";
    }
  });

  // --- Portfolio summary (signed in) ----------------------------------------
  async function loadPortfolio() {
    const body = document.getElementById("pf-card-body");
    if (!body) return;
    try {
      const r = await fetch("/api/me/portfolio", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      const rows = d.holdings || [];
      if (!rows.length) {
        body.innerHTML = `<p class="pf-empty">You haven't added any holdings yet.</p>
          <div class="pf-actions"><a class="btn-primary-nepse sm" href="/portfolio">Add a holding</a></div>`;
        return;
      }
      const t = d.totals || {};
      const base = t.value_lcp;
      const pct = base ? (t.day_pl / base) * 100 : null;
      body.innerHTML = `<div class="label text-dim" style="font-size:var(--fs-label)">Value at last traded price</div>
        <div class="pf-value">${money(t.value_ltp)}</div>
        <div class="pf-day">${typeof _chgHTML === "function" ? _chgHTML(pct, t.day_pl) : ""} <span class="text-dim">today</span></div>
        <div class="pf-sub">${rows.length} holding${rows.length === 1 ? "" : "s"} · ${d.market_open === false ? "market closed" : "live prices"}</div>`;
    } catch (e) {
      body.innerHTML = `<div class="ui-error" role="alert"><strong>Couldn't load your portfolio</strong>Open the portfolio page to try again.</div>`;
    }
  }

  // --- Latest news ----------------------------------------------------------------
  async function loadNews() {
    const list = document.getElementById("dash-news");
    if (!list) return;
    try {
      const r = await fetch("/api/news?limit=5");
      const d = await r.json();
      const items = (d.items || []).slice(0, 5);
      if (!items.length) {
        list.innerHTML = `<li class="ui-empty" style="display:block">No news collected yet.</li>`;
        return;
      }
      list.innerHTML = items.map((n) => {
        const safeUrl = /^https?:\/\//i.test(n.url || "") ? n.url : null;
        const title = safeUrl
          ? `<a class="title" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>`
          : `<span class="title">${esc(n.title)}</span>`;
        const tick = n.ticker ? `<a href="/stock/${encodeURIComponent(n.ticker)}">${esc(n.ticker)}</a> · ` : "";
        return `<li><span class="bullet" aria-hidden="true"></span>${title}<time datetime="${esc(n.date)}">${esc(n.date)}</time>
          <span class="meta">${tick}${esc(n.category_label || "")}</span></li>`;
      }).join("");
    } catch (e) {
      list.innerHTML = `<li style="display:block"><div class="ui-error" role="alert"><strong>Couldn't load the news</strong>The full list is on the news page.</div></li>`;
    }
  }

  // "Find a stock" focuses the search box in the top bar
  const quick = document.getElementById("quick-search");
  if (quick) quick.addEventListener("click", () => {
    const input = document.getElementById("nav-search-input");
    if (!input) return;
    window.scrollTo({ top: 0, behavior: "smooth" });
    input.focus();
  });

  greet();
  loadPortfolio();
  loadNews();
})();
