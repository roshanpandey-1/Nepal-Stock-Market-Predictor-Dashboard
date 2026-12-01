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

  const shortDay = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
    return m ? `${+m[3]} ${["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][+m[2] - 1]}` : "";
  };
  const chg = (pct, pts) => (typeof _chgHTML === "function" ? _chgHTML(pct, pts) : "");

  // --- Watchlist: the three biggest moves today -------------------------------
  async function loadWatchlist() {
    const body = document.getElementById("wl-card-body");
    if (!body) return;
    try {
      const r = await fetch("/api/me/watchlist", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(r.status);
      const all = (await r.json()).items || [];
      const items = all.filter((i) => i.change_pct != null);
      if (!all.length) {
        body.innerHTML = `<p class="ys-empty">You aren't following any stocks yet.</p>
          <a class="ys-foot" href="/watchlist">Add stocks to your watchlist</a>`;
        return;
      }
      items.sort((a, b) => Math.abs(b.change_pct) - Math.abs(a.change_pct));
      body.innerHTML = `<div class="ys-head">Biggest moves today</div>${items.length ? `<ul class="ys-list">${items.slice(0, 3).map((i) =>
        `<li><a href="/stock/${encodeURIComponent(i.ticker)}" title="${esc(i.name || "")}">${esc(i.ticker)}</a>
          <span class="num">${i.ltp == null ? "—" : Number(i.ltp).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>${chg(i.change_pct)}</li>`).join("")}</ul>`
        : `<p class="ys-empty">None of them has traded today.</p>`}
        <a class="ys-foot" href="/watchlist">All ${all.length} in your watchlist</a>`;
    } catch (e) {
      body.innerHTML = `<p class="ys-empty">Couldn't load your watchlist. <a href="/watchlist">Open it</a></p>`;
    }
  }

  // --- Alerts: how many are on, and the last one that fired ----------------------
  async function loadAlerts() {
    const body = document.getElementById("al-card-body");
    if (!body) return;
    try {
      const r = await fetch("/api/me/alerts", { credentials: "same-origin", headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(r.status);
      const alerts = (await r.json()).alerts || [];
      if (!alerts.length) {
        body.innerHTML = `<p class="ys-empty">No alerts set. You'll get an email when a stock meets a condition you choose.</p>
          <a class="ys-foot" href="/alerts">Create an alert</a>`;
        return;
      }
      const active = alerts.filter((a) => a.active).length;
      const fired = alerts.filter((a) => a.last_fired).sort((a, b) => String(b.last_fired).localeCompare(String(a.last_fired)))[0];
      body.innerHTML = `<div class="ys-head">${active} of ${alerts.length} switched on</div>
        <p class="ys-line" title="${fired ? esc(`${fired.ticker} ${fired.description || ""}`) : ""}">${fired
          ? `Last emailed ${esc(shortDay(fired.last_fired))}: <a href="/stock/${encodeURIComponent(fired.ticker)}">${esc(fired.ticker)}</a> ${esc(fired.description || "")}`
          : "None has fired yet."}</p>
        <a class="ys-foot" href="/alerts">Manage alerts</a>`;
    } catch (e) {
      body.innerHTML = `<p class="ys-empty">Couldn't load your alerts. <a href="/alerts">Open them</a></p>`;
    }
  }

  // --- Gainers / losers switch (phones show one list at a time) ------------------
  const grid = document.getElementById("movers-grid");
  if (grid) grid.querySelectorAll(".movers-switch button").forEach((btn) => btn.addEventListener("click", () => {
    grid.dataset.show = btn.dataset.show;
    grid.querySelectorAll(".movers-switch button").forEach((b) => {
      const on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }));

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
        body.innerHTML = `<p class="ys-empty">You haven't added any holdings yet.</p>
          <a class="ys-foot" href="/portfolio">Add a holding</a>`;
        return;
      }
      const t = d.totals || {};
      // the server's figure, so the dashboard and the portfolio page agree (QA BUG-08)
      const pct = t.day_pct;
      body.innerHTML = `<div class="ys-head">Portfolio value at last traded price</div>
        <div class="pf-value">${money(t.value_ltp)}</div>
        <div class="pf-day">${typeof _chgHTML === "function" ? _chgHTML(pct, t.day_pl) : ""} <span class="text-dim">today</span></div>
        <div class="pf-sub">${d.market_open === false ? "Market closed" : "Live prices"}</div>
        <a class="ys-foot" href="/portfolio">All ${rows.length} holding${rows.length === 1 ? "" : "s"} in your portfolio</a>`;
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
      const asof = document.getElementById("news-asof");
      if (asof && d.updated_at) asof.textContent = `Collected ${shortDay(d.updated_at)}`;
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

  // --- Your stocks tabs: Portfolio / Watchlist / Alerts (arrow keys move between them)
  const ysTabs = Array.from(document.querySelectorAll(".ys-tabs [role=tab]"));
  function showYs(tab, focus) {
    ysTabs.forEach((t) => {
      const on = t === tab;
      t.classList.toggle("active", on);
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  }
  ysTabs.forEach((t, i) => {
    t.addEventListener("click", () => showYs(t));
    t.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
      if (step) { e.preventDefault(); showYs(ysTabs[(i + step + ysTabs.length) % ysTabs.length], true); }
    });
  });

  greet();
  loadPortfolio();
  loadWatchlist();
  loadAlerts();
  loadNews();
})();
