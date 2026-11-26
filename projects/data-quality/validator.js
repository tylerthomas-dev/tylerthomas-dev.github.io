/**
 * Automated Data Quality & ETL Engine — core (pure functions, no DOM).
 *
 * Pipeline:  parse → validate header → clean (logged, safe corrections)
 *            → validate rules → detect duplicates → classify → export
 *
 * Design principles
 *  - Nothing is silently changed: every correction is logged with before/after.
 *  - Nothing is silently dropped: every rejected row is kept with its reasons.
 *  - Ambiguous values (e.g. 03/04/2025) are never guessed unless the user
 *    explicitly configures an interpretation.
 *  - Conflicting duplicate keys send *all* conflicting rows to review, because
 *    the engine cannot know which version is correct.
 *
 * The Python reference implementation (etl_engine.py) applies the same rules;
 * tests/python/test_parity.py checks both produce identical outcomes.
 */

export const RULES = {
  missing_required_column: "Required column is missing from the file",
  empty_dataset: "The file contains no data rows",
  column_count: "Row has a different number of fields than the header",
  missing_value: "Required value is missing",
  invalid_email: "Not a valid email address",
  invalid_number: "Not a valid number",
  invalid_integer: "Not a whole number",
  out_of_range: "Value is outside the allowed range",
  invalid_date: "Not a valid calendar date",
  ambiguous_date: "Ambiguous date — day and month could be swapped",
  invalid_value: "Value is not in the list of allowed values",
  pattern_mismatch: "Value does not match the required format",
  exact_duplicate: "Exact duplicate of an earlier row",
  duplicate_key_conflict: "Same key as another row with different values — needs manual review",
};

/** Default schema: the downstream "customer orders" import table. */
export const SAMPLE_SCHEMA = {
  name: "Customer orders import",
  columns: [
    { name: "order_id", type: "string", required: true, transform: "upper", pattern: "^ORD-\\d{5}$", patternHint: "ORD-12345" },
    { name: "customer_name", type: "string", required: true, transform: "title" },
    { name: "email", type: "email", required: true, transform: "lower" },
    { name: "country", type: "enum", required: true, transform: "title", allowed: ["Canada", "United States", "Mexico"],
      aliases: { CA: "Canada", CAN: "Canada", US: "United States", USA: "United States", "U.S.": "United States", "U.S.A.": "United States", MX: "Mexico", MEX: "Mexico" } },
    { name: "order_date", type: "date", required: true },
    { name: "quantity", type: "integer", required: true, min: 1 },
    { name: "unit_price", type: "decimal", required: true, min: 0 },
    { name: "status", type: "enum", required: false, transform: "title", allowed: ["Pending", "Shipped", "Delivered", "Cancelled"] },
  ],
  key: ["order_id"],
  ambiguousDates: "reject", // "reject" | "mdy" | "dmy"
};

