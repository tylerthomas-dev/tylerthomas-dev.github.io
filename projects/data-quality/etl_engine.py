"""
Automated Data Quality & ETL Engine — Python / pandas reference implementation.

Mirrors the browser engine (validator.js) rule for rule, so the same CSV gives
the same accepted / rejected / duplicate outcome in both. Intended to run as a
scheduled job in front of an ERP import or BI dataflow.

    python projects/data-quality/etl_engine.py input.csv --out-dir output/
    python projects/data-quality/etl_engine.py --sample --out-dir output/

Outputs: cleaned.csv, rejected.csv, error_report.csv, summary.json
Exit code: 0 = processed, 2 = fatal file-level error (e.g. missing columns).

Principles: nothing is silently changed (every correction is logged), nothing
is silently dropped (rejected rows are preserved with reasons), and ambiguous
values are never guessed unless an interpretation is configured.
"""

from __future__ import annotations

import argparse
import copy
import csv
import io
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
SAMPLE_PATH = HERE / "sample_data.csv"

RULES = {
    "missing_required_column": "Required column is missing from the file",
    "empty_dataset": "The file contains no data rows",
    "column_count": "Row has a different number of fields than the header",
    "missing_value": "Required value is missing",
    "invalid_email": "Not a valid email address",
    "invalid_number": "Not a valid number",
    "invalid_integer": "Not a whole number",
    "out_of_range": "Value is outside the allowed range",
    "invalid_date": "Not a valid calendar date",
    "ambiguous_date": "Ambiguous date — day and month could be swapped",
    "invalid_value": "Value is not in the list of allowed values",
    "pattern_mismatch": "Value does not match the required format",
    "exact_duplicate": "Exact duplicate of an earlier row",
    "duplicate_key_conflict": "Same key as another row with different values — needs manual review",
}

SAMPLE_SCHEMA: dict = {
    "name": "Customer orders import",
    "columns": [
        {"name": "order_id", "type": "string", "required": True, "transform": "upper",
         "pattern": r"^ORD-\d{5}$", "patternHint": "ORD-12345"},
        {"name": "customer_name", "type": "string", "required": True, "transform": "title"},
        {"name": "email", "type": "email", "required": True, "transform": "lower"},
        {"name": "country", "type": "enum", "required": True, "transform": "title",
         "allowed": ["Canada", "United States", "Mexico"],
         "aliases": {"CA": "Canada", "CAN": "Canada", "US": "United States", "USA": "United States",
                     "U.S.": "United States", "U.S.A.": "United States", "MX": "Mexico", "MEX": "Mexico"}},
        {"name": "order_date", "type": "date", "required": True},
        {"name": "quantity", "type": "integer", "required": True, "min": 1},
        {"name": "unit_price", "type": "decimal", "required": True, "min": 0},
        {"name": "status", "type": "enum", "required": False, "transform": "title",
         "allowed": ["Pending", "Shipped", "Delivered", "Cancelled"]},
    ],
    "key": ["order_id"],
    "ambiguousDates": "reject",  # "reject" | "mdy" | "dmy"
}


# ---------------------------------------------------------------------------
# Value helpers
# ---------------------------------------------------------------------------
def normalize_header(h: str) -> str:
    return re.sub(r"[\s\-]+", "_", h.strip().lower())


def title_case(s: str) -> str:
    return re.sub(r"(^|[\s\-'’])([^\W\d_])", lambda m: m.group(1) + m.group(2).upper(), s.lower())


def apply_transform(value: str, transform: str | None) -> str:
    v = re.sub(r"\s+", " ", value).strip()
    if transform == "upper":
        return v.upper()
    if transform == "lower":
        return v.lower()
    if transform == "title":
        return title_case(v)
    return v


EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9\-]+(\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,}$")


def is_valid_email(v: str) -> bool:
    return bool(EMAIL_RE.match(v)) and ".." not in v and not re.search(r"^\.|\.@|@\.", v)


MONTHS = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8,
          "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12}


