"""
Reproducible synthetic supply chain dataset generator.

Creates 10,000 simulated sales orders for a fictional industrial distributor
with eight distribution centres across Canada and the US. All entities
(suppliers, warehouses, products) are fictional. No real company data is used.

Outputs (default to <repo>/data/):
    supply_chain_orders.csv    flat order-level table (human / SQL friendly)
    supply_chain_orders.json   compact, dictionary-encoded columns for the browser
    supply_chain_kpis.json     reference KPIs computed in pandas (used by parity tests)

Usage:
    python projects/supply-chain/generate_data.py            # seed 42, 10,000 rows
    python projects/supply-chain/generate_data.py --seed 7 --rows 5000 --out /tmp/sc

The generator embeds a handful of realistic patterns (so the analysis has
something to find) but the dashboard and SQL derive every insight from the
data itself rather than from these parameters.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "data"

START = date(2024, 11, 1)
END = date(2026, 10, 31)
AS_OF = date(2026, 11, 7)  # snapshot date: orders not yet delivered by this date are open

COLUMNS = [
    "order_id", "order_date", "region", "warehouse", "supplier", "product_category",
    "quantity", "unit_price", "order_value", "promised_delivery_date",
    "actual_delivery_date", "fulfillment_status", "inventory_level", "reorder_point",
]
STATUSES = ["Delivered", "In Transit", "Backordered", "Cancelled"]


@dataclass(frozen=True)
class Warehouse:
    code: str
    name: str
    region: str
    weight: float        # share of order volume
    reliability: float   # multiplier on on-time probability
    growth: float        # annual volume growth


WAREHOUSES = [
    Warehouse("TOR-01", "Toronto DC", "Central Canada", 0.19, 1.00, 0.10),
    Warehouse("MTL-01", "Montreal DC", "Central Canada", 0.12, 0.98, 0.06),
    Warehouse("CGY-01", "Calgary DC", "Western Canada", 0.09, 0.99, 0.08),
    Warehouse("VAN-01", "Vancouver DC", "Western Canada", 0.10, 0.97, 0.07),
    Warehouse("NWK-01", "Newark DC", "US Northeast", 0.16, 0.98, 0.09),
    Warehouse("CHI-01", "Chicago DC", "US Midwest", 0.15, 0.99, 0.05),
    Warehouse("ATL-01", "Atlanta DC", "US South", 0.09, 0.97, 0.22),
    Warehouse("DAL-01", "Dallas DC", "US South", 0.10, 0.90, 0.25),
]

# Supplier base on-time reliability and average delay when late (days)
SUPPLIERS = {
    "Apex Components":      (0.94, 2.5),
    "Borealis Polymers":    (0.91, 3.0),
    "Cobalt Hydraulics":    (0.87, 4.0),
    "Keystone Fasteners":   (0.95, 2.0),
    "Meridian Electronics": (0.79, 5.5),
    "Ridgeline Industrial": (0.89, 3.5),
    "Summit Packaging":     (0.93, 2.0),
    "Vertex Plastics":      (0.92, 2.5),
}

# category: (weight, suppliers, qty lognormal mu/sigma, price lognormal mu/sigma, promised lead days, reorder point)
CATEGORIES = {
    "Electrical":    (0.17, ["Meridian Electronics", "Apex Components"], (3.2, 0.7), (4.2, 0.5), 7, 140),
    "Hydraulics":    (0.13, ["Cobalt Hydraulics", "Ridgeline Industrial"], (2.3, 0.6), (5.6, 0.45), 10, 45),
    "Fasteners":     (0.16, ["Keystone Fasteners", "Apex Components"], (5.2, 0.8), (0.9, 0.4), 5, 900),
    "Packaging":     (0.14, ["Summit Packaging", "Vertex Plastics"], (4.6, 0.6), (1.6, 0.35), 5, 500),
    "Raw Materials": (0.15, ["Borealis Polymers", "Vertex Plastics", "Ridgeline Industrial"], (4.0, 0.7), (2.6, 0.5), 9, 300),
    "Spare Parts":   (0.15, ["Apex Components", "Meridian Electronics", "Cobalt Hydraulics", "Keystone Fasteners"], (2.0, 0.7), (4.8, 0.6), 6, 40),
    "Tooling":       (0.10, ["Ridgeline Industrial", "Keystone Fasteners"], (1.6, 0.6), (5.9, 0.5), 12, 20),
}

# Month-of-year seasonality (index 1..12): Q3/Q4 build season, summer and December dips
SEASONALITY = {1: 0.92, 2: 0.95, 3: 1.02, 4: 1.0, 5: 1.0, 6: 0.96, 7: 0.86, 8: 0.94, 9: 1.1, 10: 1.16, 11: 1.12, 12: 0.85}


def _order_dates(rng: np.random.Generator, n: int, wh_idx: np.ndarray) -> np.ndarray:
    """Sample order dates with seasonality plus per-warehouse growth trend."""
    days = np.array([START + timedelta(d) for d in range((END - START).days + 1)])
    t_years = np.array([(d - START).days / 365.25 for d in days])
    season = np.array([SEASONALITY[d.month] for d in days])
    weekday = np.array([0.35 if d.weekday() >= 5 else 1.0 for d in days])
    out = np.empty(n, dtype=object)
    for w_i, wh in enumerate(WAREHOUSES):
        mask = wh_idx == w_i
        k = int(mask.sum())
        weights = season * weekday * (1 + wh.growth) ** t_years
        weights = weights / weights.sum()
        out[mask] = rng.choice(days, size=k, p=weights)
    return out


def generate(seed: int = 42, n_rows: int = 10_000) -> pd.DataFrame:
    rng = np.random.default_rng(seed)

    wh_w = np.array([w.weight for w in WAREHOUSES]); wh_w /= wh_w.sum()
    wh_idx = rng.choice(len(WAREHOUSES), size=n_rows, p=wh_w)
    order_dates = _order_dates(rng, n_rows, wh_idx)

    cat_names = list(CATEGORIES)
    cat_w = np.array([CATEGORIES[c][0] for c in cat_names]); cat_w /= cat_w.sum()
    cat_idx = rng.choice(len(cat_names), size=n_rows, p=cat_w)

    rows = []
    for i in range(n_rows):
        wh = WAREHOUSES[wh_idx[i]]
        cat = cat_names[cat_idx[i]]
        _, suppliers, (q_mu, q_sd), (p_mu, p_sd), lead, reorder = CATEGORIES[cat]
        supplier = suppliers[rng.integers(len(suppliers))]
        s_rel, s_delay = SUPPLIERS[supplier]
        od: date = order_dates[i]

        quantity = max(1, int(round(rng.lognormal(q_mu, q_sd))))
        unit_price = round(float(rng.lognormal(p_mu, p_sd)), 2)
        order_value = round(quantity * unit_price, 2)

        # Inventory on hand for this category at the DC when the order arrived.
        # Gamma-distributed around ~2.4x reorder point; tighter in peak months.
        peak = od.month in (9, 10, 11)
        inv_mean = reorder * (2.0 if peak else 2.5)
        inventory_level = int(rng.gamma(shape=1.8, scale=inv_mean / 1.8))

        if inventory_level < quantity:
            inv_factor, shortage = 0.55, True
        elif inventory_level < reorder:
            inv_factor, shortage = 0.86, False
        else:
            inv_factor, shortage = 1.0, False

        promised = od + timedelta(days=int(lead + rng.integers(0, 3)))
        season_factor = 0.95 if od.month in (10, 11) else 1.0
        p_on_time = min(0.995, s_rel * wh.reliability * inv_factor * season_factor)

        if rng.random() < p_on_time:
            # on time or early: arrives 0-2 days before the promise (never before order date + 1)
            early = int(rng.integers(0, 3))
            actual = max(od + timedelta(days=1), promised - timedelta(days=early))
        else:
            delay = 1 + int(rng.geometric(1 / s_delay))
            if shortage:
                delay += int(rng.integers(7, 29))  # waiting on replenishment
            actual = promised + timedelta(days=delay)

        cancel_p = 0.06 if shortage else 0.02
        if rng.random() < cancel_p:
            status, actual_out = "Cancelled", None
        elif actual > AS_OF:
            status = "Backordered" if shortage else "In Transit"
            actual_out = None
        else:
            status, actual_out = "Delivered", actual

        rows.append({
            "order_id": f"SO-{100001 + i}",
            "order_date": od,
            "region": wh.region,
            "warehouse": wh.name,
            "supplier": supplier,
            "product_category": cat,
            "quantity": quantity,
            "unit_price": unit_price,
            "order_value": order_value,
            "promised_delivery_date": promised,
            "actual_delivery_date": actual_out,
            "fulfillment_status": status,
            "inventory_level": inventory_level,
            "reorder_point": reorder,
        })

    df = pd.DataFrame(rows, columns=COLUMNS)
    # Order IDs follow order-date sequence like a real ERP would issue them.
    df = df.sort_values(["order_date", "warehouse", "order_value"], kind="stable").reset_index(drop=True)
    df["order_id"] = [f"SO-{100001 + i}" for i in range(len(df))]
    for c in ("order_date", "promised_delivery_date", "actual_delivery_date"):
        df[c] = pd.to_datetime(df[c])
    return df


# ---------------------------------------------------------------------------
# KPI definitions (identical in SQL, Python and JavaScript — see README)
# ---------------------------------------------------------------------------
def inventory_risk(df: pd.DataFrame) -> pd.Series:
    return np.select(
        [df["inventory_level"] < df["quantity"], df["inventory_level"] < df["reorder_point"]],
        ["Critical", "Low"], default="Healthy",
    )


def compute_kpis(df: pd.DataFrame) -> dict:
    delivered = df[df["fulfillment_status"] == "Delivered"]
    on_time = (delivered["actual_delivery_date"] <= delivered["promised_delivery_date"])
    fulfil_days = (delivered["actual_delivery_date"] - delivered["order_date"]).dt.days
    risk = pd.Series(inventory_risk(df), index=df.index)
    by_supplier = (
        delivered.assign(on_time=on_time.values)
        .groupby("supplier")["on_time"].agg(["count", "mean"]).sort_values("mean", ascending=False)
    )
    return {
        "total_orders": int(len(df)),
        "total_order_value": round(float(df.loc[df["fulfillment_status"] != "Cancelled", "order_value"].sum()), 2),
        "delivered_orders": int(len(delivered)),
        "on_time_rate": round(float(on_time.mean()), 6),
        "late_rate": round(float(1 - on_time.mean()), 6),
        "avg_fulfillment_days": round(float(fulfil_days.mean()), 6),
        "status_counts": {s: int((df["fulfillment_status"] == s).sum()) for s in STATUSES},
        "inventory_risk_counts": {k: int((risk == k).sum()) for k in ("Critical", "Low", "Healthy")},
        "supplier_ranking": [
            {"supplier": s, "delivered": int(r["count"]), "on_time_rate": round(float(r["mean"]), 6)}
            for s, r in by_supplier.iterrows()
        ],
    }


def to_compact_json(df: pd.DataFrame) -> dict:
    """Dictionary-encode categoricals and store dates as day offsets (~4x smaller than row JSON)."""
    base = pd.Timestamp(START)
    dicts, cols = {}, {}
    for c in ("region", "warehouse", "supplier", "product_category", "fulfillment_status"):
        values = sorted(df[c].unique().tolist()) if c != "fulfillment_status" else STATUSES
        dicts[c] = values
        lookup = {v: i for i, v in enumerate(values)}
        cols[c] = [lookup[v] for v in df[c]]
    for c in ("order_date", "promised_delivery_date", "actual_delivery_date"):
        s = df[c]
        cols[c] = [(-1 if pd.isna(v) else int((v - base).days)) for v in s]
    cols["quantity"] = df["quantity"].astype(int).tolist()
    cols["unit_price"] = df["unit_price"].round(2).tolist()
    cols["order_value"] = df["order_value"].round(2).tolist()
    cols["inventory_level"] = df["inventory_level"].astype(int).tolist()
    cols["reorder_point"] = df["reorder_point"].astype(int).tolist()
    # region of each warehouse (for dependent filters)
    wh_region = {w.name: w.region for w in WAREHOUSES}
    return {
        "meta": {
            "description": "Synthetic supply chain orders — fictional entities, generated by generate_data.py",
            "rows": int(len(df)),
            "first_order_id": 100001,
            "date_base": START.isoformat(),
            "as_of": AS_OF.isoformat(),
            "missing_date": -1,
            "warehouse_region": wh_region,
            "columns": COLUMNS,
        },
        "dicts": dicts,
        "cols": cols,
    }


def write_outputs(df: pd.DataFrame, out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    csv_df = df.copy()
    for c in ("order_date", "promised_delivery_date", "actual_delivery_date"):
        csv_df[c] = csv_df[c].dt.strftime("%Y-%m-%d")
    csv_path = out / "supply_chain_orders.csv"
    csv_df.to_csv(csv_path, index=False, lineterminator="\n", float_format="%.2f")
    (out / "supply_chain_orders.json").write_text(json.dumps(to_compact_json(df), separators=(",", ":")))
    kpis = compute_kpis(df)
    kpis["csv_sha256"] = hashlib.sha256(csv_path.read_bytes()).hexdigest()
    (out / "supply_chain_kpis.json").write_text(json.dumps(kpis, indent=2) + "\n")
    return kpis


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--rows", type=int, default=10_000)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()
    df = generate(args.seed, args.rows)
    kpis = write_outputs(df, args.out)
    print(f"Wrote {kpis['total_orders']:,} orders to {args.out}")
    print(f"  on-time rate {kpis['on_time_rate']:.1%} | avg fulfillment {kpis['avg_fulfillment_days']:.2f} days")
    print(f"  csv sha256 {kpis['csv_sha256'][:16]}…")


if __name__ == "__main__":
    main()
