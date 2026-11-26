"""Load project modules by path so their generic file names never collide."""
import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name: str, rel: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod  # needed for dataclasses
    spec.loader.exec_module(mod)
    return mod


sc_gen = load("sc_generate_data", "projects/supply-chain/generate_data.py")
sc_sql = load("sc_run_analysis", "projects/supply-chain/run_analysis.py")
etl = load("dq_etl_engine", "projects/data-quality/etl_engine.py")
ab = load("ab_analysis", "projects/ab-testing/analysis.py")
