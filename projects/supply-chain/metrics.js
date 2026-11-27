/**
 * Supply Chain Intelligence — metrics engine (pure functions, no DOM).
 *
 * Works on the dictionary-encoded columnar JSON written by generate_data.py.
 * Every KPI is recomputed from raw order rows for the current filter, using
 * the same definitions as analysis.sql and generate_data.compute_kpis():
 *
 *   total orders        COUNT(*) of filtered orders (all statuses)
 *   total order value   SUM(order_value) excluding Cancelled
 *   on-time rate        Delivered with actual <= promised / Delivered
 *   late rate           Delivered with actual >  promised / Delivered
 *   avg fulfillment days mean(actual - order_date) over Delivered
 *   low stock           order placed while inventory_level < reorder_point (yes/no)
 */

const DAY_MS = 86_400_000;
export const MIN_SUPPLIER_DELIVERIES = 30;

/** Decode the compact JSON into typed column arrays. */
export function decode(json) {
  const { meta, dicts, cols } = json;
  const n = meta.rows;
  const base = Date.parse(meta.date_base + "T00:00:00Z");
  const i16 = (a) => Int16Array.from(a);
  const u8 = (a) => Uint8Array.from(a);
  const quantity = Int32Array.from(cols.quantity);
  const unitPrice = Float64Array.from(cols.unit_price);
  const value = Float64Array.from(cols.order_value);
  return {
    n,
    meta,
    base,
    asOf: dayOffset(base, meta.as_of),
    dicts,
    region: u8(cols.region),
    warehouse: u8(cols.warehouse),
    supplier: u8(cols.supplier),
    category: u8(cols.product_category),
    status: u8(cols.fulfillment_status),
    orderDate: i16(cols.order_date),
    promised: i16(cols.promised_delivery_date),
    actual: i16(cols.actual_delivery_date),
    quantity,
    unitPrice,
    value,
    inventory: Int32Array.from(cols.inventory_level),
    reorder: Int32Array.from(cols.reorder_point),
    DELIVERED: dicts.fulfillment_status.indexOf("Delivered"),
    CANCELLED: dicts.fulfillment_status.indexOf("Cancelled"),
    BACKORDERED: dicts.fulfillment_status.indexOf("Backordered"),
    IN_TRANSIT: dicts.fulfillment_status.indexOf("In Transit"),
  };
}

export const dayOffset = (base, iso) => Math.round((Date.parse(iso + "T00:00:00Z") - base) / DAY_MS);
export const isoDate = (base, off) => (off < 0 ? "" : new Date(base + off * DAY_MS).toISOString().slice(0, 10));
export const monthKey = (base, off) => isoDate(base, off).slice(0, 7);

export function dateBounds(d) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < d.n; i++) { const o = d.orderDate[i]; if (o < min) min = o; if (o > max) max = o; }
  return { min, max, minISO: isoDate(d.base, min), maxISO: isoDate(d.base, max) };
}

/**
 * Filter → Uint32Array of row indices.
 * f = { region, warehouse, supplier, category } as dictionary values ("" / null = all),
 *     from / to as ISO dates (inclusive).
 */
export function filterIndices(d, f = {}) {
  const code = (dict, v) => (v ? d.dicts[dict].indexOf(v) : -1);
  const r = code("region", f.region), w = code("warehouse", f.warehouse);
  const s = code("supplier", f.supplier), c = code("product_category", f.category);
  const from = f.from ? dayOffset(d.base, f.from) : -Infinity;
  const to = f.to ? dayOffset(d.base, f.to) : Infinity;
  const out = new Uint32Array(d.n);
  let k = 0;
  for (let i = 0; i < d.n; i++) {
    if (r >= 0 && d.region[i] !== r) continue;
    if (w >= 0 && d.warehouse[i] !== w) continue;
    if (s >= 0 && d.supplier[i] !== s) continue;
    if (c >= 0 && d.category[i] !== c) continue;
    const od = d.orderDate[i];
    if (od < from || od > to) continue;
    out[k++] = i;
  }
  return out.subarray(0, k);
}

/** Low stock = the order was placed while on-hand stock was below the reorder point. */
export const isLowStock = (d, i) => d.inventory[i] < d.reorder[i];

