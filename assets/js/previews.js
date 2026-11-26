/**
 * Interactive project previews on the home page.
 * Each preview imports the same engine its full demo uses (no duplicated logic)
 * and is initialised lazily, just before it scrolls into view.
 */
import { loadChart, palette, axes, track, fmt } from "./charts.js";
import { prefersReducedMotion } from "./animations.js";
import { escapeHTML } from "./site.js";

const whenNear = (el, fn) => {
  if (!el) return;
  if (!("IntersectionObserver" in window)) { fn(); return; }
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn(); }
  }, { rootMargin: "400px 0px" });
  io.observe(el);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, prefersReducedMotion() ? 0 : ms));

/* ------------------------------------------------------------------ */
/* 1 · Supply chain                                                    */
/* ------------------------------------------------------------------ */
async function supplyChain(root) {
  const M = await import("../../projects/supply-chain/metrics.js");
  const [json, Chart] = await Promise.all([
    fetch(new URL("../../data/supply_chain_orders.json", import.meta.url)).then((r) => r.json()),
    loadChart(),
  ]);
  const D = M.decode(json);
  // Region buttons are server-rendered (no layout shift); drop any that aren't in the data.
  const seg = root.querySelector("#pv-sc-regions");
  seg.querySelectorAll("button[data-region]").forEach((b) => {
    if (b.dataset.region && !D.dicts.region.includes(b.dataset.region)) b.remove();
  });

  const p = palette();
  const chart = track(new Chart(root.querySelector("#pv-sc-chart"), {
    type: "bar",
    data: { labels: [], datasets: [{ data: [], backgroundColor: p.s1, maxBarThickness: 12, borderRadius: 3 }] },
    options: {
      scales: axes({ yFormat: fmt.int }),
      plugins: { tooltip: { callbacks: { label: (c) => ` ${fmt.int(c.raw)} orders` } } },
    },
  }), (c, pal) => { c.data.datasets[0].backgroundColor = pal.s1; });
  chart.options.scales.x.ticks.maxTicksLimit = 6;

  const set = (k, v) => { const el = root.querySelector(`[data-pv="${k}"]`); if (el) el.innerHTML = v; };
  const render = (region) => {
    const idx = M.filterIndices(D, { region });
    const k = M.computeKpis(D, idx);
    set("orders", fmt.int(k.orders));
    set("otd", fmt.pct(k.onTimeRate));
    set("fulfil", k.avgFulfillment.toFixed(1) + " d");
    const ms = M.monthlySeries(D, idx);
    chart.data.labels = ms.map((m) => {
      const [y, mo] = m.month.split("-");
      return new Date(Date.UTC(+y, +mo - 1, 1)).toLocaleString("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
    });
    chart.data.datasets[0].data = ms.map((m) => m.orders);
    chart.update();
    const worst = M.supplierRanking(D, idx).at(-1);
    set("insight", worst
      ? `Lowest on-time supplier${region ? ` in ${escapeHTML(region)}` : ""}: <b>${escapeHTML(worst.name)}</b> at ${fmt.pct(worst.onTimeRate)} vs ${fmt.pct(k.onTimeRate)} overall.`
      : "");
  };
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-region]");
    if (!b) return;
    [...seg.children].forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    render(b.dataset.region);
  });
  render("");
}

/* ------------------------------------------------------------------ */
/* 2 · Data quality                                                    */
/* ------------------------------------------------------------------ */
async function dataQuality(root) {
  const V = await import("../../projects/data-quality/validator.js");
  const steps = [...root.querySelectorAll(".mini-pipe li")];
  const set = (k, v) => { const el = root.querySelector(`[data-dq="${k}"]`); if (el) el.textContent = v; };
  const btn = root.querySelector("#pv-dq-run");
  let running = false;

  const run = async () => {
    if (running) return;
    running = true; btn.disabled = true;
    steps.forEach((s) => s.classList.remove("is-active", "is-done"));
    ["upload", "validate", "clean", "transform", "export", "accepted", "rejected", "duplicates"].forEach((k) => set(k, "—"));
    root.querySelector("#pv-dq-issues").innerHTML = "";
    const r = V.processCSV(V.SAMPLE_CSV);
    const S = r.summary;
    const vals = [`${S.processed} rows`, `${S.issues} issues`, `${r.rows.reduce((n, x) => n + x.corrections.length, 0)} fixes`, `${S.accepted} ok`, "4 files"];
    for (let i = 0; i < steps.length; i++) {
      steps[i].classList.add("is-active");
      await sleep(380);
      steps[i].classList.replace("is-active", "is-done");
      set(steps[i].querySelector("b").dataset.dq, vals[i]);
    }
    set("accepted", S.accepted); set("rejected", S.rejected); set("duplicates", S.duplicates);
    const pick = (pred) => r.rows.find(pred);
    const examples = [
      pick((x) => x.errors.some((e) => e.rule === "ambiguous_date")),
      pick((x) => x.status === "duplicate"),
      pick((x) => x.corrections.some((c) => c.rule.includes("date_format"))),
      pick((x) => x.errors.some((e) => e.rule === "duplicate_key_conflict")),
    ].filter(Boolean);
    root.querySelector("#pv-dq-issues").innerHTML = examples.map((x) => {
      if (x.status === "duplicate") return `<li><span class="line">line ${x.line}</span><span>Exact duplicate of line ${x.duplicateOf}, quarantined</span></li>`;
      const amb = x.errors.find((e) => e.rule === "ambiguous_date");
      if (amb) return `<li><span class="line">line ${x.line}</span><span><code>${escapeHTML(amb.value)}</code> is ambiguous (March 7 or July 3?), sent to review</span></li>`;
      const conflict = x.errors.find((e) => e.rule === "duplicate_key_conflict");
      if (conflict) return `<li><span class="line">line ${x.line}</span><span><code>${escapeHTML(conflict.value)}</code> appears twice with different quantities, both held for review</span></li>`;
      const c = x.corrections.find((y) => y.rule.includes("date_format"));
      return `<li><span class="line">line ${x.line}</span><span><code>${escapeHTML(c.from)}</code> <span class="arrow">→</span> <code>${escapeHTML(c.to)}</code> logged correction</span></li>`;
    }).join("");
    running = false; btn.disabled = false;
  };
  btn.addEventListener("click", run);
  run();
}