export const SAMPLE_CSV = `order_id,customer_name,email,country,order_date,quantity,unit_price,status
ORD-10001,  jane   doe ,Jane.Doe@Example.com,canada,2025-03-04,2,19.99,shipped
ORD-10002,Marcus Lee,marcus.lee@example,USA,2025-03-05,1,249.00,Delivered
ORD-10003,Priya Patel,priya.patel@example.com,United States,2025/03/06,3,"$1,050.00",Pending
ORD-10004,Chen Wei,chen.wei@example.com,Canada,03/07/2025,-2,15.50,Pending
ORD-10005,,sam.rivera@example.com,Canada,2025-03-08,1,9.99,Pending
ORD-10006,Olivia Brown,olivia.brown@example.com,Mexico,2025-02-30,4,12.00,Shipped
ORD-10007,Noah Wilson,noah.wilson@example.com,Canada,2025-03-09,two,8.75,Pending
ORD-10001,Jane Doe,jane.doe@example.com,Canada,2025-03-04,2,19.99,Shipped
ORD-10008,Ava Martin, ava.martin@example.com ,CA,25/03/2025,1,30.00,Delivered
ORD-10009,Liam O'Connor,liam.oconnor@example.com,Canada,2025-03-10,5,7.25,Shipped
ORD-10010,Emma Davis,emma.davis@example.com,United States,2025-03-11,2,45.00,Pending
ORD-10010,Emma Davis,emma.davis@example.com,United States,2025-03-11,20,45.00,Pending
ORD-10011,Lucas Garcia,lucas.garcia@example.com,Mexico,2025-03-11,1,99.99,Lost
ORD-10012,Mia Thompson,mia.thompson@example.com,Germany,2025-03-12,3,14.00,Pending
ORD-10013,Ethan Clark,ethan.clark@example.com,United States,2025-03-12,"1,200",0.45,Shipped
ORD-10014,Sophia Lewis,sophia.lewis@example..com,Canada,2025-03-13,1,22.50,Pending
ord-10015,Benjamin Hall,benjamin.hall@example.com,us,"Mar 14, 2025",2,18.00,delivered
10016,Isabella Young,isabella.young@example.com,Canada,2025-03-14,1,5.00,Pending
ORD-10017,James King,james.king@example.com,Canada,2025-03-15,1,abc,Pending
,,,,,,,
ORD-10018,Charlotte Wright,charlotte.wright@example.com,Mexico,2025-03-16,6,11.10,Shipped
ORD-10019,Henry Scott,henry.scott@example.com,Canada,2025-03-16,2,64.00,
ORD-10020,Amelia Green,amelia.green@example.com,United States,2025-03-17,1,120.00,Delivered
ORD-10021,Daniel Adams,daniel.adams@example.com,Canada,2025-03-17,3,9.50,Shipped
ORD-10022,Harper Baker,harper.baker@example.com,Canada,2025-03-18,1,75.00,Pending
ORD-10023,Matthew Nelson,matthew.nelson@example.com,United States,2025-03-18,4,16.25,Delivered
ORD-10024,Evelyn Carter,evelyn.carter@example.com,Mexico,2025-03-19,2,33.00,Cancelled
ORD-10025,Jack Mitchell,jack.mitchell@example.com,Canada,2025-03-19,1,250.00,Shipped
`;

/* ------------------------------------------------------------------ */
/* CSV parsing / serialising (RFC 4180)                                */
/* ------------------------------------------------------------------ */
export function parseCSV(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const rows = [];
  let row = [], field = "", inQuotes = false, quoted = false, i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; quoted = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; quoted = false; i++; continue; }
    if (ch === "\r") { i++; continue; }
    if (ch === "\n") {
      // Blank lines are skipped (same behaviour as Python's csv module).
      if (!(row.length === 0 && field === "" && !quoted)) { row.push(field); rows.push(row); }
      row = []; field = ""; quoted = false; i++; continue;
    }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  // Drop fully blank trailing lines (a lone "" field), keep rows of empty fields (",,,").
  while (rows.length && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === "") rows.pop();
  return rows;
}

