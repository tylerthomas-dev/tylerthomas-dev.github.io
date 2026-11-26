// Data quality engine: parser, value rules and end-to-end behaviour.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as V from "../../projects/data-quality/validator.js";

const HEADER = "order_id,customer_name,email,country,order_date,quantity,unit_price,status";
const run = (rows, schema) => V.processCSV([HEADER, ...rows].join("\n"), schema);

test("CSV parser handles quotes, embedded commas/newlines, CRLF, BOM and blank lines", () => {
  const rows = V.parseCSV('﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n\r\n1,,3\n');
  assert.deepEqual(rows, [["a", "b", "c"], ["x, y", 'he said "hi"', "line1\nline2"], ["1", "", "3"]]);
  assert.deepEqual(V.parseCSV(""), []);
});

test("CSV writer round-trips tricky values", () => {
  const csv = V.toCSV(["a", "b"], [['x,"y"', " padded "], ["multi\nline", ""]]);
  assert.deepEqual(V.parseCSV(csv), [["a", "b"], ['x,"y"', " padded "], ["multi\nline", ""]]);
});

test("email rule", () => {
  for (const ok of ["a@b.co", "first.last+tag@sub.example.com"]) assert.ok(V.isValidEmail(ok), ok);
  for (const bad of ["a@b", "a@@b.com", "a..b@c.com", "a@b..com", ".a@b.com", "a b@c.com", "@b.com"]) assert.ok(!V.isValidEmail(bad), bad);
});

test("date rule: ISO, unambiguous, ambiguous and impossible dates", () => {
  assert.deepEqual(V.parseDate("2025-03-04"), { iso: "2025-03-04" });
  assert.deepEqual(V.parseDate("2025/3/4"), { iso: "2025-03-04" });
  assert.deepEqual(V.parseDate("Mar 14, 2025"), { iso: "2025-03-14" });
  assert.deepEqual(V.parseDate("14 March 2025"), { iso: "2025-03-14" });
  assert.deepEqual(V.parseDate("25/03/2025"), { iso: "2025-03-25" });
  assert.deepEqual(V.parseDate("03/25/2025"), { iso: "2025-03-25" });
  assert.deepEqual(V.parseDate("03/07/2025"), { error: "ambiguous_date" });
  assert.deepEqual(V.parseDate("03/07/2025", "mdy"), { iso: "2025-03-07" });
  assert.deepEqual(V.parseDate("03/07/2025", "dmy"), { iso: "2025-07-03" });
  assert.deepEqual(V.parseDate("2025-02-30"), { error: "invalid_date" });
  assert.deepEqual(V.parseDate("2024-02-29"), { iso: "2024-02-29" });
  assert.deepEqual(V.parseDate("2023-02-29"), { error: "invalid_date" });
  assert.deepEqual(V.parseDate("tomorrow"), { error: "invalid_date" });
});

test("number rule strips currency and thousands separators only when unambiguous", () => {
  assert.deepEqual(V.parseNumber("$1,050.00"), { value: 1050, text: "1050.00" });
  assert.deepEqual(V.parseNumber("1,200", true), { value: 1200, text: "1200" });
  assert.deepEqual(V.parseNumber("2.5", true), { error: "invalid_integer" });
  assert.deepEqual(V.parseNumber("12,34"), { error: "invalid_number" });
  assert.deepEqual(V.parseNumber("two"), { error: "invalid_number" });
});

test("empty input and missing required columns stop the pipeline", () => {
  assert.equal(V.processCSV("").fatal.rule, "empty_dataset");
  assert.equal(V.processCSV(HEADER).fatal.rule, "empty_dataset");
  const r = V.processCSV("order_id,email\nORD-10001,a@b.com");
  assert.equal(r.fatal.rule, "missing_required_column");
  assert.deepEqual(r.fatal.columns, ["customer_name", "country", "order_date", "quantity", "unit_price"]);
  assert.equal(r.rows.length, 0);
});

test("a clean record is accepted unchanged", () => {
  const r = run(["ORD-10001,Jane Doe,jane@example.com,Canada,2025-03-04,2,19.99,Shipped"]);
  assert.equal(r.summary.accepted, 1);
  assert.equal(r.rows[0].corrections.length, 0);
  assert.equal(r.quality.score, 100);
});

