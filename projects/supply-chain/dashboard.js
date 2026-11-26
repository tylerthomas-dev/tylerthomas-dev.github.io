/**
 * Supply Chain Intelligence Dashboard — UI layer.
 * All calculations live in metrics.js (pure, unit-tested); this file only
 * wires filters → metrics → charts/tables.
 */
import { initChrome, downloadText, toast, highlightSQL, copyText, escapeHTML } from "../../assets/js/site.js";
import { revealOnScroll } from "../../assets/js/animations.js";
import { loadChart, palette, axes, track, fmt, alpha, barLabels } from "../../assets/js/charts.js";
import * as M from "./metrics.js";

initChrome();
revealOnScroll();

const $ = (s) => document.querySelector(s);
const DATA_URL = new URL("../../data/supply_chain_orders.json", import.meta.url);
const SQL_URL = new URL("./analysis.sql", import.meta.url);
const icon = (name) => `<svg aria-hidden="true"><use href="../../assets/images/icons/sprite.svg#i-${name}"/></svg>`;

const els = {
  region: $("#f-region"), warehouse: $("#f-warehouse"), supplier: $("#f-supplier"),
  category: $("#f-category"), from: $("#f-from"), to: $("#f-to"),
};
let D, bounds, Chart;
const charts = {};
let current = new Uint32Array();

/* ---------------- Filters ---------------- */
function option(sel, values, keepFirst = true) {
  const first = keepFirst ? sel.options[0].outerHTML : "";
  sel.innerHTML = first + values.map((v) => `<option value="${escapeHTML(v)}">${escapeHTML(v)}</option>`).join("");
}
function populateWarehouses() {
  const r = els.region.value;
  const list = D.dicts.warehouse.filter((w) => !r || D.meta.warehouse_region[w] === r);
  const prev = els.warehouse.value;
  option(els.warehouse, list);
  els.warehouse.value = list.includes(prev) ? prev : "";
}
function readFilters() {
  return {
    region: els.region.value, warehouse: els.warehouse.value, supplier: els.supplier.value,
    category: els.category.value, from: els.from.value, to: els.to.value,
  };
}
function writeURL(f) {
  const p = new URLSearchParams();
  Object.entries(f).forEach(([k, v]) => v && p.set(k, v));
  const qs = p.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}
function readURL() {
  const p = new URLSearchParams(location.search);
  if (p.get("region") && D.dicts.region.includes(p.get("region"))) els.region.value = p.get("region");
  populateWarehouses();
  for (const k of ["warehouse", "supplier", "category"]) {
    const v = p.get(k);
    if (v && [...els[k].options].some((o) => o.value === v)) els[k].value = v;
  }
  for (const k of ["from", "to"]) {
    const v = p.get(k);
    if (v && /^\d{4}-\d{2}-\d{2}$/.test(v)) els[k].value = v;
  }
}
function validDates() {
  const ok = !els.from.value || !els.to.value || els.from.value <= els.to.value;
  els.from.setAttribute("aria-invalid", String(!ok));
  els.to.setAttribute("aria-invalid", String(!ok));
  return ok;
}

/* ---------------- Rendering ---------------- */
function renderKpis(k) {
  const set = (key, v) => { const el = document.querySelector(`[data-kpi="${key}"]`); if (el) el.textContent = v; };
  set("orders", fmt.int(k.orders));
  set("value", fmt.money(k.value));
  set("otd", fmt.pct(k.onTimeRate));
  set("late", fmt.pct(k.lateRate));
  set("fulfil", k.avgFulfilment == null ? "—" : k.avgFulfilment.toFixed(1) + " days");
  set("risk", fmt.pct(k.atRiskRate));
}

