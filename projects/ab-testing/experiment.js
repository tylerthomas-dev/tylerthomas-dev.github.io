/**
 * A/B Testing Lab — UI layer. All statistics live in stats.js (unit-tested).
 */
import { initChrome, highlightSQL, copyText, escapeHTML, toast } from "../../assets/js/site.js";
import { loadChart, palette, axes, track, alpha as rgba, css } from "../../assets/js/charts.js";
import * as S from "./stats.js";

initChrome();

const $ = (s) => document.querySelector(s);
const FIELDS = ["nA", "xA", "nB", "xB", "alpha", "mde", "power"];
const PRESETS = {
  default: { ...S.DEFAULTS },
  winner: { nA: 25000, xA: 2500, nB: 25000, xB: 2900, alpha: 0.05, mde: 0.01, power: 0.8 },
  small: { nA: 400, xA: 40, nB: 400, xB: 52, alpha: 0.05, mde: 0.01, power: 0.8 },
  tiny: { nA: 200000, xA: 20000, nB: 200000, xB: 20400, alpha: 0.05, mde: 0.01, power: 0.8 },
  worse: { nA: 12000, xA: 1200, nB: 12000, xB: 1080, alpha: 0.05, mde: 0.01, power: 0.8 },
};
const icon = (n) => `<svg aria-hidden="true"><use href="../../assets/images/icons/sprite.svg#i-${n}"/></svg>`;
const pct = (v, d = 2) => (v * 100).toFixed(d) + "%";
const pp = (v, d = 2) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)} pp`;
const int = (v) => Math.round(v).toLocaleString("en-US");

let Chart = null;
const charts = {};

/* ---------------- Inputs ---------------- */
function setInputs(p) {
  for (const k of ["nA", "xA", "nB", "xB"]) $("#" + k).value = p[k];
  $("#alpha").value = String(p.alpha);
  $("#power").value = String(p.power);
  $("#mde").value = +(p.mde * 100).toFixed(4);
}
function readInputs() {
  const raw = {};
  for (const k of ["nA", "xA", "nB", "xB"]) raw[k] = $("#" + k).value.trim();
  raw.alpha = $("#alpha").value;
  raw.power = $("#power").value;
  const m = $("#mde").value.trim();
  raw.mde = m === "" ? "" : Number(m) / 100;
  return raw;
}
function showErrors(errors) {
  for (const k of FIELDS) {
    const el = $("#" + k), err = $(`#${k}-err`);
    if (!el) continue;
    el.setAttribute("aria-invalid", String(Boolean(errors[k])));
    if (err) err.textContent = errors[k] ? (k === "mde" ? errors[k].replace("between 0 and 1", "between 0 and 100 pp") : errors[k]) : "";
  }
}

/* ---------------- Rendering ---------------- */
function setStat(key, html) { const el = document.querySelector(`[data-s="${key}"]`); if (el) el.innerHTML = html; }

function renderInvalid(errors) {
  const v = $("#verdict");
  v.dataset.tone = "invalid";
  $("#verdict-title").textContent = "Check the inputs";
  $("#verdict-text").textContent = Object.values(errors)[0] + ". Results update as soon as every field is valid.";
  $("#warnings").innerHTML = "";
  document.querySelectorAll("[data-s]").forEach((el) => { if (el.classList.contains("kpi__value")) el.textContent = "—"; });
}

function render(inp) {
  const r = S.twoProportionTest(inp);
  const rec = S.recommend(inp, r);
  const conf = Math.round(r.confidence * 100);

  const v = $("#verdict");
  v.dataset.tone = rec.tone;
  v.querySelector(".ab-verdict__icon").innerHTML = icon({ good: "check-circle", bad: "x-circle", warn: "alert", info: "info" }[rec.tone] || "flask");
  $("#verdict-title").textContent = rec.verdict;
  $("#verdict-text").textContent = rec.text;

  $("#warnings").innerHTML = S.warnings(inp, r).map((w) =>
    `<li class="notice notice--${w.level === "bad" ? "bad" : "warn"}">${icon("alert")}<span>${escapeHTML(w.text)}</span></li>`).join("");

  setStat("pA", pct(r.pA));
  setStat("pB", pct(r.pB));
  setStat("ciA", `${conf}% CI ${pct(r.ciA[0])} – ${pct(r.ciA[1])}`);
  setStat("ciB", `${conf}% CI ${pct(r.ciB[0])} – ${pct(r.ciB[1])}`);
  setStat("diff", pp(r.diff));
  setStat("rel", r.relUplift == null ? "—" : `${r.relUplift >= 0 ? "+" : "−"}${Math.abs(r.relUplift * 100).toFixed(1)}%`);
  setStat("z", r.z.toFixed(3));
  setStat("p", S.fmtP(r.pValue));
  setStat("ciLabel", `${conf}% CI for difference`);
  setStat("ci", `${pp(r.ci[0])} to ${pp(r.ci[1])}`);
  setStat("sig", r.significant ? `<span class="status status--good">Yes</span>` : `<span class="status status--warn">No</span>`);
  setStat("sigDef", `p ${r.significant ? "<" : "≥"} α = ${inp.alpha}`);
  const baseline = r.pA > 0 && r.pA < 1 ? r.pA : 0.5;
  const need = S.sampleSizePerGroup({ baseline, mde: inp.mde, alpha: inp.alpha, power: inp.power });
  const pw = S.achievedPower({ baseline, mde: inp.mde, nA: inp.nA, nB: inp.nB, alpha: inp.alpha });
  setStat("need", need ? int(need) : "—");
  setStat("needDef", `for ${pp(inp.mde)} at ${Math.round(inp.power * 100)}% power`);
  setStat("power", pw == null ? "—" : pct(pw, 0));
  setStat("powerDef", `to detect ${pp(inp.mde)} with current n`);

  renderCI(r, inp);
  if (Chart) renderCharts(r, inp, need);
}

