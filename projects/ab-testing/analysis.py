"""
A/B Testing & Product Analytics Lab — Python reference implementation.

1. Simulates raw experiment logs for a fictional checkout redesign
   (assignments + funnel events, including realistic data problems:
   users exposed to both variants, purchases outside the attribution window,
   double-fired purchase events).
2. Aggregates them with SQL (analysis.sql, SQLite).
3. Runs a two-proportion z-test, confidence interval, power analysis and
   sample-ratio-mismatch check, and prints a recommendation.

Statistics use only the standard library (statistics.NormalDist), so results
are reproducible anywhere Python runs.

    python projects/ab-testing/analysis.py                  # simulate + analyse
    python projects/ab-testing/analysis.py --visitors-a 10000 --conversions-a 1000 \
                                           --visitors-b 10000 --conversions-b 1120
"""

from __future__ import annotations

import argparse
import math
import re
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from statistics import NormalDist

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
SQL_PATH = HERE / "analysis.sql"
N = NormalDist()


# ---------------------------------------------------------------------------
# Statistics
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class TestResult:
    p_a: float
    p_b: float
    diff: float
    rel_uplift: float | None
    pooled: float
    se_pooled: float
    se_unpooled: float
    z: float
    p_value: float
    ci_low: float
    ci_high: float
    confidence: float
    significant: bool


def validate_inputs(n_a: int, x_a: int, n_b: int, x_b: int, alpha: float = 0.05) -> None:
    for name, v in {"n_a": n_a, "x_a": x_a, "n_b": n_b, "x_b": x_b}.items():
        if not isinstance(v, (int, np.integer)) or isinstance(v, bool):
            raise TypeError(f"{name} must be an integer")
        if v < 0:
            raise ValueError(f"{name} cannot be negative")
    if n_a == 0 or n_b == 0:
        raise ValueError("each group needs at least one visitor")
    if x_a > n_a or x_b > n_b:
        raise ValueError("conversions cannot exceed visitors")
    if not 0 < alpha < 0.5:
        raise ValueError("alpha must be between 0 and 0.5")


def two_proportion_ztest(n_a: int, x_a: int, n_b: int, x_b: int, alpha: float = 0.05) -> TestResult:
    """Two-sided z-test of H0: p_a == p_b (pooled SE) + Wald CI for p_b - p_a (unpooled SE)."""
    validate_inputs(n_a, x_a, n_b, x_b, alpha)
    p_a, p_b = x_a / n_a, x_b / n_b
    diff = p_b - p_a
    pooled = (x_a + x_b) / (n_a + n_b)
    se_pooled = math.sqrt(pooled * (1 - pooled) * (1 / n_a + 1 / n_b))
    se_unpooled = math.sqrt(p_a * (1 - p_a) / n_a + p_b * (1 - p_b) / n_b)
    if se_pooled == 0:
        z, p_value = 0.0, 1.0
    else:
        z = diff / se_pooled
        p_value = min(1.0, 2 * N.cdf(-abs(z)))
    z_crit = N.inv_cdf(1 - alpha / 2)
    return TestResult(
        p_a=p_a, p_b=p_b, diff=diff, rel_uplift=diff / p_a if p_a > 0 else None,
        pooled=pooled, se_pooled=se_pooled, se_unpooled=se_unpooled, z=z, p_value=p_value,
        ci_low=diff - z_crit * se_unpooled, ci_high=diff + z_crit * se_unpooled,
        confidence=1 - alpha, significant=p_value < alpha,
    )


def sample_size_per_group(baseline: float, mde: float, alpha: float = 0.05, power: float = 0.8) -> int | None:
    """Visitors per group needed to detect an absolute lift `mde` (two-sided test)."""
    p1, p2 = baseline, baseline + mde
    if not (0 < p1 < 1 and 0 < p2 < 1) or mde == 0:
        return None
    p_bar = (p1 + p2) / 2
    za, zb = N.inv_cdf(1 - alpha / 2), N.inv_cdf(power)
    num = za * math.sqrt(2 * p_bar * (1 - p_bar)) + zb * math.sqrt(p1 * (1 - p1) + p2 * (1 - p2))
    return math.ceil(num ** 2 / mde ** 2)