/** Accumulator for one group of orders. */
function acc() {
  return { orders: 0, value: 0, delivered: 0, onTime: 0, fulfilSum: 0, lateDaysSum: 0, cancelled: 0, open: 0 };
}
function add(a, d, i) {
  a.orders++;
  const st = d.status[i];
  if (st !== d.CANCELLED) a.value += d.value[i]; else a.cancelled++;
  if (st === d.DELIVERED) {
    a.delivered++;
    const late = d.actual[i] - d.promised[i];
    if (late <= 0) a.onTime++; else a.lateDaysSum += late;
    a.fulfilSum += d.actual[i] - d.orderDate[i];
  } else if (st !== d.CANCELLED) a.open++;
}
function finish(a) {
  const late = a.delivered - a.onTime;
  return {
    ...a,
    value: Math.round(a.value * 100) / 100,
    late,
    onTimeRate: a.delivered ? a.onTime / a.delivered : null,
    lateRate: a.delivered ? late / a.delivered : null,
    avgFulfillment: a.delivered ? a.fulfilSum / a.delivered : null,
    avgDaysLate: late ? a.lateDaysSum / late : null,
  };
}

export function computeKpis(d, idx) {
  const a = acc();
  let backordered = 0, inTransit = 0, lowStock = 0;
  for (const i of idx) {
    add(a, d, i);
    if (isLowStock(d, i)) lowStock++;
    if (d.status[i] === d.BACKORDERED) backordered++;
    else if (d.status[i] === d.IN_TRANSIT) inTransit++;
  }
  const k = finish(a);
  return {
    ...k,
    backordered,
    inTransit,
    lowStock,
    lowStockRate: idx.length ? lowStock / idx.length : null,
  };
}

/** Group filtered rows by a dictionary-encoded column. */
export function groupBy(d, idx, column, dictName) {
  const names = d.dicts[dictName];
  const groups = names.map(() => acc());
  const col = d[column];
  for (const i of idx) add(groups[col[i]], d, i);
  return names.map((name, j) => ({ name, ...finish(groups[j]) })).filter((g) => g.orders > 0);
}

/** Supplier ranking by on-time rate (ties → shorter fulfillment), RANK() semantics. */
export function supplierRanking(d, idx, minDelivered = MIN_SUPPLIER_DELIVERIES) {
  const rows = groupBy(d, idx, "supplier", "supplier")
    .filter((g) => g.delivered >= minDelivered)
    .sort((x, y) => y.onTimeRate - x.onTimeRate || x.avgFulfillment - y.avgFulfillment);
  const mean = rows.length ? rows.reduce((s, r) => s + r.onTimeRate, 0) / rows.length : 0;
  let rank = 0;
  return rows.map((r, j) => {
    if (j === 0 || r.onTimeRate !== rows[j - 1].onTimeRate) rank = j + 1;
    return { ...r, rank, vsAvg: r.onTimeRate - mean, tier: tierFor(r.onTimeRate) };
  });
}
export const tierFor = (otd) => (otd >= 0.88 ? "Preferred" : otd >= 0.82 ? "Monitor" : "Corrective action");

export function monthlySeries(d, idx) {
  const map = new Map();
  for (const i of idx) {
    const m = monthKey(d.base, d.orderDate[i]);
    if (!map.has(m)) map.set(m, acc());
    add(map.get(m), d, i);
  }
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([month, a]) => ({ month, ...finish(a) }));
}

/** Delivery performance for low-stock vs. normal-stock orders, plus each group's share of late orders. */
export function stockImpact(d, idx) {
  const low = acc(), ok = acc();
  for (const i of idx) add(isLowStock(d, i) ? low : ok, d, i);
  const L = finish(low), O = finish(ok);
  const totalLate = L.late + O.late;
  return [
    { group: "Low stock", ...L, shareOfLate: totalLate ? L.late / totalLate : null },
    { group: "Stock OK", ...O, shareOfLate: totalLate ? O.late / totalLate : null },
  ];
}