/* ------------------------------------------------------------------ */
/* 3 · A/B testing                                                     */
/* ------------------------------------------------------------------ */
async function abTesting(root) {
  const S = await import("../../projects/ab-testing/stats.js");
  const form = root.querySelector("#pv-ab");
  form.addEventListener("submit", (e) => e.preventDefault());
  const set = (k, v) => { const el = root.querySelector(`[data-ab="${k}"]`); if (el) el.textContent = v; };
  const box = root.querySelector(".pv-ab-verdict");
  const svg = root.querySelector("#pv-ab-ci");

  const render = () => {
    const raw = Object.fromEntries(["nA", "xA", "nB", "xB"].map((k) => [k, form.elements[k].value.trim()]));
    const { errors, values, valid } = S.validateInputs({ ...raw, alpha: 0.05, mde: 0.01, power: 0.8 });
    ["nA", "xA", "nB", "xB"].forEach((k) => form.elements[k].setAttribute("aria-invalid", String(Boolean(errors[k]))));
    if (!valid) {
      box.dataset.tone = "info";
      set("verdict", "Check the inputs."); set("text", Object.values(errors)[0] + ".");
      ["uplift", "p", "ci"].forEach((k) => set(k, "—"));
      svg.innerHTML = "";
      return;
    }
    const r = S.twoProportionTest(values);
    const rec = S.recommend(values, r);
    set("uplift", r.relUplift == null ? "—" : `${r.relUplift >= 0 ? "+" : "−"}${Math.abs(r.relUplift * 100).toFixed(1)}%`);
    set("p", S.fmtP(r.pValue));
    set("ci", `${(r.ci[0] * 100).toFixed(2)} to ${(r.ci[1] * 100).toFixed(2)}`);
    box.dataset.tone = rec.tone;
    set("verdict", rec.verdict + ".");
    set("text", r.significant ? `p = ${S.fmtP(r.pValue)} < 0.05.` : `p = ${S.fmtP(r.pValue)}, not significant at 0.05.`);
    // Mini CI strip
    const min = Math.min(r.ci[0], 0) - 0.004, max = Math.max(r.ci[1], 0.01) + 0.004;
    const x = (v) => 8 + ((v - min) / (max - min)) * 284;
    svg.innerHTML = `<line class="axis" x1="8" x2="292" y1="34" y2="34"/>
      <line class="zero" x1="${x(0)}" x2="${x(0)}" y1="6" y2="34"/><text x="${x(0)}" y="45" text-anchor="middle">0</text>
      <line class="bar" x1="${x(r.ci[0])}" x2="${x(r.ci[1])}" y1="20" y2="20"/><circle class="dot" cx="${x(r.diff)}" cy="20" r="5"/>`;
  };
  let t;
  form.addEventListener("input", () => { clearTimeout(t); t = setTimeout(render, 100); });
  render();
}

export function initPreviews() {
  const run = (name, fn) => {
    const root = document.querySelector(`[data-preview="${name}"]`);
    whenNear(root, () => fn(root).catch((e) => {
      console.error(`${name} preview failed`, e);
      root.insertAdjacentHTML("beforeend", '<p class="pv-insight">Preview unavailable. Open the full demo instead.</p>');
    }));
  };
  run("supply-chain", supplyChain);
  run("data-quality", dataQuality);
  run("ab-testing", abTesting);
}
