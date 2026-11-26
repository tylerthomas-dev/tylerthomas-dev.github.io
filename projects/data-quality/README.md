# Automated Data Quality & ETL Engine

**Live demo:** https://tylerthomas-dev.github.io/projects/data-quality/
**Stack:** JavaScript (browser engine) · Python + pandas (reference engine) · pytest · node:test

> Independent portfolio project. The sample file is synthetic. Uploaded files are processed entirely
> in the browser and never sent anywhere.

---

## 1. Business use case

Order data entered by hand, or exported from one system and imported into another, picks up the same
problems: duplicates, malformed emails, negative quantities, `03/07/2025`-style dates, stray whitespace and
inconsistent capitalization. Loaded as-is, those records break downstream reports. Worse, a failing load
quietly drops some of them, and the numbers stop matching.

The engine sits in front of the import. It **corrects what is safe to correct, rejects what isn't, and
explains every decision**, so a person reviews a short exception list instead of the whole file.

## 2. Features

- Drag-and-drop upload, file picker, or an **editable built-in sample** (28 rows with deliberate issues)
- Animated pipeline: **Upload → Validate → Clean → Transform → Export**, with counts at each stage
- Configurable rules per column: type, required, part of record key, standardization, min value, allowed values
- Schema modes: the predefined *customer orders import* schema, or **rules inferred from the uploaded file**
- Configurable handling of ambiguous dates (reject / MM-DD / DD-MM)
- Counts: processed, accepted, rejected, corrected, duplicates, issues
- Quality score plus completeness, validity and uniqueness
- Issues by rule and by column; row-level before/after preview with highlighted corrections and errors
- Downloads: cleaned CSV, rejected records (original values + reasons), cell-level error & change report, summary JSON

## 3. Architecture

```
            ┌──────────────── validator.js (pure, no DOM) ────────────────┐
CSV text ──►│ parseCSV → header check → per-cell clean+validate →         │──► result
            │ duplicate detection → classification → quality metrics      │     ├─ cleanedCSV()
            └─────────────────────────────────────────────────────────────┘     ├─ rejectedCSV()
                         ▲                         ▲                             ├─ errorReportCSV()
                    app.js (UI)            previews.js (home page)               └─ summaryJSON()

etl_engine.py ── same rules in Python; pandas for frames, duplicate detection and outputs; CLI
```

`validator.js` is a pure module, used by the full demo, the home-page preview and the Node tests.
`etl_engine.py` is the version you'd schedule in production (`python etl_engine.py input.csv --out-dir out/`).

## 4. Validation rules

| Stage | Rule | Outcome |
|---|---|---|
| File | Empty file / header only | **Stop**: nothing processed |
| File | Required column missing (`missing_required_column`) | **Stop**: lists the missing columns; no guessing of mappings |
| File | Extra columns | Passed through untouched |
| Row | Field count differs from header (`column_count`) | Reject |
| Cell | Required value empty (`missing_value`) | Reject |
| Cell | Email fails `local@domain.tld`, consecutive dots, etc. (`invalid_email`) | Reject |
| Cell | Not a number / not a whole number (`invalid_number`, `invalid_integer`) | Reject |
| Cell | Below `min` / above `max` (e.g. negative quantity) (`out_of_range`) | Reject |
| Cell | Impossible date such as `2025-02-30` (`invalid_date`) | Reject |
| Cell | `NN/NN/YYYY` where both parts ≤ 12 (`ambiguous_date`) | Reject by default; or interpret as configured (logged) |
| Cell | Value outside the allowed list (`invalid_value`) | Reject |
| Cell | Doesn't match pattern, e.g. `^ORD-\d{5}$` (`pattern_mismatch`) | Reject |

### Safe corrections (always logged with before → after)

- Trim and collapse whitespace
- Capitalization: names → Title Case, emails → lower-case, IDs → UPPER-case
- Case variants and known aliases → canonical values (`canada → Canada`, `USA → United States`)
- Currency symbols and thousands separators (`$1,050.00 → 1050.00`, `"1,200" → 1200`)
- Unambiguous dates → ISO 8601 (`2025/03/06`, `Mar 14, 2025`, `25/03/2025` → `2025-03-25`)

Corrections are only kept for cells that then pass validation. A rejected row is exported with its
**original** values so the reviewer sees exactly what was submitted.

## 5. Duplicate handling

| Case | Policy | Why |
|---|---|---|
| **Exact duplicate**: identical after cleaning (so `"  jane doe"` = `"Jane Doe"`) | First occurrence kept; later copies quarantined as `duplicate`, pointing at the original line | Nothing is lost; the extra copy is a load artifact |
| **Key conflict**: same `order_id`, different values (e.g. quantity 2 vs 20) | **All** conflicting rows rejected for manual review | The engine can't know which version is correct, so loading either would be a guess |
| Fully blank rows | Treated as missing values, not duplicates of each other | Avoids hiding blank-row problems |

## 6. Quality metrics

| Metric | Definition |
|---|---|
| **Quality score** | accepted rows ÷ processed rows |
| Completeness | non-empty required cells ÷ required cells |
| Validity | cells passing their type/rule ÷ non-empty cells checked |
| Uniqueness | rows not involved in an exact duplicate or key conflict ÷ rows |

The sample file scores **50%**: 14 accepted (5 of them after correction), 13 rejected, 1 duplicate.

## 7. Error handling

- File-level problems stop processing with a specific message, and the UI offers to infer rules from the file instead.
- Files over 20 MB, or with an unexpected type, are refused before reading. Large files are processed in full, while the editor shows a truncated, read-only preview.
- The CSV parser follows RFC 4180: quoted fields, embedded commas, newlines and `""` escapes, CRLF, UTF-8 BOM. Blank lines are skipped, matching Python's `csv` module.
- The Python CLI exits with code `2` on a fatal file error, so a scheduler can alert on it.

## 8. Testing strategy

| Suite | What it covers |
|---|---|
| `tests/python/test_etl_engine.py` | Required cases (empty dataset, missing columns, duplicates, invalid emails, negative quantities, missing values, clean records) plus corrections, ambiguous dates, impossible dates, reject file contents, row accounting, CLI exit codes |
| `tests/js/validator.test.mjs` | Parser edge cases, CSV round-trip, email/date/number rules, end-to-end behaviour, schema inference |
| `tests/python/test_parity.py` | Runs **both engines** on the sample and on an edge-case file (quoted commas, Unicode, leap days, short rows, aliases, extra columns) under two date settings, and asserts identical statuses, cleaned values, errors and corrections, row by row |

```bash
python -m pytest tests/python/test_etl_engine.py tests/python/test_parity.py -q
node --test tests/js/validator.test.mjs
python projects/data-quality/etl_engine.py --sample --out-dir output/
```

## 9. Limitations

- Rule-based. No fuzzy matching ("Jon Smith" vs "John Smith"), no address normalization.
- Single file. No referential checks against master data (e.g. "does this customer exist?").
- Inference is heuristic and marks nothing as required. Review it before trusting the results.
- Both engines load the whole file into memory. Browser memory bounds file size in the demo; very large files would need chunked processing in Python.

## 10. Extending it for an enterprise

- Schedule `etl_engine.py` ahead of the ERP import or Power BI dataflow; fail the job on fatal errors.
- Send `rejected.csv` and `error_report.csv` to a review queue (SharePoint list, ServiceNow ticket) and re-ingest corrected rows.
- Store schemas as versioned JSON next to the target table definition, with lookups against master data.
- Track the quality score over time per source system, so a degrading feed gets spotted early.