def achieved_power(baseline: float, mde: float, n_a: int, n_b: int, alpha: float = 0.05) -> float | None:
    p1 = baseline
    p2 = min(0.999999, max(1e-6, baseline + mde))
    p_bar = (p1 * n_a + p2 * n_b) / (n_a + n_b)
    se0 = math.sqrt(p_bar * (1 - p_bar) * (1 / n_a + 1 / n_b))
    se1 = math.sqrt(p1 * (1 - p1) / n_a + p2 * (1 - p2) / n_b)
    if se1 == 0:
        return None
    za = N.inv_cdf(1 - alpha / 2)
    return N.cdf((abs(mde) - za * se0) / se1) + N.cdf((-abs(mde) - za * se0) / se1)


def srm_check(n_a: int, n_b: int, expected_share_a: float = 0.5) -> tuple[float, float]:
    """Chi-square (1 df) goodness-of-fit against the planned split → (chi2, p_value)."""
    n = n_a + n_b
    e_a = n * expected_share_a
    e_b = n - e_a
    chi2 = (n_a - e_a) ** 2 / e_a + (n_b - e_b) ** 2 / e_b
    return chi2, 2 * N.cdf(-math.sqrt(chi2))


def recommend(res: TestResult, mde: float) -> str:
    """Verdict label — same decision rules as recommend() in stats.js."""
    if res.significant and res.diff > 0:
        if res.ci_low >= mde:
            return "Ship Variant B"
        if res.diff >= mde:
            return "Lean towards shipping B"
        return "Significant, but small"
    if res.significant and res.diff < 0:
        return "Keep Control A"
    if res.ci_low > -mde and res.ci_high < mde:
        return "No meaningful lift detected"
    return "Inconclusive — keep testing"


