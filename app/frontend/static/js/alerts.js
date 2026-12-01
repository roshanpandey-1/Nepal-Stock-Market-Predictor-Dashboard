// Alerts page. Relies on account.js (acctApi, _esc, _wirePicker, _resolveSymbol).
async function initAlertsPage() {
  const list = document.getElementById("alert-list");
  if (!list) return;
  const form = document.getElementById("alert-form");
  const msg = document.getElementById("alert-msg");
  const kindSel = document.getElementById("alert-kind");
  const valueWrap = document.getElementById("alert-value-wrap");
  const valueInput = document.getElementById("alert-threshold");
  const catWrap = document.getElementById("alert-cat-wrap");
  const catSel = document.getElementById("alert-category");
  // The options are in the page itself, so the form works even if the list below fails to load.
  let kinds = [];
  try { kinds = JSON.parse(document.getElementById("alert-kinds").textContent); } catch (e) { kinds = []; }

  _wirePicker("alert-ticker", "alert-ticker-results", (row) => { form.ticker.value = row.t; kindSel.focus(); });

  function syncKind() {
    const k = kinds.find((x) => x.kind === kindSel.value);
    if (!k) return;
    valueWrap.hidden = !k.needs_value;
    document.getElementById("alert-value-label").textContent =
      k.unit === "Rs" ? "Price (Rs)" : k.unit === "%" ? "Percent" : k.unit === "x" ? "Times average" : "Level";
    valueInput.value = k.default == null ? "" : k.default;
    valueInput.required = k.needs_value;
    catWrap.hidden = k.kind !== "announcement";
  }
  kindSel.addEventListener("change", syncKind);

  async function load() {
    try {
      const d = await acctApi("/api/me/alerts");
      document.getElementById("alert-email").textContent = d.email;
      document.getElementById("alert-count").textContent = `${d.alerts.length} of ${d.max}`;
      if (!d.alerts.length) {
        list.innerHTML = `<p class="text-dim mb-0">No alerts yet. Add one above, for example <em>NABIL closes at or above a price</em>.</p>`;
        return;
      }
      list.innerHTML = `<div class="table-scroll"><table class="data-table an-table stack-sm"><thead><tr><th>Stock</th><th>Alert when</th>
        <th>Status</th><th>Last alert</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>
        ${d.alerts.map((a) => `<tr>
          <td class="stack-head"><a href="/stock/${encodeURIComponent(a.ticker)}">${_esc(a.ticker)}</a></td>
          <td class="stack-full" data-label="Alert when">${_esc(a.description)}</td>
          <td data-label="Status">${!a.active ? `<span class="text-dim">Paused</span>`
              : a.met_now ? `<span title="It is true now, so you will be emailed after it stops being true and becomes true again">Met now, waiting to re-arm</span>`
              : `<span>Watching</span>`}</td>
          <td class="text-dim" data-label="Last alert">${a.last_fired ? `${_esc(a.last_fired)}` : "Never"}</td>
          <td class="num text-nowrap stack-actions">
            <button class="btn-link-sm" data-toggle="${a.id}" data-active="${a.active ? 1 : 0}" aria-label="${a.active ? "Pause" : "Resume"} alert for ${_esc(a.ticker)}: ${_esc(a.description)}">${a.active ? "Pause" : "Resume"}</button>
            <button class="btn-x" data-del="${a.id}" data-desc="${_esc(a.ticker)} ${_esc(a.description)}" title="Delete alert" aria-label="Delete alert for ${_esc(a.ticker)}: ${_esc(a.description)}">✕</button>
          </td></tr>`).join("")}</tbody></table></div>`;
    } catch (e) {
      list.innerHTML = `<p class="text-dim mb-0">${_esc(e.message)}</p>`;
    }
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msg.textContent = ""; msg.className = "form-msg";
    const btn = document.getElementById("alert-submit");
    btn.disabled = true;
    try {
      const ticker = await _resolveSymbol(form.ticker.value);
      if (!ticker) throw new Error("Pick a stock first.");
      await acctApi("/api/me/alerts", { method: "POST", body: {
        ticker, kind: kindSel.value, threshold: valueInput.value, category: catSel.value } });
      form.ticker.value = "";
      msg.textContent = "Alert added."; msg.className = "form-msg ok";
      await load();
    } catch (err) { msg.textContent = err.message; msg.className = "form-msg error"; }
    btn.disabled = false;
  });

  list.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-toggle]");
    const d = e.target.closest("[data-del]");
    try {
      if (t) {
        await acctApi(`/api/me/alerts/${t.dataset.toggle}`, { method: "PATCH", body: { active: t.dataset.active !== "1" } });
      } else if (d && await confirmAction({ title: "Delete this alert?", confirmLabel: "Delete alert",
        body: `You'll stop getting emails for: ${d.dataset.desc}.` })) {
        await acctApi(`/api/me/alerts/${d.dataset.del}`, { method: "DELETE" });
      } else return;
      await load();
    } catch (err) { msg.textContent = err.message; msg.className = "form-msg error"; }
  });

  syncKind();
  load();
}