test("safe corrections are applied and logged, original preserved", () => {
  const r = run(["ord-10001,  jane   DOE ,Jane@Example.COM,usa,2025/03/04,\"1,000\",$5.00,shipped"]);
  const row = r.rows[0];
  assert.equal(row.status, "accepted");
  assert.deepEqual(row.clean, { order_id: "ORD-10001", customer_name: "Jane Doe", email: "jane@example.com", country: "United States", order_date: "2025-03-04", quantity: "1000", unit_price: "5.00", status: "Shipped" });
  assert.equal(row.raw.customer_name, "  jane   DOE ");
  assert.equal(row.corrections.length, 8);
  assert.equal(r.summary.corrected, 1);
});

test("rejections keep the raw row and explain every failure", () => {
  const r = run(["ORD-10002,,bad-email,Germany,03/07/2025,-2,abc,Lost"]);
  const row = r.rows[0];
  assert.equal(row.status, "rejected");
  assert.deepEqual(row.errors.map((e) => e.rule).sort(),
    ["ambiguous_date", "invalid_email", "invalid_number", "invalid_value", "invalid_value", "missing_value", "out_of_range"].sort());
  assert.equal(row.raw.email, "bad-email");
  assert.match(V.rejectedCSV(r), /email: Not a valid email address/);
});

test("exact duplicates are detected on cleaned values; first occurrence kept", () => {
  const r = run([
    "ORD-10001,Jane Doe,jane@example.com,Canada,2025-03-04,2,19.99,Shipped",
    "ORD-10001,  jane doe,JANE@example.com,canada,2025/03/04,2,19.99,shipped",
  ]);
  assert.equal(r.rows[0].status, "accepted");
  assert.equal(r.rows[1].status, "duplicate");
  assert.equal(r.rows[1].duplicateOf, 2);
  assert.equal(r.summary.duplicates, 1);
});

test("conflicting duplicate keys send all versions to review", () => {
  const r = run([
    "ORD-10010,Emma Davis,emma@example.com,Canada,2025-03-11,2,45.00,Pending",
    "ORD-10010,Emma Davis,emma@example.com,Canada,2025-03-11,20,45.00,Pending",
  ]);
  assert.deepEqual(r.rows.map((x) => x.status), ["rejected", "rejected"]);
  assert.ok(r.rows.every((x) => x.errors.some((e) => e.rule === "duplicate_key_conflict")));
});

test("wrong field counts are rejected, extra columns pass through", () => {
  const r = V.processCSV(`${HEADER},notes\nORD-10001,Jane Doe,jane@example.com,Canada,2025-03-04,2,19.99,Shipped,vip\nORD-10002,Short Row`);
  assert.deepEqual(r.extraColumns, ["notes"]);
  assert.equal(r.rows[0].status, "accepted");
  assert.match(V.cleanedCSV(r).split("\n")[1], /,vip$/);
  assert.ok(r.rows[1].errors.some((e) => e.rule === "column_count"));
});

test("bundled sample produces the documented outcome", () => {
  const r = V.processCSV(V.SAMPLE_CSV);
  assert.deepEqual(
    { p: r.summary.processed, a: r.summary.accepted, r: r.summary.rejected, d: r.summary.duplicates, c: r.summary.corrected },
    { p: 28, a: 14, r: 13, d: 1, c: 5 });
  assert.equal(r.quality.score, 50);
  const total = r.summary.accepted + r.summary.rejected + r.summary.duplicates;
  assert.equal(total, r.summary.processed, "every row is accounted for");
});

test("schema inference picks sensible types", () => {
  const recs = V.parseCSV("id,email,signup,qty,amount,name\n1,a@b.com,2025-01-02,3,4.50,Al\n2,c@d.com,2025-01-03,5,1.25,Bo");
  const s = V.inferSchema(recs[0], recs.slice(1));
  assert.deepEqual(s.columns.map((c) => c.type), ["integer", "email", "date", "integer", "decimal", "string"]);
  assert.deepEqual(s.key, ["id"]);
});