# ---------------------------------------------------------------------------
# Synthetic raw event logs
# ---------------------------------------------------------------------------
def generate_events(seed: int = 2026, n_users: int = 20_000,
                    p_purchase: tuple[float, float] = (0.100, 0.112)) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Return (assignments, events) DataFrames for experiment 'checkout_redesign'."""
    rng = np.random.default_rng(seed)
    start = datetime(2026, 9, 1)
    variants = np.where(rng.random(n_users) < 0.5, "A", "B")
    assigned = [start + timedelta(minutes=int(m)) for m in rng.integers(0, 14 * 24 * 60, n_users)]
    users = [f"u{100000 + i}" for i in range(n_users)]

    assign_rows = [(u, "checkout_redesign", v, t.strftime("%Y-%m-%d %H:%M:%S")) for u, v, t in zip(users, variants, assigned)]
    # ~0.3% of users get re-bucketed into the other variant later (e.g. cookie reset) → contamination
    for i in rng.choice(n_users, size=int(n_users * 0.003), replace=False):
        other = "B" if variants[i] == "A" else "A"
        assign_rows.append((users[i], "checkout_redesign", other,
                            (assigned[i] + timedelta(days=int(rng.integers(1, 5)))).strftime("%Y-%m-%d %H:%M:%S")))
    assignments = pd.DataFrame(assign_rows, columns=["user_id", "experiment_id", "variant", "assigned_at"])

    events = []
    for u, v, t in zip(users, variants, assigned):
        b = 1 if v == "B" else 0
        events.append((u, "checkout_view", t, None))
        # funnel: P(purchase) = p_begin * p_pay * p_buy
        p_begin = 0.58 + 0.02 * b
        p_pay = 0.42
        p_buy = p_purchase[b] / (p_begin * p_pay)
        if rng.random() >= p_begin:
            continue
        t1 = t + timedelta(minutes=int(rng.integers(1, 30)))
        events.append((u, "begin_checkout", t1, None))
        if rng.random() >= p_pay:
            continue
        t2 = t1 + timedelta(minutes=int(rng.integers(1, 20)))
        events.append((u, "payment_info", t2, None))
        if rng.random() >= p_buy:
            continue
        # 4% of purchases happen after the 7-day attribution window
        late = rng.random() < 0.04
        t3 = t2 + (timedelta(days=int(rng.integers(8, 15))) if late else timedelta(minutes=int(rng.integers(1, 60 * 24 * 5))))
        revenue = round(float(rng.lognormal(4.3, 0.5)), 2)
        events.append((u, "purchase", t3, revenue))
        if rng.random() < 0.02:  # double-fired tracking event
            events.append((u, "purchase", t3, revenue))
    ev = pd.DataFrame(events, columns=["user_id", "event_name", "event_time", "revenue"])
    ev["event_time"] = pd.to_datetime(ev["event_time"]).dt.strftime("%Y-%m-%d %H:%M:%S")
    ev.insert(0, "event_id", range(1, len(ev) + 1))
    return assignments, ev


def build_db(assignments: pd.DataFrame, events: pd.DataFrame) -> sqlite3.Connection:
    con = sqlite3.connect(":memory:")
    assignments.to_sql("assignments", con, index=False)
    events.to_sql("events", con, index=False)
    con.execute("CREATE INDEX ix_ev_user ON events(user_id, event_name)")
    con.execute("CREATE INDEX ix_as_user ON assignments(user_id)")
    return con


def load_queries() -> dict[str, str]:
    parts = re.split(r"^-- name:\s*(\w+)\s*$", SQL_PATH.read_text(), flags=re.M)
    return {parts[i]: parts[i + 1].strip() for i in range(1, len(parts), 2)}


def run_queries(con: sqlite3.Connection) -> dict[str, pd.DataFrame]:
    return {k: pd.read_sql_query(q, con) for k, q in load_queries().items()}


def report(n_a: int, x_a: int, n_b: int, x_b: int, alpha: float, mde: float, power: float) -> str:
    r = two_proportion_ztest(n_a, x_a, n_b, x_b, alpha)
    need = sample_size_per_group(r.p_a, mde, alpha, power)
    pw = achieved_power(r.p_a, mde, n_a, n_b, alpha)
    chi2, srm_p = srm_check(n_a, n_b)
    lines = [
        f"Control A : {x_a:,}/{n_a:,} = {r.p_a:.4%}",
        f"Variant B : {x_b:,}/{n_b:,} = {r.p_b:.4%}",
        f"Difference: {r.diff * 100:+.3f} pp (relative {r.rel_uplift:+.2%})" if r.rel_uplift is not None else f"Difference: {r.diff * 100:+.3f} pp",
        f"z = {r.z:.4f}, two-sided p = {r.p_value:.6f}",
        f"{r.confidence:.0%} CI for difference: [{r.ci_low * 100:+.3f}, {r.ci_high * 100:+.3f}] pp",
        f"Required n/group for {mde * 100:.2f} pp at {power:.0%} power: {need:,}" if need else "Required n: n/a",
        f"Achieved power for that effect: {pw:.1%}" if pw is not None else "",
        f"SRM check: chi2 = {chi2:.2f}, p = {srm_p:.4f}{'  ⚠ possible mismatch' if srm_p < 0.01 else ''}",
        f"Decision: {recommend(r, mde)}",
    ]
    return "\n".join(l for l in lines if l)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--visitors-a", type=int); ap.add_argument("--conversions-a", type=int)
    ap.add_argument("--visitors-b", type=int); ap.add_argument("--conversions-b", type=int)
    ap.add_argument("--alpha", type=float, default=0.05)
    ap.add_argument("--mde", type=float, default=0.01, help="absolute minimum detectable effect, e.g. 0.01 = 1 pp")
    ap.add_argument("--power", type=float, default=0.8)
    ap.add_argument("--seed", type=int, default=2026)
    a = ap.parse_args()

    if a.visitors_a is not None:
        print(report(a.visitors_a, a.conversions_a, a.visitors_b, a.conversions_b, a.alpha, a.mde, a.power))
        return

    assignments, events = generate_events(a.seed)
    con = build_db(assignments, events)
    results = run_queries(con)
    with pd.option_context("display.width", 140, "display.max_columns", 12):
        for name in ("assignment_counts", "conversion_by_variant", "funnel_by_variant", "revenue_guardrail"):
            print(f"── {name}\n{results[name].to_string(index=False)}\n")
    conv = results["conversion_by_variant"].set_index("variant")
    print("── statistical test (from SQL aggregates)")
    print(report(int(conv.at["A", "visitors"]), int(conv.at["A", "conversions"]),
                 int(conv.at["B", "visitors"]), int(conv.at["B", "conversions"]), a.alpha, a.mde, a.power))


if __name__ == "__main__":
    main()