/* ---------------- CI visualization (SVG) ---------------- */
function renderCI(r, inp) {
  const W = 600, H = 132, L = 16, R = 16, axisY = 104;
  const [lo, hi] = r.ci;
  const span = Math.max(hi, inp.mde, 0) - Math.min(lo, 0);
  const pad = span * 0.18 || 0.01;
  const min = Math.min(lo, 0, -inp.mde * 0.25) - pad, max = Math.max(hi, inp.mde) + pad;
  const x = (v) => L + ((v - min) / (max - min)) * (W - L - R);
  const step = niceStep((max - min) / 5);
  let ticks = "";
  for (let t = Math.ceil(min / step) * step; t <= max + 1e-12; t += step) {
    const tx = x(t);
    ticks += `<line class="grid" x1="${tx}" x2="${tx}" y1="14" y2="${axisY}"/><text class="tick" x="${tx}" y="${axisY + 18}" text-anchor="middle">${(t * 100).toFixed(Math.abs(step * 100) < 1 ? 1 : 0)} pp</text>`;
  }
  const xm = x(inp.mde), x0 = x(0), xl = x(lo), xh = x(hi), xd = x(r.diff);
  const fmt = (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(2)}`;
  $("#ci-viz").innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <rect class="mde-band" x="${xm}" y="14" width="${Math.max(0, W - R - xm)}" height="${axisY - 14}"/>
    ${ticks}
    <line class="axis" x1="${L}" x2="${W - R}" y1="${axisY}" y2="${axisY}"/>
    <line class="zero" x1="${x0}" x2="${x0}" y1="14" y2="${axisY}"/>
    <text class="zero-label" x="${x0 - 6}" y="26" text-anchor="end">no difference</text>
    <line class="mde-line" x1="${xm}" x2="${xm}" y1="14" y2="${axisY}"/>
    <text class="mde-label" x="${xm + 6}" y="26">worth shipping ≥ ${fmt(inp.mde)} pp</text>
    <line class="ci-bar" x1="${xl}" x2="${xh}" y1="66" y2="66"/>
    <circle class="ci-dot" cx="${xd}" cy="66" r="7"/>
    <text class="ci-label" x="${xd}" y="50" text-anchor="middle">${fmt(r.diff)} pp</text>
    <text class="ci-end" x="${xl}" y="88" text-anchor="middle">${fmt(lo)}</text>
    <text class="ci-end" x="${xh}" y="88" text-anchor="middle">${fmt(hi)}</text>
  </svg>`;
  const conf = Math.round(r.confidence * 100);
  const where = lo > 0 ? "entirely above zero" : hi < 0 ? "entirely below zero" : "crosses zero";
  const prac = lo >= inp.mde ? "and entirely above the worthwhile threshold" : hi < inp.mde ? "and entirely below the worthwhile threshold" : "and straddles the worthwhile threshold";
  $("#ci-read").textContent = `The ${conf}% interval is ${where} ${prac}.`;
  $("#ci-viz").setAttribute("aria-label", `Confidence interval for the difference: ${fmt(lo)} to ${fmt(hi)} percentage points; estimate ${fmt(r.diff)}; threshold ${fmt(inp.mde)}.`);
}
function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

