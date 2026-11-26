"""Data quality engine (pandas reference implementation)."""
import pytest

from conftest import etl

HEADER = "order_id,customer_name,email,country,order_date,quantity,unit_price,status"
GOOD = "ORD-10001,Jane Doe,jane@example.com,Canada,2025-03-04,2,19.99,Shipped"


def run(*rows, **schema):
    return etl.process_csv("\n".join([HEADER, *rows]), etl.schema_with(**schema))


def rules(row):
    return sorted(e["rule"] for e in row.errors)


# --- Required scenarios ----------------------------------------------------
def test_empty_dataset():
    assert etl.process_csv("").fatal["rule"] == "empty_dataset"
    assert etl.process_csv("\n\n").fatal["rule"] == "empty_dataset"
    assert etl.process_csv(HEADER).fatal["rule"] == "empty_dataset"


def test_missing_required_columns():
    res = etl.process_csv("order_id,email\nORD-10001,a@b.com")
    assert res.fatal["rule"] == "missing_required_column"
    assert res.fatal["columns"] == ["customer_name", "country", "order_date", "quantity", "unit_price"]
    assert res.rows == []


def test_duplicate_records():
    res = run(GOOD, "ORD-10001,  jane doe ,JANE@example.com,canada,2025/03/04,2,19.99,shipped")
    assert [r.status for r in res.rows] == ["accepted", "duplicate"]
    assert res.rows[1].duplicate_of == 2
    assert res.summary["duplicates"] == 1


def test_conflicting_duplicate_keys_go_to_review():
    res = run(GOOD, GOOD.replace(",2,19.99", ",20,19.99"))
    assert [r.status for r in res.rows] == ["rejected", "rejected"]
    assert all("duplicate_key_conflict" in rules(r) for r in res.rows)


@pytest.mark.parametrize("email", ["marcus.lee@example", "a..b@example.com", "no-at-sign.com", "x@y..com", "sp ace@x.com"])
def test_invalid_email(email):
    res = run(GOOD.replace("jane@example.com", email))
    assert rules(res.rows[0]) == ["invalid_email"]


def test_negative_quantity():
    res = run(GOOD.replace(",2,19.99", ",-2,19.99"))
    assert rules(res.rows[0]) == ["out_of_range"]
    assert res.rows[0].status == "rejected"


def test_missing_required_values():
    res = run("ORD-10001,,jane@example.com,Canada,,2,19.99,Shipped")
    assert rules(res.rows[0]) == ["missing_value", "missing_value"]
    blank = run(",,,,,,,")
    assert len(blank.rows[0].errors) == 7  # every required column, optional status ignored


def test_correctly_formatted_records_pass_untouched():
    res = run(GOOD, "ORD-10002,Ana Silva,ana@example.com,Mexico,2025-03-05,1,5.00,")
    assert res.summary["accepted"] == 2 and res.summary["rejected"] == 0
    assert all(not r.corrections for r in res.rows)
    assert res.quality["score"] == 100.0


# --- Behaviour that protects data integrity -------------------------------
def test_corrections_are_logged_and_raw_preserved():
    res = run("ord-10001,  jane   DOE ,Jane@Example.COM,usa,2025/03/04,\"1,000\",$5.00,shipped")
    row = res.rows[0]
    assert row.status == "accepted"
    assert row.clean["customer_name"] == "Jane Doe" and row.raw["customer_name"] == "  jane   DOE "
    assert row.clean["country"] == "United States"
    assert row.clean["order_date"] == "2025-03-04"
    assert {c["column"] for c in row.corrections} == set(etl.SAMPLE_SCHEMA["columns"][i]["name"] for i in range(8))


def test_ambiguous_dates_rejected_unless_configured():
    row = "ORD-10001,Jane Doe,jane@example.com,Canada,03/07/2025,2,19.99,Shipped"
    assert rules(run(row).rows[0]) == ["ambiguous_date"]
    assert run(row, ambiguousDates="mdy").rows[0].clean["order_date"] == "2025-03-07"
    assert run(row, ambiguousDates="dmy").rows[0].clean["order_date"] == "2025-07-03"
    assert run(row.replace("03/07", "25/03")).rows[0].clean["order_date"] == "2025-03-25"


@pytest.mark.parametrize("value,rule", [("2025-02-30", "invalid_date"), ("yesterday", "invalid_date")])
def test_impossible_dates(value, rule):
    assert rules(run(GOOD.replace("2025-03-04", value)).rows[0]) == [rule]


def test_rejected_output_keeps_reasons_and_original_values():
    res = run(GOOD, "ORD-10002,Bo,bad,Germany,2025-03-05,two,1.00,Lost")
    rej = res.rejected()
    assert len(rej) == 1
    assert rej.iloc[0]["email"] == "bad"
    assert "email: Not a valid email address" in rej.iloc[0]["reasons"]
    assert len(res.cleaned()) == 1


def test_every_row_is_accounted_for():
    res = etl.process_file(etl.SAMPLE_PATH)
    S = res.summary
    assert (S["processed"], S["accepted"], S["rejected"], S["duplicates"], S["corrected"]) == (28, 14, 13, 1, 5)
    assert S["accepted"] + S["rejected"] + S["duplicates"] == S["processed"]
    assert len(res.cleaned()) + len(res.rejected()) == S["processed"]


def test_cli_writes_outputs_and_signals_fatal_errors(tmp_path):
    assert etl.main(["--sample", "--out-dir", str(tmp_path)]) == 0
    assert {p.name for p in tmp_path.iterdir()} == {"cleaned.csv", "rejected.csv", "error_report.csv", "summary.json"}
    bad = tmp_path / "bad.csv"
    bad.write_text("id,name\n1,x\n")
    assert etl.main([str(bad), "--out-dir", str(tmp_path / "o")]) == 2