const needsQuote = (v) => /[",\n\r]/.test(v) || /^\s|\s$/.test(v);
export const csvCell = (v) => {
  const s = v == null ? "" : String(v);
  return needsQuote(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCSV = (header, rows) => [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";

/* ------------------------------------------------------------------ */
/* Value-level helpers                                                 */
/* ------------------------------------------------------------------ */
export const normalizeHeader = (h) => h.trim().toLowerCase().replace(/[\s\-]+/g, "_");
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-'’])(\p{L})/gu, (_m, p, c) => p + c.toUpperCase());

export function applyTransform(value, transform) {
  // Always: trim ends and collapse internal runs of whitespace (logged if it changes anything).
  let v = value.replace(/\s+/g, " ").trim();
  if (transform === "upper") v = v.toUpperCase();
  else if (transform === "lower") v = v.toLowerCase();
  else if (transform === "title") v = titleCase(v);
  return v;
}

const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$/;
export function isValidEmail(v) {
  return EMAIL_RE.test(v) && !v.includes("..") && !/^\.|\.@|@\./.test(v);
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, "0");
export function isRealDate(y, m, d) {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const dim = [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d <= dim;
}

/**
 * Parse a date string → { iso } | { error: rule }.
 * Accepts ISO (YYYY-MM-DD), YYYY/MM/DD, YYYY.MM.DD, "Mar 14, 2025", "14 Mar 2025",
 * and NN/NN/YYYY — the last only when unambiguous or when an interpretation is configured.
 */
export function parseDate(v, ambiguous = "reject") {
  let m;
  const ok = (y, mo, d) => (isRealDate(y, mo, d) ? { iso: `${y}-${pad(mo)}-${pad(d)}` } : { error: "invalid_date" });
  if ((m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return ok(+m[1], +m[2], +m[3]);
  if ((m = v.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/))) {
    const mo = MONTHS[m[1].toLowerCase().slice(0, m[1].toLowerCase().startsWith("sept") ? 4 : 3)];
    return mo ? ok(+m[3], mo, +m[2]) : { error: "invalid_date" };
  }
  if ((m = v.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$/))) {
    const mo = MONTHS[m[2].toLowerCase().slice(0, 3)];
    return mo ? ok(+m[3], mo, +m[1]) : { error: "invalid_date" };
  }
  if ((m = v.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/))) {
    const a = +m[1], b = +m[2], y = +m[3];
    if (a > 12 && b <= 12) return ok(y, b, a); // must be D/M/Y
    if (b > 12 && a <= 12) return ok(y, a, b); // must be M/D/Y
    if (a === b) return ok(y, a, b);           // 05/05 is the same either way
    if (a > 12 && b > 12) return { error: "invalid_date" };
    if (ambiguous === "mdy") return ok(y, a, b);
    if (ambiguous === "dmy") return ok(y, b, a);
    return { error: "ambiguous_date" };
  }
  return { error: "invalid_date" };
}

/** Numbers: strips a leading currency symbol and thousands separators (logged as corrections). */
export function parseNumber(v, integer = false) {
  let s = v.replace(/^[$€£]\s?/, "");
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  if (!/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s)) return { error: "invalid_number" };
  const n = Number(s);
  if (integer && !Number.isInteger(n)) return { error: "invalid_integer" };
  return { value: n, text: integer ? String(n) : s.replace(/^\+/, "") };
}

/* ------------------------------------------------------------------ */
/* Schema inference (for files that don't match the sample schema)     */
/* ------------------------------------------------------------------ */
export function inferSchema(headers, records) {
  const columns = headers.map((h, j) => {
    const name = normalizeHeader(h);
    const vals = records.map((r) => (r[j] ?? "").trim()).filter(Boolean);
    const share = (fn) => (vals.length ? vals.filter(fn).length / vals.length : 0);
    let type = "string";
    if (/e-?mail/.test(name) || share((v) => v.includes("@")) > 0.8) type = "email";
    else if (share((v) => !parseDate(v, "mdy").error) > 0.8) type = "date";
    else if (share((v) => !parseNumber(v, true).error) > 0.9) type = "integer";
    else if (share((v) => !parseNumber(v).error) > 0.9) type = "decimal";
    return { name, type, required: false, transform: type === "email" ? "lower" : "none" };
  });
  const keyCol = columns.find((c) => /(^|_)id$/.test(c.name));
  return { name: "Inferred from file", columns, key: keyCol ? [keyCol.name] : [], ambiguousDates: "reject" };
}

/* ------------------------------------------------------------------ */
/* Main entry point                                                    */
/* ------------------------------------------------------------------ */
export function processCSV(text, schema = SAMPLE_SCHEMA) {
  const records = parseCSV(text ?? "");
  return processRecords(records, schema);
}

export function processRecords(records, schema = SAMPLE_SCHEMA) {
  const result = {
    fatal: null, headers: [], extraColumns: [], schema, rows: [],
    summary: { processed: 0, accepted: 0, rejected: 0, duplicates: 0, corrected: 0, issues: 0, byRule: {}, byColumn: {} },
    quality: { score: 0, completeness: 0, validity: 0, uniqueness: 0 },
  };
  if (!records.length || records[0].every((h) => !h.trim())) {
    result.fatal = { rule: "empty_dataset", message: "The file is empty — no header row was found." };
    return result;
  }
  const rawHeaders = records[0];
  const headers = rawHeaders.map(normalizeHeader);
  result.headers = headers;
  const colIndex = Object.fromEntries(headers.map((h, j) => [h, j]));
  const missing = schema.columns.filter((c) => c.required && !(c.name in colIndex)).map((c) => c.name);
  if (missing.length) {
    result.fatal = { rule: "missing_required_column", columns: missing,
      message: `Missing required column${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}. The file was not processed.` };
    return result;
  }
  const known = new Set(schema.columns.map((c) => c.name));
  result.extraColumns = headers.filter((h) => !known.has(h));
  const cols = schema.columns.filter((c) => c.name in colIndex);
  const dataRecords = records.slice(1);
  if (!dataRecords.length) {
    result.fatal = { rule: "empty_dataset", message: "The file has a header row but no data rows." };
    return result;
  }

  let reqCells = 0, reqFilled = 0, checked = 0, valid = 0;

  dataRecords.forEach((rec, k) => {
    const line = k + 2; // header is line 1
    const raw = Object.fromEntries(headers.map((h, j) => [h, rec[j] ?? ""]));
    const row = { line, raw, clean: {}, errors: [], corrections: [], status: "accepted", duplicateOf: null };
    if (rec.length !== headers.length) {
      row.errors.push({ column: "*", rule: "column_count", value: `${rec.length} fields`,
        message: `${RULES.column_count} (${rec.length} vs ${headers.length})` });
    }
    for (const c of cols) {
      const original = raw[c.name];
      const spaced = original.replace(/\s+/g, " ").trim();
      // Enum matching is case-insensitive and maps to the canonical spelling, so skip case transforms there.
      let v = applyTransform(original, c.type === "enum" ? "none" : c.transform);
      if (c.required) { reqCells++; if (v !== "") reqFilled++; }
      if (v === "") {
        row.clean[c.name] = "";
        if (c.required) row.errors.push({ column: c.name, rule: "missing_value", value: original, message: RULES.missing_value });
        continue;
      }
      checked++;
      const cased = v;
      const err = (rule, extra = "") => row.errors.push({ column: c.name, rule, value: original, message: RULES[rule] + extra });
      let failed = false;
      switch (c.type) {
        case "email":
          if (!isValidEmail(v)) { err("invalid_email"); failed = true; }
          break;
        case "integer":
        case "decimal": {
          const r = parseNumber(v, c.type === "integer");
          if (r.error) { err(r.error); failed = true; break; }
          v = r.text;
          if (c.min != null && r.value < c.min) { err("out_of_range", ` (minimum ${c.min})`); failed = true; }
          if (c.max != null && r.value > c.max) { err("out_of_range", ` (maximum ${c.max})`); failed = true; }
          break;
        }
        case "date": {
          const r = parseDate(v, schema.ambiguousDates || "reject");
          if (r.error) { err(r.error); failed = true; } else v = r.iso;
          break;
        }
        case "enum": {
          const allowed = c.allowed || [];
          const hit = allowed.find((a) => a.toLowerCase() === v.toLowerCase());
          const aliasKey = Object.keys(c.aliases || {}).find((a) => a.toLowerCase() === v.toLowerCase());
          if (hit) v = hit;
          else if (aliasKey) v = c.aliases[aliasKey];
          else { err("invalid_value", ` (allowed: ${allowed.join(", ")})`); failed = true; }
          break;
        }
        default:
          if (c.pattern && !new RegExp(c.pattern).test(v)) {
            err("pattern_mismatch", c.patternHint ? ` (expected e.g. ${c.patternHint})` : ""); failed = true;
          }
      }
      if (!failed) valid++;
      // One logged correction per cell (original → final), naming each step applied.
      if (!failed && v !== original) {
        const steps = [];
        if (spaced !== original) steps.push("whitespace");
        if (cased !== spaced) steps.push("capitalization");
        if (v !== cased) steps.push(c.type === "enum" ? "standard_value" : `${c.type}_format`);
        row.corrections.push({ column: c.name, from: original, to: v, rule: steps.join("+") });
      }
      row.clean[c.name] = v;
    }
    for (const x of result.extraColumns) row.clean[x] = raw[x];
    result.rows.push(row);
  });

  /* ---- Duplicate detection (on cleaned values) ---- */
  const sig = (r) => cols.map((c) => r.clean[c.name]).join("␟");
  const firstBySig = new Map();
  for (const r of result.rows) {
    if (cols.every((c) => r.clean[c.name] === "")) continue; // fully blank rows are "missing", not duplicates
    const s = sig(r);
    if (firstBySig.has(s)) {
      r.status = "duplicate";
      r.duplicateOf = firstBySig.get(s).line;
      r.errors.push({ column: "*", rule: "exact_duplicate", value: "", message: `${RULES.exact_duplicate} (line ${r.duplicateOf})` });
    } else firstBySig.set(s, r);
  }
  const key = (schema.key || []).filter((k) => cols.some((c) => c.name === k));
  if (key.length) {
    const groups = new Map();
    for (const r of result.rows) {
      if (r.status === "duplicate") continue;
      const kv = key.map((k) => r.clean[k]).join("␟");
      if (key.some((k) => r.clean[k] === "")) continue;
      if (!groups.has(kv)) groups.set(kv, []);
      groups.get(kv).push(r);
    }
    for (const [kv, rs] of groups) {
      if (rs.length < 2) continue;
      for (const r of rs) {
        const others = rs.filter((o) => o !== r).map((o) => o.line).join(", ");
        r.errors.push({ column: key.join("+"), rule: "duplicate_key_conflict", value: kv.replace(/␟/g, " | "),
          message: `${RULES.duplicate_key_conflict} (lines ${others})` });
      }
    }
  }

  /* ---- Classification + summary ---- */
  const S = result.summary;
  let dupLike = 0;
  for (const r of result.rows) {
    if (r.status !== "duplicate" && r.errors.length) r.status = "rejected";
    S.processed++;
    if (r.status === "accepted") S.accepted++;
    else if (r.status === "duplicate") S.duplicates++;
    else S.rejected++;
    if (r.corrections.length && r.status === "accepted") S.corrected++; // accepted after correction
    if (r.status === "duplicate" || r.errors.some((e) => e.rule === "duplicate_key_conflict")) dupLike++;
    for (const e of r.errors) {
      S.issues++;
      S.byRule[e.rule] = (S.byRule[e.rule] || 0) + 1;
      S.byColumn[e.column] = (S.byColumn[e.column] || 0) + 1;
    }
  }
  const ratio = (a, b) => (b ? a / b : 1);
  result.quality = {
    score: Math.round(ratio(S.accepted, S.processed) * 1000) / 10,
    completeness: ratio(reqFilled, reqCells),
    validity: ratio(valid, checked),
    uniqueness: ratio(S.processed - dupLike, S.processed),
  };
  return result;
}

/* ------------------------------------------------------------------ */
/* Export builders                                                     */
/* ------------------------------------------------------------------ */
export function cleanedCSV(result) {
  const header = [...result.schema.columns.filter((c) => result.headers.includes(c.name)).map((c) => c.name), ...result.extraColumns];
  const rows = result.rows.filter((r) => r.status === "accepted").map((r) => header.map((h) => r.clean[h]));
  return toCSV(header, rows);
}

export function rejectedCSV(result) {
  const header = ["source_line", "outcome", "reasons", ...result.headers];
  const rows = result.rows.filter((r) => r.status !== "accepted").map((r) => [
    r.line, r.status, r.errors.map((e) => (e.column === "*" ? e.message : `${e.column}: ${e.message}`)).join("; "),
    ...result.headers.map((h) => r.raw[h]),
  ]);
  return toCSV(header, rows);
}

export function errorReportCSV(result) {
  const header = ["source_line", "column", "rule", "severity", "original_value", "corrected_value", "message"];
  const rows = [];
  for (const r of result.rows) {
    for (const e of r.errors) rows.push([r.line, e.column, e.rule, "error", e.value, "", e.message]);
    for (const c of r.corrections) rows.push([r.line, c.column, c.rule, "correction", c.from, c.to, `Corrected (${c.rule.replace(/\+/g, ", ")})`]);
  }
  rows.sort((a, b) => a[0] - b[0] || (a[3] === b[3] ? 0 : a[3] === "error" ? -1 : 1));
  return toCSV(header, rows);
}

export function summaryJSON(result) {
  return JSON.stringify({
    schema: result.schema.name,
    processed_at: new Date().toISOString(),
    fatal: result.fatal,
    summary: result.summary,
    quality: result.quality,
    extra_columns: result.extraColumns,
  }, null, 2);
}
