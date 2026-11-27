/**
 * Data Quality & ETL Engine — UI layer. All rules live in validator.js.
 * Files are read with FileReader and never leave the browser.
 */
import { initChrome, downloadText, toast, escapeHTML } from "../../assets/js/site.js";
import { prefersReducedMotion } from "../../assets/js/animations.js";
import * as V from "./validator.js";

initChrome();

const $ = (s) => document.querySelector(s);
const MAX_BYTES = 20 * 1024 * 1024;
const PREVIEW_LIMIT = 400;
const TEXTAREA_LIMIT = 300_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, prefersReducedMotion() ? 0 : ms));
const state = { text: V.SAMPLE_CSV, source: "sample", result: null, view: "all", running: false };

/* ---------------- Rules table (generated from the schema, so it can't drift) ---------------- */
function describe(c) {
  const check = c.type === "email" ? "Valid email address"
    : c.type === "integer" ? `Whole number ≥ ${c.min}`
    : c.type === "decimal" ? `Number ≥ ${c.min}`
    : c.type === "date" ? "Real calendar date; ambiguous dates (03/07/2025) rejected"
    : c.type === "enum" ? `One of: ${c.allowed.join(", ")}`
    : c.pattern ? `Format like ${c.patternHint}` : "Not empty";
  const fixes = ["trim spaces"];
  if (c.type === "enum") fixes.push(c.aliases ? "fix case, map aliases (USA → United States)" : "fix case");
  else if (c.transform === "title") fixes.push("Title Case");
  else if (c.transform === "upper") fixes.push("UPPER-case");
  else if (c.transform === "lower") fixes.push("lower-case");
  if (c.type === "date") fixes.push("convert to YYYY-MM-DD");
  if (c.type === "integer" || c.type === "decimal") fixes.push("remove $ and commas");
  return { check, fix: fixes.join(", ") };
}
function renderRules() {
  $("#rules tbody").innerHTML = V.SAMPLE_SCHEMA.columns.map((c) => {
    const d = describe(c);
    return `<tr><th scope="row"><code>${c.name}</code></th><td>${c.required ? "Yes" : "No"}</td><td>${escapeHTML(d.check)}</td><td>${escapeHTML(d.fix)}</td></tr>`;
  }).join("");
}

/* ---------------- Input ---------------- */
const textarea = $("#csv-input");
function setText(text, label, source) {
  state.text = text;
  state.source = source;
  const truncated = text.length > TEXTAREA_LIMIT;
  textarea.value = truncated ? text.slice(0, TEXTAREA_LIMIT) + "\n…" : text;
  textarea.readOnly = truncated;
  $("#input-label").textContent = label + (truncated ? " — preview truncated (read-only); the full file is processed" : "");
}
textarea.addEventListener("input", () => { state.text = textarea.value; state.source = "edited"; });

function readFile(file) {
  if (!file) return;
  if (file.size > MAX_BYTES) { toast(`File is ${(file.size / 1048576).toFixed(1)} MB — the limit is 20 MB`); return; }
  if (!/\.csv$|\.txt$/i.test(file.name) && !/csv|text\/plain/.test(file.type)) { toast("Please choose a .csv file"); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result);
    setText(text, `${file.name} · ${(file.size / 1024).toFixed(1)} KB`, "file");
    run();
  };
  reader.onerror = () => toast("Could not read that file");
  reader.readAsText(file);
}
const dz = $("#dropzone");
$("#file").addEventListener("change", (e) => readFile(e.target.files[0]));
["dragenter", "dragover"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add("is-over"); }));
["dragleave", "drop"].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove("is-over"); }));
dz.addEventListener("drop", (e) => readFile(e.dataTransfer.files[0]));
// Prevent the browser from navigating away if a file is dropped outside the zone.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

$("#load-sample").addEventListener("click", () => {
  setText(V.SAMPLE_CSV, "Sample: customer orders (28 rows, deliberate issues)", "sample");
  run();
});

