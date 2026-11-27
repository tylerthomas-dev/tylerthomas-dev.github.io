// Supply chain metrics: browser engine must match the Python reference KPIs exactly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as M from "../../projects/supply-chain/metrics.js";

const root = new URL("../../", import.meta.url);
const D = M.decode(JSON.parse(readFileSync(new URL("data/supply_chain_orders.json", root))));
const REF = JSON.parse(readFileSync(new URL("data/supply_chain_kpis.json", root)));
const ALL = M.filterIndices(D, {});

test("unfiltered KPIs equal the pandas reference", () => {
  const k = M.computeKpis(D, ALL);
  assert.equal(k.orders, REF.total_orders);
  assert.equal(k.value, REF.total_order_value);
  assert.equal(k.delivered, REF.delivered_orders);
  assert.ok(Math.abs(k.onTimeRate - REF.on_time_rate) < 1e-6);
  assert.ok(Math.abs(k.lateRate - REF.late_rate) < 1e-6);
  assert.ok(Math.abs(k.avgFulfillment - REF.avg_fulfillment_days) < 1e-6);
  assert.equal(k.lowStock, REF.low_stock_orders);
  assert.equal(k.backordered, REF.status_counts.Backordered);
  assert.equal(k.inTransit, REF.status_counts["In Transit"]);
  assert.equal(k.cancelled, REF.status_counts.Cancelled);
});

test("supplier ranking order matches pandas", () => {
  const js = M.supplierRanking(D, ALL).map((r) => r.name);
  assert.deepEqual(js, REF.supplier_ranking.map((r) => r.supplier));
});

test("filters combine and always partition the data", () => {
  const regions = D.dicts.region.map((region) => M.filterIndices(D, { region }).length);
  assert.equal(regions.reduce((a, b) => a + b, 0), D.n);
  const one = M.filterIndices(D, { region: "US South", supplier: "Meridian Electronics", from: "2025-06-01", to: "2025-12-31" });
  for (const i of one) {
    assert.equal(D.dicts.region[D.region[i]], "US South");
    assert.equal(D.dicts.supplier[D.supplier[i]], "Meridian Electronics");
    const d = M.isoDate(D.base, D.orderDate[i]);
    assert.ok(d >= "2025-06-01" && d <= "2025-12-31");
  }
  assert.ok(one.length > 0 && one.length < D.n);
});

test("KPIs recalculate for a filter (and differ from the total)", () => {
  const k = M.computeKpis(D, M.filterIndices(D, { warehouse: "Dallas DC" }));
  const all = M.computeKpis(D, ALL);
  assert.ok(k.orders < all.orders);
  assert.notEqual(k.onTimeRate, all.onTimeRate);
});

test("empty filter result is handled without NaN", () => {
  const k = M.computeKpis(D, M.filterIndices(D, { from: "2030-01-01" }));
  assert.equal(k.orders, 0);
  assert.equal(k.onTimeRate, null);
  assert.equal(M.insights(D, new Uint32Array())[0].title, "Not enough data");
});

test("monthly series sums to the filtered total", () => {
  const ms = M.monthlySeries(D, ALL);
  assert.equal(ms.reduce((s, m) => s + m.orders, 0), D.n);
  assert.equal(ms.length, 24);
});

test("insights are derived from data and change with the filter", () => {
  const a = M.insights(D, ALL).map((i) => i.text).join("|");
  const b = M.insights(D, M.filterIndices(D, { region: "Western Canada" })).map((i) => i.text).join("|");
  assert.ok(a.length > 100);
  assert.notEqual(a, b);
});

test("CSV export reproduces the source CSV row-for-row (+ derived low_stock column)", () => {
  const src = readFileSync(new URL("data/supply_chain_orders.csv", root), "utf8").trimEnd().split("\n");
  const out = M.toCSV(D, ALL).trimEnd().split("\n");
  assert.equal(out.length, src.length);
  assert.equal(out[0], src[0] + ",low_stock");
  for (let i = 1; i < src.length; i++) assert.ok(out[i].startsWith(src[i] + ","), `row ${i}`);
});

test("low-stock impact: groups partition the orders and late shares sum to 100%", () => {
  const [low, ok] = M.stockImpact(D, ALL);
  assert.equal(low.orders + ok.orders, D.n);
  assert.equal(low.orders, REF.low_stock_orders);
  assert.ok(Math.abs(low.shareOfLate + ok.shareOfLate - 1) < 1e-12);
  assert.ok(low.lateRate > 2 * ok.lateRate); // the headline finding
});
