"""The browser engine (validator.js) and the pandas engine must reach identical decisions."""
import json
import shutil
import subprocess

import pytest

from conftest import ROOT, etl

NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="Node.js not installed")

CASES = {
    "sample": (ROOT / "projects/data-quality/sample_data.csv").read_text(),
    "edge": "\n".join([
        "Order ID,Customer Name,EMAIL,country,order_date,quantity,unit_price,status,notes",
        'ORD-20001,"Smith, Ann",ann@x.io,MEX,14 Mar 2025,07,0.5,,"quoted, note"',
        "ORD-20002,O'neil-brown,o@x.io,u.s.,2024-02-29,1,1e3,pending,",
        "ORD-20003,Zoë,zoe@x.io,Canada,2023-02-29,1,.50,Shipped,",
        "ORD-20004,Short,row",
        "ORD-20003,Zoë,zoe@x.io,Canada,2023-02-29,1,.50,Shipped,",
    ]),
}

JS = """
import * as V from './projects/data-quality/validator.js';
const text = await new Promise(r => { let s=''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => r(s)); });
const res = V.processCSV(text, { ...V.SAMPLE_SCHEMA, ambiguousDates: process.argv[1] || 'reject' });
console.log(JSON.stringify({ fatal: res.fatal, summary: res.summary, quality: res.quality,
  rows: res.rows.map(r => ({ line: r.line, status: r.status, clean: r.clean, errors: r.errors.map(e => [e.column, e.rule]).sort(),
                              corrections: r.corrections.map(c => [c.column, c.from, c.to, c.rule]) })) }));
"""


def run_js(text: str, ambiguous: str = "reject") -> dict:
    out = subprocess.run([NODE, "--input-type=module", "-e", JS, ambiguous], input=text, capture_output=True,
                         text=True, cwd=ROOT, check=True)
    return json.loads(out.stdout)


@pytest.mark.parametrize("name", list(CASES))
@pytest.mark.parametrize("ambiguous", ["reject", "dmy"])
def test_js_and_python_agree(name, ambiguous):
    text = CASES[name]
    js = run_js(text, ambiguous)
    py = etl.process_csv(text, etl.schema_with(ambiguousDates=ambiguous))
    assert js["fatal"] == py.fatal
    assert js["summary"] == py.summary
    for k in ("completeness", "validity", "uniqueness"):
        assert js["quality"][k] == pytest.approx(py.quality[k], abs=1e-12)
    assert js["quality"]["score"] == py.quality["score"]
    assert len(js["rows"]) == len(py.rows)
    for j, p in zip(js["rows"], py.rows):
        assert j["line"] == p.line
        assert j["status"] == p.status, f"line {p.line}"
        assert j["clean"] == p.clean, f"line {p.line}"
        assert j["errors"] == sorted([e["column"], e["rule"]] for e in p.errors), f"line {p.line}"
        assert j["corrections"] == [[c["column"], c["from"], c["to"], c["rule"]] for c in p.corrections], f"line {p.line}"


def test_fatal_errors_agree():
    for text in ["", "a,b\n1,2"]:
        assert run_js(text)["fatal"] == etl.process_csv(text).fatal