/* ---------------- Pipeline animation ---------------- */
const steps = [...document.querySelectorAll(".dq-step")];
const stat = (k, v) => { const el = document.querySelector(`[data-stat="${k}"]`); if (el) el.textContent = v; };
function resetPipeline() {
  steps.forEach((s) => s.classList.remove("is-active", "is-done", "is-error"));
  ["upload", "validate", "clean", "transform", "export"].forEach((k) => stat(k, "—"));
}
async function stepTo(i, text, ms = 420) {
  steps[i].classList.add("is-active");
  await sleep(ms);
  steps[i].classList.remove("is-active");
  steps[i].classList.add("is-done");
  stat(steps[i].dataset.step, text);
}
function setStatus(t) { $("#run-status").textContent = t; }

/* ---------------- Run ---------------- */
async function run() {
  if (state.running) return;
  state.running = true;
  $("#run").disabled = true;
  resetPipeline();
  setStatus("Processing locally…");
  const t0 = performance.now();
  const result = V.processCSV(state.text);
  const ms = performance.now() - t0;
  state.result = result;

  const recs = result.fatal ? 0 : result.summary.processed;
  await stepTo(0, `${recs.toLocaleString()} rows`);
  if (result.fatal) {
    steps[1].classList.add("is-error");
    stat("validate", "stopped");
    renderFatal(result.fatal);
    setStatus("Stopped at validation. See the message below.");
  } else {
    const S = result.summary;
    await stepTo(1, `${S.issues} issues`);
    await stepTo(2, `${result.rows.reduce((n, r) => n + r.corrections.length, 0)} fixes`);
    await stepTo(3, `${S.accepted} accepted`);
    await stepTo(4, "3 files", 300);
    renderResults(result);
    setStatus(`Done in ${ms < 1 ? "<1" : ms.toFixed(0)} ms · ${S.processed} rows · nothing left your browser.`);
  }
  state.running = false;
  $("#run").disabled = false;
}
$("#run").addEventListener("click", run);

/* ---------------- Results rendering ---------------- */
function renderFatal(f) {
  const box = $("#fatal");
  box.hidden = false;
  const hint = f.rule === "missing_required_column" ? " The engine expects the order-import format shown in the rules table. Use “Restore sample” to see an example." : "";
  box.querySelector("span").innerHTML = `<b>File rejected:</b> ${escapeHTML(f.message + hint)}`;
  $("#res-sub").textContent = "No rows were processed, so nothing was loaded downstream.";
  $("#summary").style.opacity = 0.35;
  document.querySelectorAll("[data-dl]").forEach((b) => (b.disabled = true));
  $("#preview thead").innerHTML = ""; $("#preview tbody").innerHTML = "";
  $("#by-rule").innerHTML = `<li class="empty">—</li>`;
}

function renderResults(r) {
  $("#fatal").hidden = true;
  $("#summary").style.opacity = 1;
  const S = r.summary;
  $("#res-sub").textContent = r.extraColumns.length ? `Extra columns passed through untouched: ${r.extraColumns.join(", ")}` : "Every row is accounted for: accepted, rejected or duplicate.";
  document.querySelectorAll("[data-count-key]").forEach((el) => { el.textContent = S[el.dataset.countKey].toLocaleString(); });
  $("#score").textContent = `${r.score}%`;
  $("#ring").setAttribute("aria-label", `Data quality score ${r.score} percent`);
  $(".dq-ring__fill").style.strokeDashoffset = String(326.7 * (1 - r.score / 100));

  const bars = (obj, labeler) => {
    const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return `<li class="empty">No issues found 🎉</li>`;
    const max = entries[0][1];
    return entries.map(([k, v]) => `<li><span>${labeler(k)}</span><span class="meter__track"><span class="meter__fill" style="display:block;width:${(v / max) * 100}%"></span></span><b>${v}</b></li>`).join("");
  };
  $("#by-rule").innerHTML = bars(S.byRule, (k) => escapeHTML(V.RULES[k] || k));
  document.querySelectorAll("[data-dl]").forEach((b) => (b.disabled = false));
  renderPreview();
}