/* ------------------------------------------------------------------ */
/* Business insights — derived from the filtered data, never hard-coded */
/* ------------------------------------------------------------------ */
const pct = (v, dp = 1) => (v * 100).toFixed(dp) + "%";
const pts = (v) => (Math.abs(v) * 100).toFixed(1) + " pts";

export function insights(d, idx) {
  const out = [];
  const k = computeKpis(d, idx);
  if (k.delivered < 100) {
    return [{ level: "info", title: "Not enough data", text: `Only ${k.delivered} delivered orders match these filters. Widen the filters for statistically meaningful insights.` }];
  }

  // 1. Supplier gap
  const ranking = supplierRanking(d, idx);
  if (ranking.length >= 2) {
    const worst = ranking[ranking.length - 1], best = ranking[0];
    const gap = k.onTimeRate - worst.onTimeRate;
    out.push({
      level: gap > 0.05 ? "bad" : "info",
      title: "Supplier underperformance",
      text: `${worst.name} has the lowest on-time rate at ${pct(worst.onTimeRate)} across ${worst.delivered.toLocaleString()} deliveries, ${pts(gap)} ${gap >= 0 ? "below" : "above"} the overall ${pct(k.onTimeRate)}. ${best.name} leads at ${pct(best.onTimeRate)}.`,
    });
  }

  // 2. Warehouse spread
  const wh = groupBy(d, idx, "warehouse", "warehouse").filter((g) => g.delivered >= 50)
    .sort((a, b) => a.onTimeRate - b.onTimeRate);
  if (wh.length >= 2) {
    const lo = wh[0], hi = wh[wh.length - 1];
    out.push({
      level: hi.onTimeRate - lo.onTimeRate > 0.06 ? "warn" : "info",
      title: "Warehouse performance gap",
      text: `${lo.name} delivers on time ${pct(lo.onTimeRate)} of the time versus ${pct(hi.onTimeRate)} at ${hi.name} (avg fulfillment ${lo.avgFulfillment.toFixed(1)} vs ${hi.avgFulfillment.toFixed(1)} days).`,
    });
  }

  // 3. Low stock → lateness
  const [low, ok] = stockImpact(d, idx);
  if (low.delivered >= 30 && ok.delivered >= 30) {
    const ratio = low.lateRate / ok.lateRate;
    out.push({
      level: ratio > 1.5 ? "bad" : "info",
      title: "Low stock drives late deliveries",
      text: `${pct(k.lowStockRate)} of orders were placed while stock was below the reorder point. They were late ${pct(low.lateRate)} of the time versus ${pct(ok.lateRate)} (${ratio.toFixed(1)}×), and account for ${pct(low.shareOfLate, 0)} of all late deliveries.`,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* CSV export                                                          */
/* ------------------------------------------------------------------ */
export const CSV_COLUMNS = [
  "order_id", "order_date", "region", "warehouse", "supplier", "product_category", "quantity", "unit_price",
  "order_value", "promised_delivery_date", "actual_delivery_date", "fulfillment_status", "inventory_level",
  "reorder_point", "low_stock",
];
const q = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function rowObject(d, i) {
  return {
    order_id: `SO-${d.meta.first_order_id + i}`,
    order_date: isoDate(d.base, d.orderDate[i]),
    region: d.dicts.region[d.region[i]],
    warehouse: d.dicts.warehouse[d.warehouse[i]],
    supplier: d.dicts.supplier[d.supplier[i]],
    product_category: d.dicts.product_category[d.category[i]],
    quantity: d.quantity[i],
    unit_price: d.unitPrice[i].toFixed(2),
    order_value: d.value[i].toFixed(2),
    promised_delivery_date: isoDate(d.base, d.promised[i]),
    actual_delivery_date: isoDate(d.base, d.actual[i]),
    fulfillment_status: d.dicts.fulfillment_status[d.status[i]],
    inventory_level: d.inventory[i],
    reorder_point: d.reorder[i],
    low_stock: isLowStock(d, i) ? "yes" : "no",
  };
}

export function toCSV(d, idx) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const i of idx) {
    const r = rowObject(d, i);
    lines.push(CSV_COLUMNS.map((c) => q(String(r[c]))).join(","));
  }
  return lines.join("\n") + "\n";
}