def is_real_date(y: int, m: int, d: int) -> bool:
    if y < 1900 or y > 2100 or m < 1 or m > 12 or d < 1:
        return False
    leap = (y % 4 == 0 and y % 100 != 0) or y % 400 == 0
    dim = [31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    return d <= dim


def parse_date(v: str, ambiguous: str = "reject") -> tuple[str | None, str | None]:
    """Return (iso, None) or (None, rule)."""
    def ok(y, mo, d):
        return (f"{y}-{mo:02d}-{d:02d}", None) if is_real_date(y, mo, d) else (None, "invalid_date")

    if m := re.match(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$", v):
        return ok(int(m[1]), int(m[2]), int(m[3]))
    if m := re.match(r"^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$", v):
        name = m[1].lower()
        mo = MONTHS.get(name[:4] if name.startswith("sept") else name[:3])
        return ok(int(m[3]), mo, int(m[2])) if mo else (None, "invalid_date")
    if m := re.match(r"^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})$", v):
        mo = MONTHS.get(m[2].lower()[:3])
        return ok(int(m[3]), mo, int(m[1])) if mo else (None, "invalid_date")
    if m := re.match(r"^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$", v):
        a, b, y = int(m[1]), int(m[2]), int(m[3])
        if a > 12 and b <= 12:
            return ok(y, b, a)
        if b > 12 and a <= 12:
            return ok(y, a, b)
        if a == b:
            return ok(y, a, b)
        if a > 12 and b > 12:
            return None, "invalid_date"
        if ambiguous == "mdy":
            return ok(y, a, b)
        if ambiguous == "dmy":
            return ok(y, b, a)
        return None, "ambiguous_date"
    return None, "invalid_date"


def parse_number(v: str, integer: bool = False) -> tuple[float | None, str | None, str | None]:
    """Return (value, normalized_text, None) or (None, None, rule)."""
    s = re.sub(r"^[$€£]\s?", "", v)
    if re.match(r"^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$", s):
        s = s.replace(",", "")
    if not re.match(r"^[+-]?(\d+(\.\d+)?|\.\d+)$", s):
        return None, None, "invalid_number"
    n = float(s)
    if integer:
        if not n.is_integer():
            return None, None, "invalid_integer"
        return n, str(int(n)), None
    return n, s.lstrip("+"), None


# ---------------------------------------------------------------------------
# Result containers
# ---------------------------------------------------------------------------
@dataclass
class RowResult:
    line: int
    raw: dict
    clean: dict = field(default_factory=dict)
    errors: list = field(default_factory=list)
    corrections: list = field(default_factory=list)
    status: str = "accepted"
    duplicate_of: int | None = None


@dataclass
class EngineResult:
    schema: dict
    fatal: dict | None = None
    headers: list = field(default_factory=list)
    extra_columns: list = field(default_factory=list)
    rows: list = field(default_factory=list)
    summary: dict = field(default_factory=dict)
    quality: dict = field(default_factory=dict)

    # ---- pandas views ---------------------------------------------------
    def cleaned(self) -> pd.DataFrame:
        cols = [c["name"] for c in self.schema["columns"] if c["name"] in self.headers] + self.extra_columns
        return pd.DataFrame([[r.clean[c] for c in cols] for r in self.rows if r.status == "accepted"], columns=cols)

    def rejected(self) -> pd.DataFrame:
        cols = ["source_line", "outcome", "reasons", *self.headers]
        data = []
        for r in self.rows:
            if r.status == "accepted":
                continue
            reasons = "; ".join(e["message"] if e["column"] == "*" else f"{e['column']}: {e['message']}" for e in r.errors)
            data.append([r.line, r.status, reasons, *[r.raw[h] for h in self.headers]])
        return pd.DataFrame(data, columns=cols)

    def error_report(self) -> pd.DataFrame:
        data = []
        for r in self.rows:
            data += [[r.line, e["column"], e["rule"], "error", e["value"], "", e["message"]] for e in r.errors]
            data += [[r.line, c["column"], c["rule"], "correction", c["from"], c["to"],
                      f"Corrected ({c['rule'].replace('+', ', ')})"] for c in r.corrections]
        df = pd.DataFrame(data, columns=["source_line", "column", "rule", "severity", "original_value", "corrected_value", "message"])
        df["_sev"] = (df["severity"] != "error").astype(int)
        return df.sort_values(["source_line", "_sev"], kind="stable").drop(columns="_sev").reset_index(drop=True)


# ---------------------------------------------------------------------------
# Engine
# ---------------------------------------------------------------------------
def read_records(text: str) -> list[list[str]]:
    if text.startswith("﻿"):
        text = text[1:]
    rows = list(csv.reader(io.StringIO(text)))
    while rows and (rows[-1] == [] or rows[-1] == [""]):
        rows.pop()
    return [r for r in rows if r != []]


def process_csv(text: str, schema: dict | None = None) -> EngineResult:
    return process_records(read_records(text or ""), schema or SAMPLE_SCHEMA)


def process_file(path: str | Path, schema: dict | None = None) -> EngineResult:
    return process_csv(Path(path).read_text(encoding="utf-8-sig"), schema)


def process_records(records: list[list[str]], schema: dict) -> EngineResult:
    res = EngineResult(schema=schema)
    res.summary = {"processed": 0, "accepted": 0, "rejected": 0, "duplicates": 0, "corrected": 0,
                   "issues": 0, "byRule": {}, "byColumn": {}}
    res.quality = {"score": 0, "completeness": 0, "validity": 0, "uniqueness": 0}

    if not records or all(not h.strip() for h in records[0]):
        res.fatal = {"rule": "empty_dataset", "message": "The file is empty — no header row was found."}
        return res
    headers = [normalize_header(h) for h in records[0]]
    res.headers = headers
    missing = [c["name"] for c in schema["columns"] if c.get("required") and c["name"] not in headers]
    if missing:
        res.fatal = {"rule": "missing_required_column", "columns": missing,
                     "message": f"Missing required column{'s' if len(missing) > 1 else ''}: {', '.join(missing)}. The file was not processed."}
        return res
    known = {c["name"] for c in schema["columns"]}
    res.extra_columns = [h for h in headers if h not in known]
    cols = [c for c in schema["columns"] if c["name"] in headers]
    data = records[1:]
    if not data:
        res.fatal = {"rule": "empty_dataset", "message": "The file has a header row but no data rows."}
        return res

    req_cells = req_filled = checked = valid = 0
    for k, rec in enumerate(data):
        raw = {h: (rec[j] if j < len(rec) else "") for j, h in enumerate(headers)}
        row = RowResult(line=k + 2, raw=raw)
        if len(rec) != len(headers):
            row.errors.append({"column": "*", "rule": "column_count", "value": f"{len(rec)} fields",
                               "message": f"{RULES['column_count']} ({len(rec)} vs {len(headers)})"})
        for c in cols:
            original = raw[c["name"]]
            spaced = re.sub(r"\s+", " ", original).strip()
            v = apply_transform(original, None if c["type"] == "enum" else c.get("transform"))
            if c.get("required"):
                req_cells += 1
                req_filled += v != ""
            if v == "":
                row.clean[c["name"]] = ""
                if c.get("required"):
                    row.errors.append({"column": c["name"], "rule": "missing_value", "value": original, "message": RULES["missing_value"]})
                continue
            checked += 1
            cased = v
            failed = False

            def err(rule: str, extra: str = "") -> None:
                row.errors.append({"column": c["name"], "rule": rule, "value": original, "message": RULES[rule] + extra})

            t = c["type"]
            if t == "email":
                if not is_valid_email(v):
                    err("invalid_email"); failed = True
            elif t in ("integer", "decimal"):
                n, text, rule = parse_number(v, t == "integer")
                if rule:
                    err(rule); failed = True
                else:
                    v = text
                    if c.get("min") is not None and n < c["min"]:
                        err("out_of_range", f" (minimum {c['min']})"); failed = True
                    if c.get("max") is not None and n > c["max"]:
                        err("out_of_range", f" (maximum {c['max']})"); failed = True
            elif t == "date":
                iso, rule = parse_date(v, schema.get("ambiguousDates", "reject"))
                if rule:
                    err(rule); failed = True
                else:
                    v = iso
            elif t == "enum":
                allowed = c.get("allowed", [])
                hit = next((a for a in allowed if a.lower() == v.lower()), None)
                alias = next((a for a in c.get("aliases", {}) if a.lower() == v.lower()), None)
                if hit:
                    v = hit
                elif alias:
                    v = c["aliases"][alias]
                else:
                    err("invalid_value", f" (allowed: {', '.join(allowed)})"); failed = True
            elif c.get("pattern") and not re.search(c["pattern"], v):
                err("pattern_mismatch", f" (expected e.g. {c['patternHint']})" if c.get("patternHint") else ""); failed = True

            if not failed:
                valid += 1
                if v != original:
                    steps = []
                    if spaced != original:
                        steps.append("whitespace")
                    if cased != spaced:
                        steps.append("capitalization")
                    if v != cased:
                        steps.append("standard_value" if t == "enum" else f"{t}_format")
                    row.corrections.append({"column": c["name"], "from": original, "to": v, "rule": "+".join(steps)})
            row.clean[c["name"]] = v
        for x in res.extra_columns:
            row.clean[x] = raw[x]
        res.rows.append(row)

    _flag_duplicates(res, cols)

    S = res.summary
    dup_like = 0
    for r in res.rows:
        if r.status != "duplicate" and r.errors:
            r.status = "rejected"
        S["processed"] += 1
        S["accepted" if r.status == "accepted" else "duplicates" if r.status == "duplicate" else "rejected"] += 1
        if r.corrections and r.status == "accepted":
            S["corrected"] += 1
        if r.status == "duplicate" or any(e["rule"] == "duplicate_key_conflict" for e in r.errors):
            dup_like += 1
        for e in r.errors:
            S["issues"] += 1
            S["byRule"][e["rule"]] = S["byRule"].get(e["rule"], 0) + 1
            S["byColumn"][e["column"]] = S["byColumn"].get(e["column"], 0) + 1

    ratio = lambda a, b: a / b if b else 1.0  # noqa: E731
    res.quality = {
        "score": round(ratio(S["accepted"], S["processed"]) * 1000) / 10,
        "completeness": ratio(req_filled, req_cells),
        "validity": ratio(valid, checked),
        "uniqueness": ratio(S["processed"] - dup_like, S["processed"]),
    }
    return res


def _flag_duplicates(res: EngineResult, cols: list[dict]) -> None:
    """Exact duplicates (on cleaned values) and conflicting duplicate keys, using pandas."""
    if not res.rows:
        return
    names = [c["name"] for c in cols]
    frame = pd.DataFrame([[r.clean[n] for n in names] for r in res.rows], columns=names)
    frame["_line"] = [r.line for r in res.rows]
    blank = (frame[names] == "").all(axis=1)

    dup_mask = frame[names].duplicated(keep="first") & ~blank
    first_line = frame[~blank].groupby(names, sort=False)["_line"].transform("first")
    for i in frame.index[dup_mask]:
        r = res.rows[i]
        r.status = "duplicate"
        r.duplicate_of = int(first_line[i])
        r.errors.append({"column": "*", "rule": "exact_duplicate", "value": "",
                         "message": f"{RULES['exact_duplicate']} (line {r.duplicate_of})"})

    key = [k for k in res.schema.get("key", []) if k in names]
    if not key:
        return
    cand = frame[~dup_mask & ~blank & (frame[key] != "").all(axis=1)]
    for kv, grp in cand.groupby(key, sort=False):
        if len(grp) < 2:
            continue
        kv_text = " | ".join(kv) if isinstance(kv, tuple) else str(kv)
        for i in grp.index:
            others = ", ".join(str(l) for l in grp["_line"] if l != frame.at[i, "_line"])
            res.rows[i].errors.append({"column": "+".join(key), "rule": "duplicate_key_conflict", "value": kv_text,
                                       "message": f"{RULES['duplicate_key_conflict']} (lines {others})"})


def schema_with(**overrides) -> dict:
    """Copy of the sample schema with top-level overrides (e.g. ambiguousDates='dmy')."""
    s = copy.deepcopy(SAMPLE_SCHEMA)
    s.update(overrides)
    return s


def write_outputs(res: EngineResult, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    opts = dict(index=False, lineterminator="\n", quoting=csv.QUOTE_MINIMAL)
    res.cleaned().to_csv(out_dir / "cleaned.csv", **opts)
    res.rejected().to_csv(out_dir / "rejected.csv", **opts)
    res.error_report().to_csv(out_dir / "error_report.csv", **opts)
    (out_dir / "summary.json").write_text(json.dumps(
        {"schema": res.schema["name"], "fatal": res.fatal, "summary": res.summary, "quality": res.quality,
         "extra_columns": res.extra_columns}, indent=2) + "\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Validate and clean a CSV against the order-import schema.")
    ap.add_argument("input", nargs="?", type=Path, help="CSV file to process")
    ap.add_argument("--sample", action="store_true", help="process the bundled sample_data.csv")
    ap.add_argument("--out-dir", type=Path, default=Path("output"))
    ap.add_argument("--ambiguous-dates", choices=["reject", "mdy", "dmy"], default="reject")
    args = ap.parse_args(argv)
    src = SAMPLE_PATH if args.sample or not args.input else args.input
    res = process_file(src, schema_with(ambiguousDates=args.ambiguous_dates))
    if res.fatal:
        print(f"FATAL [{res.fatal['rule']}]: {res.fatal['message']}", file=sys.stderr)
        return 2
    write_outputs(res, args.out_dir)
    S, Q = res.summary, res.quality
    print(f"{src.name}: processed {S['processed']} · accepted {S['accepted']} · rejected {S['rejected']} · "
          f"duplicates {S['duplicates']} · corrected {S['corrected']}")
    print(f"quality score {Q['score']}% (completeness {Q['completeness']:.1%}, validity {Q['validity']:.1%}, "
          f"uniqueness {Q['uniqueness']:.1%}) → {args.out_dir}/")
    return 0


if __name__ == "__main__":
    sys.exit(main())