function renderPreview() {
  const r = state.result;
  if (!r || r.fatal) return;
  const cols = r.schema.columns.filter((c) => r.headers.includes(c.name)).map((c) => c.name);
  const filter = {
    all: () => true,
    accepted: (row) => row.status === "accepted",
    rejected: (row) => row.status !== "accepted",
    corrected: (row) => row.corrections.length > 0,
  }[state.view];
  const rows = r.rows.filter(filter);
  $("#preview thead").innerHTML = `<tr><th scope="col">Line</th><th scope="col">Outcome</th>${cols.map((c) => `<th scope="col">${escapeHTML(c)}</th>`).join("")}<th scope="col">Reasons</th></tr>`;
  const outcome = { accepted: ["good", "Accepted"], rejected: ["bad", "Rejected"], duplicate: ["warn", "Duplicate"] };
  const showWS = (s) => escapeHTML(s).replace(/^ +| +$/g, (m) => "·".repeat(m.length));
  $("#preview tbody").innerHTML = rows.slice(0, PREVIEW_LIMIT).map((row) => {
    const fixes = Object.fromEntries(row.corrections.map((c) => [c.column, c]));
    const errs = {};
    row.errors.forEach((e) => { (errs[e.column] ||= []).push(e); });
    const cells = cols.map((c) => {
      if (errs[c]) return `<td class="err"><span class="ws">${showWS(row.raw[c]) || "<i>empty</i>"}</span><span class="why">${escapeHTML(errs[c].map((e) => e.rule).join(", "))}</span></td>`;
      if (fixes[c]) return `<td class="fix"><span class="cell-raw">${showWS(fixes[c].from)}</span>${escapeHTML(row.clean[c])}</td>`;
      return `<td>${escapeHTML(row.clean[c] ?? "")}</td>`;
    }).join("");
    const [cls, label] = outcome[row.status];
    const reasons = row.errors.map((e) => escapeHTML(e.column === "*" ? e.message : `${e.column}: ${e.message}`)).join("<br>")
      || (row.corrections.length ? `<span style="color:var(--text-3)">${row.corrections.length} correction${row.corrections.length > 1 ? "s" : ""} logged</span>` : "");
    return `<tr><td class="mono">${row.line}</td><td><span class="status status--${cls}">${label}</span></td>${cells}<td class="reasons">${reasons}</td></tr>`;
  }).join("") + (rows.length > PREVIEW_LIMIT ? `<tr><td colspan="${cols.length + 3}">Showing first ${PREVIEW_LIMIT} of ${rows.length.toLocaleString()} rows. Download the files for everything.</td></tr>` : "")
    + (!rows.length ? `<tr><td colspan="${cols.length + 3}">No rows in this view.</td></tr>` : "");
}

$("#view-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-view]");
  if (!b) return;
  state.view = b.dataset.view;
  [...$("#view-seg").children].forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  renderPreview();
});

document.querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", () => {
  const r = state.result;
  if (!r || r.fatal) return;
  const base = state.source === "file" ? ($("#input-label").textContent.split(" · ")[0].replace(/\.csv$/i, "")) : "orders";
  const map = {
    cleaned: [`${base}_cleaned.csv`, () => V.cleanedCSV(r)],
    rejected: [`${base}_rejected.csv`, () => V.rejectedCSV(r)],
    report: [`${base}_error_report.csv`, () => V.errorReportCSV(r)],
  };
  const [name, fn] = map[b.dataset.dl];
  downloadText(name, fn());
  toast(`Downloaded ${name}`);
}));

/* ---------------- Boot ---------------- */
setText(V.SAMPLE_CSV, "Sample: customer orders (28 rows, deliberate issues)", "sample");
renderRules();
run();