/* ---------------- Charts ---------------- */
const errorBars = {
  id: "errorBars",
  afterDatasetsDraw(chart, _a, opts) {
    if (!opts?.intervals) return;
    const { ctx, scales: { y } } = chart;
    const meta = chart.getDatasetMeta(0);
    ctx.save();
    ctx.strokeStyle = css("--text");
    ctx.lineWidth = 1.5;
    opts.intervals.forEach(([lo, hi], i) => {
      const bar = meta.data[i];
      if (!bar) return;
      const x = bar.x, y1 = y.getPixelForValue(lo), y2 = y.getPixelForValue(hi);
      ctx.beginPath();
      ctx.moveTo(x, y1); ctx.lineTo(x, y2);
      ctx.moveTo(x - 7, y1); ctx.lineTo(x + 7, y1);
      ctx.moveTo(x - 7, y2); ctx.lineTo(x + 7, y2);
      ctx.stroke();
      // Value label sits above the upper whisker so it never collides with it.
      ctx.fillStyle = css("--text-2");
      ctx.font = `600 11px ${css("--font-sans")}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(pct(chart.data.datasets[0].data[i]), x, Math.min(y1, y2) - 6);
    });
    ctx.restore();
  },
};

function createCharts() {
  const p = palette();
  charts.conv = track(new Chart($("#c-conv"), {
    type: "bar",
    data: { labels: ["Control A", "Variant B"], datasets: [{ data: [0, 0], backgroundColor: [p.s1, p.s2], maxBarThickness: 64, borderRadius: 4 }] },
    plugins: [errorBars],
    options: {
      layout: { padding: { top: 22 } },
      scales: axes({ yFormat: (v) => (v * 100).toFixed(v < 0.1 ? 1 : 0) + "%" }),
      plugins: {
        errorBars: { intervals: [] },
        tooltip: { callbacks: { label: (c) => {
          const ci = charts.conv.options.plugins.errorBars.intervals[c.dataIndex];
          return [` ${pct(c.raw)}`, ` CI ${pct(ci[0])} – ${pct(ci[1])}`];
        } } },
      },
    },
  }), (c, p) => { c.data.datasets[0].backgroundColor = [p.s1, p.s2]; });

  const lineDs = (label, color) => ({ label, data: [], borderColor: color, backgroundColor: rgba(color, 0.1), fill: true, tension: 0.35, pointRadius: 0, borderWidth: 2 });
  charts.dist = track(new Chart($("#c-dist"), {
    type: "line",
    data: { datasets: [lineDs("Control A", p.s1), lineDs("Variant B", p.s2)] },
    options: {
      parsing: false,
      interaction: { mode: "nearest", axis: "x", intersect: false },
      scales: {
        x: { type: "linear", grid: { display: false }, border: { color: p.axis }, ticks: { color: p.text3, maxTicksLimit: 6, callback: (v) => (v * 100).toFixed(1) + "%" } },
        y: { display: false, beginAtZero: true },
      },
      plugins: { tooltip: { callbacks: { title: (it) => `Conversion ${(it[0].parsed.x * 100).toFixed(2)}%`, label: (c) => ` ${c.dataset.label}` } } },
    },
  }), (c, p) => {
    Object.assign(c.data.datasets[0], { borderColor: p.s1, backgroundColor: rgba(p.s1, 0.1) });
    Object.assign(c.data.datasets[1], { borderColor: p.s2, backgroundColor: rgba(p.s2, 0.1) });
    c.options.scales.x.border.color = p.axis;
  });

  charts.power = track(new Chart($("#c-power"), {
    type: "line",
    data: { datasets: [
      { label: "Power", data: [], borderColor: p.s1, borderWidth: 2, pointRadius: 0, tension: 0.3 },
      { label: "This test", data: [], type: "scatter", backgroundColor: p.s2, borderColor: p.surface, borderWidth: 2, pointRadius: 6, pointHoverRadius: 8 },
      { label: "Target", data: [], borderColor: p.axis, borderWidth: 1.5, pointRadius: 0 },
    ] },
    options: {
      parsing: false,
      interaction: { mode: "nearest", intersect: false },
      scales: {
        x: { type: "linear", beginAtZero: true, grid: { display: false }, border: { color: p.axis }, ticks: { color: p.text3, maxTicksLimit: 6, callback: (v) => Intl.NumberFormat("en-US", { notation: "compact" }).format(v) } },
        y: { min: 0, max: 1, grid: { color: p.grid }, border: { display: false }, ticks: { color: p.text3, stepSize: 0.2, callback: (v) => Math.round(v * 100) + "%" } },
      },
      plugins: { tooltip: { callbacks: {
        title: (it) => `${int(it[0].parsed.x)} visitors per group`,
        label: (c) => ` ${c.dataset.label}: ${pct(c.parsed.y, 0)}`,
      } } },
    },
  }), (c, p) => {
    c.data.datasets[0].borderColor = p.s1;
    Object.assign(c.data.datasets[1], { backgroundColor: p.s2, borderColor: p.surface });
    c.data.datasets[2].borderColor = p.axis;
  });
}

function renderCharts(r, inp, need) {
  charts.conv.data.datasets[0].data = [r.pA, r.pB];
  charts.conv.options.plugins.errorBars.intervals = [r.ciA, r.ciB];
  charts.conv.options.scales.y.suggestedMax = Math.min(1, Math.max(r.ciA[1], r.ciB[1]) * 1.15);
  charts.conv.update();

  const seA = Math.sqrt((r.pA * (1 - r.pA)) / inp.nA) || 1e-4;
  const seB = Math.sqrt((r.pB * (1 - r.pB)) / inp.nB) || 1e-4;
  const lo = Math.max(0, Math.min(r.pA - 4 * seA, r.pB - 4 * seB));
  const hi = Math.min(1, Math.max(r.pA + 4 * seA, r.pB + 4 * seB));
  const pts = (p, se) => Array.from({ length: 121 }, (_, i) => {
    const x = lo + ((hi - lo) * i) / 120;
    return { x, y: S.normPdf((x - p) / se) / se };
  });
  charts.dist.data.datasets[0].data = pts(r.pA, seA);
  charts.dist.data.datasets[1].data = pts(r.pB, seB);
  charts.dist.options.scales.x.min = lo;
  charts.dist.options.scales.x.max = hi;
  charts.dist.update();

  const baseline = r.pA > 0 && r.pA < 1 ? r.pA : 0.5;
  const nNow = Math.min(inp.nA, inp.nB);
  const xMax = Math.max(nNow * 1.3, (need || nNow) * 1.6, 100);
  const curve = Array.from({ length: 81 }, (_, i) => {
    const n = Math.max(2, (xMax * i) / 80);
    return { x: n, y: S.achievedPower({ baseline, mde: inp.mde, nA: n, nB: n, alpha: inp.alpha }) ?? 0 };
  });
  charts.power.data.datasets[0].data = curve;
  charts.power.data.datasets[1].data = [{ x: nNow, y: S.achievedPower({ baseline, mde: inp.mde, nA: inp.nA, nB: inp.nB, alpha: inp.alpha }) ?? 0 }];
  charts.power.data.datasets[2].data = [{ x: 0, y: inp.power }, { x: xMax, y: inp.power }];
  charts.power.options.scales.x.max = xMax;
  charts.power.update();
}

/* ---------------- Update loop ---------------- */
let timer;
function update() {
  const { errors, values, valid } = S.validateInputs(readInputs());
  showErrors(errors);
  if (!valid) { renderInvalid(errors); return; }
  render(values);
}
function scheduleUpdate() { clearTimeout(timer); timer = setTimeout(update, 120); }

function markPreset(name) {
  [...$("#presets").children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.preset === name)));
}

$("#inputs").addEventListener("input", () => { markPreset(null); scheduleUpdate(); });
$("#inputs").addEventListener("change", scheduleUpdate);
$("#presets").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-preset]");
  if (!b) return;
  setInputs(PRESETS[b.dataset.preset]);
  markPreset(b.dataset.preset);
  update();
});
$("#reset").addEventListener("click", () => { setInputs(S.DEFAULTS); markPreset("default"); update(); toast("Reset to defaults"); });

/* ---------------- SQL viewer ---------------- */
async function initSQL() {
  const tabs = $("#sql-tabs"), code = $("#sql-code");
  try {
    const text = await (await fetch(new URL("./analysis.sql", import.meta.url))).text();
    const parts = text.split(/^-- name:\s*(\w+)\s*$/m);
    const q = [];
    for (let i = 1; i < parts.length; i += 2) q.push([parts[i], parts[i + 1].trim()]);
    let active = 0;
    const show = (i) => {
      active = i;
      [...tabs.children].forEach((t, j) => { t.setAttribute("aria-selected", String(j === i)); t.tabIndex = j === i ? 0 : -1; });
      code.innerHTML = `<code>${highlightSQL(q[i][1])}</code>`;
      code.setAttribute("aria-labelledby", tabs.children[i].id);
    };
    tabs.innerHTML = q.map(([n]) => `<button class="tab" role="tab" type="button" id="tab-${n}" aria-controls="sql-code">${n}</button>`).join("");
    [...tabs.children].forEach((t, i) => t.addEventListener("click", () => show(i)));
    tabs.addEventListener("keydown", (e) => {
      if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
      const n = (active + (e.key === "ArrowRight" ? 1 : -1) + q.length) % q.length;
      show(n); tabs.children[n].focus();
    });
    $("#sql-copy").addEventListener("click", () => copyText(q[active][1]));
    show(1);
  } catch {
    code.textContent = "Could not load analysis.sql — view it on GitHub.";
  }
}

/* ---------------- Boot ---------------- */
setInputs(S.DEFAULTS);
update();
initSQL();
loadChart().then((C) => {
  Chart = C;
  createCharts();
  update();
}).catch(() => {
  document.querySelectorAll(".chart-box").forEach((b) => { b.innerHTML = '<p class="panel__sub">Charts could not be loaded. The statistics above are unaffected.</p>'; });
});
