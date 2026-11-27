"""Supply chain project: reproducible data, data integrity, and SQL ↔ pandas agreement."""
import hashlib
import json

import numpy as np
import pandas as pd
import pytest

from conftest import ROOT, sc_gen, sc_sql

DATA = ROOT / "data"


@pytest.fixture(scope="module")
def df():
    return sc_gen.generate(seed=42, n_rows=10_000)


@pytest.fixture(scope="module")
def results():
    return sc_sql.run_all(sc_sql.build_database(DATA / "supply_chain_orders.csv"))


def test_generator_is_reproducible(df):
    again = sc_gen.generate(seed=42, n_rows=10_000)
    pd.testing.assert_frame_equal(df, again)
    other = sc_gen.generate(seed=7, n_rows=10_000)
    assert not df["order_value"].equals(other["order_value"])


def test_committed_dataset_matches_generator(tmp_path, df):
    """The CSV/JSON in data/ must be exactly what the script produces (no hand edits)."""
    kpis = sc_gen.write_outputs(df, tmp_path)
    committed = hashlib.sha256((DATA / "supply_chain_orders.csv").read_bytes()).hexdigest()
    assert kpis["csv_sha256"] == committed
    assert (tmp_path / "supply_chain_orders.json").read_bytes() == (DATA / "supply_chain_orders.json").read_bytes()


def test_schema_and_row_count(df):
    assert len(df) == 10_000
    assert list(df.columns) == sc_gen.COLUMNS
    assert df["order_id"].is_unique
    assert set(df["fulfillment_status"]) <= set(sc_gen.STATUSES)


def test_business_rules_hold(df):
    assert (df["quantity"] > 0).all()
    assert (df["unit_price"] > 0).all()
    assert np.allclose(df["order_value"], (df["quantity"] * df["unit_price"]).round(2), atol=0.005)
    assert (df["promised_delivery_date"] > df["order_date"]).all()
    delivered = df["fulfillment_status"] == "Delivered"
    assert df.loc[delivered, "actual_delivery_date"].notna().all()
    assert df.loc[~delivered, "actual_delivery_date"].isna().all()
    assert (df.loc[delivered, "actual_delivery_date"] > df.loc[delivered, "order_date"]).all()
    assert (df.loc[delivered, "actual_delivery_date"] <= pd.Timestamp(sc_gen.AS_OF)).all()
    wh_region = {w.name: w.region for w in sc_gen.WAREHOUSES}
    assert (df["warehouse"].map(wh_region) == df["region"]).all()


def test_sql_kpis_equal_pandas(results):
    ref = json.loads((DATA / "supply_chain_kpis.json").read_text())
    k = results["kpi_summary"].iloc[0]
    assert k.total_orders == ref["total_orders"]
    assert k.total_order_value == pytest.approx(ref["total_order_value"], abs=0.01)
    assert k.delivered_orders == ref["delivered_orders"]
    assert k.on_time_rate == pytest.approx(ref["on_time_rate"], abs=1e-4)
    assert k.avg_fulfillment_days == pytest.approx(ref["avg_fulfillment_days"], abs=0.01)


def test_sql_supplier_ranking_matches_pandas(results):
    ref = json.loads((DATA / "supply_chain_kpis.json").read_text())["supplier_ranking"]
    sql = results["supplier_ranking"]
    assert sql["supplier_name"].tolist() == [r["supplier"] for r in ref]
    assert sql["otd_rank"].tolist() == list(range(1, len(ref) + 1))
    assert sql["vs_supplier_avg"].sum() == pytest.approx(0, abs=1e-3)


def test_sql_month_over_month_matches_pandas(results):
    csv = pd.read_csv(DATA / "supply_chain_orders.csv")
    by_month = csv.groupby(csv["order_date"].str[:7]).size()
    mom = (by_month.pct_change() * 100).round(1)
    sql = results["monthly_trend_mom"].set_index("month")
    assert sql["orders"].tolist() == by_month.tolist()
    pd.testing.assert_series_equal(sql["orders_mom_pct"].iloc[1:], mom.iloc[1:], check_names=False, check_index=False)


def test_every_query_returns_rows(results):
    assert set(results) == {"kpi_summary", "supplier_ranking", "monthly_trend_mom", "low_stock_impact"}
    for name, frame in results.items():
        assert len(frame) > 0, name


def test_low_stock_finding_matches_pandas(results):
    """The headline finding, computed independently in pandas, must match the SQL."""
    csv = pd.read_csv(DATA / "supply_chain_orders.csv")
    csv["low"] = csv["inventory_level"] < csv["reorder_point"]
    d = csv[csv["fulfillment_status"] == "Delivered"].copy()
    d["late"] = d["actual_delivery_date"] > d["promised_delivery_date"]
    sql = results["low_stock_impact"].set_index("stock_position")
    assert sql.at["Low stock", "orders"] == int(csv["low"].sum())
    assert sql["orders"].sum() == 10_000
    assert sql.at["Low stock", "late_rate"] == pytest.approx(d.loc[d["low"], "late"].mean(), abs=1e-4)
    assert sql.at["Stock OK", "late_rate"] == pytest.approx(d.loc[~d["low"], "late"].mean(), abs=1e-4)
    assert sql.at["Low stock", "pct_of_late_orders"] == pytest.approx(100 * d.loc[d["late"], "low"].mean(), abs=0.1)
    assert sql["pct_of_late_orders"].sum() == pytest.approx(100, abs=0.2)
