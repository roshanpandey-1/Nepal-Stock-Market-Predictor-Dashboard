// Fills the shared My NEPSE summary (value, today's change, profit/loss, holdings) on the
// watchlist and alerts pages. The portfolio page fills the same tiles itself (account.js).
(function () {
  "use strict";
  if (!document.getElementById("pf-tiles") || document.getElementById("holdings-wrap")) return;
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  const rs = (v) => (v == null ? "—" : "Rs " + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  fetch("/api/me/portfolio", { credentials: "same-origin", headers: { Accept: "application/json" } })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((d) => {
      const t = d.totals || {};
      if (!t.count) {
        set("pf-value", "—"); set("pf-day", "—"); set("pf-pl", "—"); set("pf-count", "0");
        return;
      }
      set("pf-value", rs(t.value_ltp));
      set("pf-day", typeof _chgHTML === "function" ? _chgHTML(t.day_pct, t.day_pl) : rs(t.day_pl));
      set("pf-day-label", d.market_open === false ? "Change (last session)" : "Today's change");
      if (t.pl == null) { set("pf-pl", "—"); set("pf-pl-label", "Profit / loss (add buy prices)"); }
      else {
        set("pf-pl", typeof _chgHTML === "function" ? _chgHTML(t.pl_pct, t.pl) : rs(t.pl));
        set("pf-pl-label", t.cost_count < t.count ? `Profit / loss (${t.cost_count} of ${t.count})` : "Total profit / loss");
      }
      set("pf-count", String(t.count));
    })
    .catch(() => { set("pf-value", "—"); });
})();
