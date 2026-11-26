"""A/B testing statistics and SQL aggregation."""
import math

import pytest

from conftest import ab

# Reference values computed independently by hand / textbook formulas.
def test_ztest_against_hand_calculation():
    r = ab.two_proportion_ztest(10_000, 1_000, 10_000, 1_120)
    pooled = 2_120 / 20_000
    se = math.sqrt(pooled * (1 - pooled) * (2 / 10_000))
    assert r.pooled == pytest.approx(pooled)
    assert r.z == pytest.approx(0.012 / se, rel=1e-12)
    assert r.z == pytest.approx(2.7564146926, abs=1e-9)
    assert r.p_value == pytest.approx(0.005843885426, rel=1e-9)
    se_u = math.sqrt(0.1 * 0.9 / 10_000 + 0.112 * 0.888 / 10_000)
    assert (r.ci_low, r.ci_high) == pytest.approx((0.012 - 1.959963984540054 * se_u, 0.012 + 1.959963984540054 * se_u))
    assert r.rel_uplift == pytest.approx(0.12)
    assert r.significant


def test_textbook_sample_size():
    # Classic example: 10% → 12%, α = 0.05 two-sided, 80% power → 3,841 per group (Fleiss, no continuity correction)
    assert ab.sample_size_per_group(0.10, 0.02) == 3841
    assert ab.sample_size_per_group(0.10, 0.01) == 14751
    assert ab.achieved_power(0.10, 0.02, 3841, 3841) == pytest.approx(0.80, abs=1e-3)


def test_symmetry_and_degenerate_cases():
    a = ab.two_proportion_ztest(3000, 210, 3100, 260)
    b = ab.two_proportion_ztest(3100, 260, 3000, 210)
    assert a.z == pytest.approx(-b.z) and a.p_value == pytest.approx(b.p_value)
    assert ab.two_proportion_ztest(100, 10, 100, 10).p_value == 1.0
    zero = ab.two_proportion_ztest(100, 0, 100, 0)
    assert zero.p_value == 1.0 and zero.rel_uplift is None


@pytest.mark.parametrize("args,exc", [
    ((0, 0, 100, 10), ValueError), ((100, 101, 100, 10), ValueError), ((100, -1, 100, 10), ValueError),
    ((100, 10.5, 100, 10), TypeError), ((100, 10, 100, 10, 0.7), ValueError),
])
def test_invalid_inputs_raise(args, exc):
    with pytest.raises(exc):
        ab.two_proportion_ztest(*args)


@pytest.mark.parametrize("case,verdict", [
    ((25000, 2500, 25000, 2900), "Ship Variant B"),
    ((10000, 1000, 10000, 1120), "Lean towards shipping B"),
    ((200000, 20000, 200000, 20400), "Significant, but small"),
    ((12000, 1200, 12000, 1080), "Keep Control A"),
    ((400, 40, 400, 52), "Inconclusive — keep testing"),
    ((200000, 20000, 200000, 20050), "No meaningful lift detected"),
])
def test_recommendation_separates_statistical_and_practical_significance(case, verdict):
    assert ab.recommend(ab.two_proportion_ztest(*case), mde=0.01) == verdict


def test_srm_check():
    assert ab.srm_check(10_000, 10_000) == (0.0, 1.0)
    chi2, p = ab.srm_check(10_300, 9_700)
    assert chi2 == pytest.approx(18.0) and p < 0.001


@pytest.fixture(scope="module")
def logs():
    assignments, events = ab.generate_events(seed=2026)
    return assignments, events, ab.run_queries(ab.build_db(assignments, events))


def test_sql_conversion_matches_independent_pandas_logic(logs):
    import pandas as pd
    assignments, events, res = logs
    a = assignments.copy()
    a["assigned_at"] = pd.to_datetime(a["assigned_at"])
    contaminated = a.groupby("user_id")["variant"].nunique().loc[lambda s: s > 1].index
    first = a.sort_values("assigned_at").drop_duplicates("user_id")
    first = first[~first["user_id"].isin(contaminated)]
    e = events[events["event_name"] == "purchase"].copy()
    e["event_time"] = pd.to_datetime(e["event_time"])
    m = e.merge(first, on="user_id")
    in_window = m[(m["event_time"] >= m["assigned_at"]) & (m["event_time"] < m["assigned_at"] + pd.Timedelta(days=7))]
    conv = in_window.drop_duplicates("user_id").groupby("variant").size()
    vis = first.groupby("variant").size()
    sql = res["conversion_by_variant"].set_index("variant")
    assert sql["visitors"].to_dict() == vis.to_dict()
    assert sql["conversions"].to_dict() == conv.to_dict()


def test_sql_handles_data_problems(logs):
    assignments, events, res = logs
    n_users = assignments["user_id"].nunique()
    contaminated = (assignments.groupby("user_id")["variant"].nunique() > 1).sum()
    assert contaminated > 0
    assert res["conversion_by_variant"]["visitors"].sum() == n_users - contaminated
    dup_purchases = events[events["event_name"] == "purchase"].duplicated(["user_id", "event_time"]).sum()
    assert dup_purchases > 0  # the generator double-fires some events…
    funnel = res["funnel_by_variant"].set_index("variant")
    conv = res["conversion_by_variant"].set_index("variant")
    assert (funnel["purchase"] == conv["conversions"]).all()  # …but each converter counts once
    assert (funnel["checkout_view"] >= funnel["begin_checkout"]).all()
    assert (funnel["begin_checkout"] >= funnel["payment_info"]).all()
    assert (funnel["payment_info"] >= funnel["purchase"]).all()
    cum = res["daily_cumulative_conversion"]
    last = cum.groupby("variant").tail(1).set_index("variant")
    assert (last["cum_visitors"] == conv["visitors"]).all()
