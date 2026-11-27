# Automated Data Quality & ETL Engine

**Live demo:** https://tylerthomas-dev.github.io/projects/data-quality/
**Stack:** JavaScript (in the browser) · Python + pandas (for scheduled jobs) · pytest · node:test

> Independent portfolio project. The sample file is synthetic. Uploaded files are processed in the
> browser and never sent anywhere.

## The problem

Hand-entered or exported order data picks up the same problems: duplicates, bad emails, negative
quantities, dates like `03/07/2025`, stray spaces. Loaded as-is, they break reports. This engine sits
in front of the import and checks every file first.

**One rule: nothing is changed or dropped silently.**

## What it does

1. **Upload** a CSV (or edit the built-in 28-row sample).
2. **Validate** every value against the order-import format.
3. **Fix** what's safe to fix, and log each change with before and after values.
4. **Reject** everything else with a reason, keeping the original row for review.
5. **Export** three files: the cleaned rows, the rejected rows with reasons, and a cell-level report of every error and fix.

### The rules

| Column | Must be | Auto-fix (logged) |
|---|---|---|
| `order_id` | Format `ORD-12345` | trim, UPPER-case |
| `customer_name` | Not empty | trim, Title Case |
| `email` | Valid email | trim, lower-case |
| `country` | Canada, United States or Mexico | fix case, map aliases (`USA` → `United States`) |
| `order_date` | Real calendar date | convert to `YYYY-MM-DD` |
| `quantity` | Whole number ≥ 1 | remove commas (`1,200` → `1200`) |
| `unit_price` | Number ≥ 0 | remove `$` and commas |
| `status` (optional) | Pending, Shipped, Delivered or Cancelled | fix case |

A file missing a required column is refused outright; the engine never guesses which column is which.

### The judgment calls

| Situation | Decision | Why |
|---|---|---|
| `03/07/2025` | **Reject** for review | Could be March 7 or July 3. A wrong date is worse than a missing one, because nobody notices it |
| `25/03/2025` | **Convert** to `2025-03-25` | There's no month 25, so it's unambiguous |
| Exact duplicate row (after cleaning, so `" jane doe"` = `"Jane Doe"`) | Keep the first, quarantine the copy | The copy adds nothing |
| Same `order_id`, different values (quantity 2 vs 20) | Reject **both** | The engine can't know which is right |

**Quality score** = accepted rows ÷ total rows. The sample scores **50%**: 14 accepted (5 of them after
fixes), 13 rejected, 1 duplicate.

## Two implementations, one set of rules

- `validator.js` runs in the browser, so anyone can try it without uploading data.
- `etl_engine.py` (pandas) is the version you'd schedule in production:
  `python etl_engine.py input.csv --out-dir out/`. It exits with code 2 if the file is refused, so a scheduler can alert on it.

`tests/python/test_parity.py` runs **both** engines on the same files (including an edge-case file with
quoted commas, Unicode, leap days and short rows) and checks they make the same decision on every row.

## Tests

```bash
python -m pytest tests/python/test_etl_engine.py tests/python/test_parity.py -q
node --test tests/js/validator.test.mjs
python projects/data-quality/etl_engine.py --sample --out-dir output/
```

Covered: empty files, missing columns, duplicates and key conflicts, invalid emails, negative
quantities, missing values, ambiguous and impossible dates, clean records, CSV quoting edge cases.

## Limitations & next steps

- Fixed rules for one file format. No fuzzy matching ("Jon" vs "John") or lookups against master data.
- Both engines load the whole file into memory.
- In a real setup: run the Python engine before the ERP import or Power BI refresh, and send the
  rejected file to a review queue (SharePoint list or ServiceNow ticket).