/** "Nov ’24" for the first bar and each January, otherwise "Feb". */
function monthTick(m, i) {
  const [y, mo] = m.split("-");
  const name = new Date(Date.UTC(+y, +mo - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return mo === "01" || i === 0 ? `${name} ’${y.slice(2)}` : name;
}

function ensureCharts() {
  const p = palette();
  charts.monthly = track(new Chart($("#c-monthly"), {
    type: "bar",
    data: { labels: [], datasets: [{ label: "Orders", data: [], backgroundColor: p.s1, maxBarThickness: 22, borderRadius: 4 }] },
    options: {
      scales: axes({ yFormat: fmt.int }),
      plugins: {
        tooltip: {
          callbacks: {
            title: (items) => items[0].label,
            label: (c) => ` ${fmt.int(c.raw)} orders`,
            afterLabel: (c) => {
              const m = charts.monthly.$series[c.dataIndex];
              return [` Value ${fmt.money(m.value)}`, ` On-time ${fmt.pct(m.onTimeRate)}`];
            },
          },
        },
      },
    },
  }), (c, p) => { c.data.datasets[0].backgroundColor = p.s1; });

  charts.otd = track(new Chart($("#c-otd"), {
    type: "line",
    data: { labels: [], datasets: [{ label: "On-time rate", data: [], borderColor: p.s1, backgroundColor: alpha(p.s1, 0.1), fill: true, tension: 0.3, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: p.s1, pointBorderColor: p.surface, pointBorderWidth: 2 }] },
    options: {
      interaction: { mode: "index", intersect: false },
      scales: axes({ yFormat: (v) => Math.round(v * 100) + "%", yMin: 0.6, yMax: 1 }),
      plugins: { tooltip: { callbacks: { label: (c) => ` On-time ${fmt.pct(c.raw)}` } } },
    },
  }), (c, p) => Object.assign(c.data.datasets[0], { borderColor: p.s1, backgroundColor: alpha(p.s1, 0.1), pointBackgroundColor: p.s1, pointBorderColor: p.surface }));
  charts.otd.options.scales.y.beginAtZero = false;

  charts.wh = track(new Chart($("#c-wh"), {
    type: "bar",
    data: { labels: [], datasets: [{ label: "On-time rate", data: [], backgroundColor: p.s1, maxBarThickness: 16, borderRadius: 4 }] },
    plugins: [barLabels],
    options: {
      indexAxis: "y",
      layout: { padding: { right: 44 } },
      scales: axes({ horizontal: true, yFormat: (v) => Math.round(v * 100) + "%", yMax: 1 }),
      onClick: (_e, items) => {
        if (!items.length) return;
        const name = charts.wh.data.labels[items[0].index];
        els.warehouse.value = els.warehouse.value === name ? "" : name;
        update();
      },
      onHover: (e, items) => { e.native.target.style.cursor = items.length ? "pointer" : "default"; },
      plugins: {
        barLabels: { format: (v) => fmt.pct(v) },
        tooltip: { callbacks: { label: (c) => {
          const w = charts.wh.$rows[c.dataIndex];
          return [` On-time ${fmt.pct(w.onTimeRate)}`, ` Avg fulfilment ${w.avgFulfilment.toFixed(1)} days`, ` ${fmt.int(w.orders)} orders`];
        } } },
      },
    },
  }), (c, p) => {
    const sel = els.warehouse.value;
    c.data.datasets[0].backgroundColor = c.data.labels.map((l) => (!sel || l === sel ? p.s1 : alpha(p.s1, 0.35)));
  });

  charts.risk = track(new Chart($("#c-risk"), {
    type: "bar",
    data: { labels: ["Critical", "Low", "Healthy"], datasets: [{ label: "Late rate", data: [], backgroundColor: [p.bad, p.warn, p.good], maxBarThickness: 48, borderRadius: 4 }] },
    plugins: [barLabels],
    options: {
      layout: { padding: { top: 18 } },
      scales: axes({ yFormat: (v) => Math.round(v * 100) + "%" }),
      plugins: {
        barLabels: { format: (v) => fmt.pct(v) },
        tooltip: { callbacks: { label: (c) => {
          const r = charts.risk.$rows[c.dataIndex];
          return [` Late ${fmt.pct(r.lateRate)}`, ` ${fmt.int(r.orders)} orders (${fmt.int(r.delivered)} delivered)`];
        } } },
      },
    },
  }), (c, p) => { c.data.datasets[0].backgroundColor = [p.bad, p.warn, p.good]; });

  charts.cat = track(new Chart($("#c-cat"), {
    type: "bar",
    data: { labels: [], datasets: [{ label: "Late rate", data: [], backgroundColor: p.s1, maxBarThickness: 16, borderRadius: 4 }] },
    plugins: [barLabels],
    options: {
      indexAxis: "y",
      layout: { padding: { right: 44 } },
      scales: axes({ horizontal: true, yFormat: (v) => Math.round(v * 100) + "%" }),
      plugins: {
        barLabels: { format: (v) => fmt.pct(v) },
        tooltip: { callbacks: { label: (c) => {
          const r = charts.cat.$rows[c.dataIndex];
          return [` Late ${fmt.pct(r.lateRate)}`, ` ${fmt.int(r.delivered)} delivered`, r.avgDaysLate ? ` ${r.avgDaysLate.toFixed(1)} days late on average` : ""];
        } } },
      },
    },
  }), (c, p) => { c.data.datasets[0].backgroundColor = p.s1; });
}

function renderCharts(idx) {
  const p = palette();
  const ms = M.monthlySeries(D, idx);
  charts.monthly.$series = ms;
  charts.monthly.data.labels = ms.map((m, i) => monthTick(m.month, i));
  charts.monthly.data.datasets[0].data = ms.map((m) => m.orders);
  charts.monthly.options.plugins.tooltip.callbacks.title = (items) => {
    const m = ms[items[0].dataIndex].month;
    const [y, mo] = m.split("-");
    return new Date(Date.UTC(+y, +mo - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  };
  charts.monthly.update();

  const otdRows = ms.filter((m) => m.delivered >= 5);
  charts.otd.data.labels = otdRows.map((m, i) => monthTick(m.month, i));
  charts.otd.data.datasets[0].data = otdRows.map((m) => m.onTimeRate);
  const lo = Math.min(...otdRows.map((m) => m.onTimeRate), 0.8);
  charts.otd.options.scales.y.min = Math.max(0, Math.floor((lo - 0.05) * 20) / 20);
  charts.otd.update();

  const wh = M.groupBy(D, idx, "warehouse", "warehouse").filter((w) => w.delivered > 0).sort((a, b) => b.onTimeRate - a.onTimeRate);
  charts.wh.$rows = wh;
  charts.wh.data.labels = wh.map((w) => w.name);
  charts.wh.data.datasets[0].data = wh.map((w) => w.onTimeRate);
  const sel = els.warehouse.value;
  charts.wh.data.datasets[0].backgroundColor = wh.map((w) => (!sel || w.name === sel ? p.s1 : alpha(p.s1, 0.35)));
  charts.wh.update();

  const ri = M.riskImpact(D, idx);
  charts.risk.$rows = ri;
  charts.risk.data.datasets[0].data = ri.map((r) => r.lateRate);
  charts.risk.update();
  $("#risk-legend").innerHTML = ri.map((r) => {
    const cls = r.tier === "Critical" ? "bad" : r.tier === "Low" ? "warn" : "good";
    return `<li><span class="status status--${cls}">${r.tier}</span>&nbsp;${fmt.int(r.orders)} orders</li>`;
  }).join("");

  const cats = M.groupBy(D, idx, "category", "product_category").filter((c) => c.delivered > 0).sort((a, b) => b.lateRate - a.lateRate);
  charts.cat.$rows = cats;
  charts.cat.data.labels = cats.map((c) => c.name);
  charts.cat.data.datasets[0].data = cats.map((c) => c.lateRate);
  charts.cat.update();
}

function renderSuppliers(idx) {
  const rows = M.supplierRanking(D, idx);
  const tbody = $("#t-suppliers tbody");
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="8">No supplier has ${M.MIN_SUPPLIER_DELIVERIES}+ deliveries in this filter.</td></tr>`;
    return;
  }
  const sel = els.supplier.value;
  tbody.innerHTML = rows.map((r) => {
    const tierCls = r.tier === "Preferred" ? "good" : r.tier === "Monitor" ? "warn" : "bad";
    const vs = (r.vsAvg >= 0 ? "+" : "−") + (Math.abs(r.vsAvg) * 100).toFixed(1) + " pts";
    return `<tr class="is-clickable${sel === r.name ? " is-selected" : ""}" tabindex="0" data-supplier="${escapeHTML(r.name)}" title="Click to filter to ${escapeHTML(r.name)}">
      <td>#${r.rank}</td><td><b>${escapeHTML(r.name)}</b></td><td class="num">${fmt.int(r.delivered)}</td>
      <td><span class="meter"><span class="meter__track"><span class="meter__fill" style="width:${(r.onTimeRate * 100).toFixed(1)}%"></span></span><b>${fmt.pct(r.onTimeRate)}</b></span></td>
      <td class="num">${vs}</td><td class="num">${r.avgDaysLate == null ? "—" : r.avgDaysLate.toFixed(1)}</td>
      <td class="num">${r.avgFulfilment.toFixed(1)} d</td><td><span class="status status--${tierCls}">${r.tier}</span></td></tr>`;
  }).join("");
}

function renderInsights(idx) {
  const list = M.insights(D, idx);
  const ic = { bad: "alert", warn: "alert", info: "spark" };
  $("#insights").innerHTML = list.map((i) =>
    `<li class="insight insight--${i.level}"><span class="insight__icon">${icon(ic[i.level] || "info")}</span><div><b>${escapeHTML(i.title)}</b><p>${escapeHTML(i.text)}</p></div></li>`
  ).join("");
}

function renderRows(idx) {
  const n = Math.min(25, idx.length);
  const out = [];
  for (let j = idx.length - 1; j >= idx.length - n; j--) out.push(M.rowObject(D, idx[j]));
  $("#rows-sub").textContent = idx.length
    ? `Most recent ${n} of ${fmt.int(idx.length)} orders in the current filter. Use Export CSV for all rows.`
    : "No orders match the current filters.";
  const st = { Delivered: "good", "In Transit": "warn", Backordered: "bad", Cancelled: "bad" };
  const rk = { Critical: "bad", Low: "warn", Healthy: "good" };
  $("#t-rows tbody").innerHTML = out.map((r) => {
    const late = r.actual_delivery_date && r.actual_delivery_date > r.promised_delivery_date;
    return `<tr><td class="mono">${r.order_id}</td><td>${r.order_date}</td><td>${escapeHTML(r.warehouse)}</td><td>${escapeHTML(r.supplier)}</td>
    <td>${escapeHTML(r.product_category)}</td><td class="num">${fmt.int(r.quantity)}</td><td class="num">$${Number(r.order_value).toLocaleString("en-US", { minimumFractionDigits: 2 })}</td>
    <td>${r.promised_delivery_date}</td><td>${r.actual_delivery_date || "—"}${late ? ' <span class="status status--bad">late</span>' : ""}</td>
    <td><span class="status status--${st[r.fulfillment_status]}">${r.fulfillment_status}</span></td>
    <td><span class="status status--${rk[r.inventory_risk]}">${r.inventory_risk}</span></td></tr>`;
  }).join("");
}

let renderGen = 0;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** Filters → KPIs immediately; charts and tables in later tasks so no single task blocks input. */
async function update() {
  if (!validDates()) {
    $("#count").innerHTML = `<b>Invalid range:</b> “From” must be on or before “To”.`;
    return;
  }
  const gen = ++renderGen;
  const f = readFilters();
  writeURL(f);
  current = M.filterIndices(D, f);
  const k = M.computeKpis(D, current);
  $("#count").innerHTML = `Showing <b>${fmt.int(current.length)}</b> of ${fmt.int(D.n)} orders · ${fmt.int(k.delivered)} delivered · ${fmt.int(k.inTransit + k.backordered)} open · ${fmt.int(k.cancelled)} cancelled`;
  renderKpis(k);
  await nextFrame(); if (gen !== renderGen) return;
  renderCharts(current);
  await nextFrame(); if (gen !== renderGen) return;
  renderSuppliers(current);
  renderInsights(current);
  renderRows(current);
}

function reset() {
  Object.values(els).forEach((el) => { el.value = ""; });
  populateWarehouses();
  update();
  toast("Filters reset");
}

/* ---------------- SQL viewer ---------------- */
async function initSQL() {
  const tabs = $("#sql-tabs"), code = $("#sql-code");
  try {
    const text = await (await fetch(SQL_URL)).text();
    const parts = text.split(/^-- name:\s*(\w+)\s*$/m);
    const queries = [];
    for (let i = 1; i < parts.length; i += 2) queries.push([parts[i], parts[i + 1].trim()]);
    let active = 0;
    const show = (i) => {
      active = i;
      [...tabs.children].forEach((t, j) => { t.setAttribute("aria-selected", String(j === i)); t.tabIndex = j === i ? 0 : -1; });
      code.innerHTML = `<code>${highlightSQL(queries[i][1])}</code>`;
      code.setAttribute("aria-labelledby", tabs.children[i].id);
    };
    tabs.innerHTML = queries.map(([name], i) => `<button class="tab" role="tab" id="tab-${name}" aria-controls="sql-code" type="button">${name}</button>`).join("");
    [...tabs.children].forEach((t, i) => t.addEventListener("click", () => show(i)));
    tabs.addEventListener("keydown", (e) => {
      if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
      const n = (active + (e.key === "ArrowRight" ? 1 : -1) + queries.length) % queries.length;
      show(n); tabs.children[n].focus();
    });
    $("#sql-copy").addEventListener("click", () => copyText(queries[active][1]));
    show(1);
  } catch {
    code.textContent = "Could not load analysis.sql — view it on GitHub.";
  }
}

/* ---------------- Boot ---------------- */
async function boot() {
  try {
    const [json, C] = await Promise.all([fetch(DATA_URL).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); }), loadChart()]);
    Chart = C;
    D = M.decode(json);
  } catch (e) {
    $("#count").textContent = "The dataset could not be loaded. Please refresh, or download the CSV above.";
    console.error(e);
    return;
  }
  bounds = M.dateBounds(D);
  option(els.region, D.dicts.region);
  option(els.supplier, D.dicts.supplier);
  option(els.category, D.dicts.product_category);
  for (const el of [els.from, els.to]) { el.min = bounds.minISO; el.max = bounds.maxISO; }
  els.from.placeholder = bounds.minISO; els.to.placeholder = bounds.maxISO;
  readURL();
  ensureCharts();

  els.region.addEventListener("change", () => { populateWarehouses(); update(); });
  for (const k of ["warehouse", "supplier", "category", "from", "to"]) els[k].addEventListener("change", update);
  $("#reset").addEventListener("click", reset);
  $("#export").addEventListener("click", () => {
    if (!current.length) { toast("Nothing to export — no rows match"); return; }
    const f = readFilters();
    const tag = [f.region, f.warehouse, f.supplier, f.category].filter(Boolean).join("_").replace(/[^\w]+/g, "-").toLowerCase();
    downloadText(`supply-chain-orders${tag ? "_" + tag : ""}.csv`, M.toCSV(D, current));
    toast(`Exported ${fmt.int(current.length)} rows`);
  });
  $("#t-suppliers tbody").addEventListener("click", (e) => {
    const tr = e.target.closest("tr[data-supplier]");
    if (!tr) return;
    els.supplier.value = els.supplier.value === tr.dataset.supplier ? "" : tr.dataset.supplier;
    update();
  });
  $("#t-suppliers tbody").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("tr[data-supplier]")) { e.preventDefault(); e.target.click(); }
  });
  update();
}

boot();
initSQL();
