// Statistical core: JS results must match Python's statistics.NormalDist reference values.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as S from "../../projects/ab-testing/stats.js";

const close = (a, b, rel = 1e-6, abs = 1e-9) =>
  assert.ok(Math.abs(a - b) <= Math.max(abs, rel * Math.abs(b)), `${a} ≉ ${b}`);

// Generated with projects/ab-testing/analysis.py (Python stdlib NormalDist).
const REFERENCE = [
  { c: [10000, 1000, 10000, 1120, 0.05], z: 2.7564146926, p: 0.005843885426, lo: 0.0034689542, hi: 0.0205310458, verdict: "Lean towards shipping B" },
  { c: [25000, 2500, 25000, 2900, 0.05], z: 5.7634255071, p: 8.242364236e-9, lo: 0.0105606991, hi: 0.0214393009, verdict: "Ship Variant B" },
  { c: [400, 40, 400, 52, 0.05], z: 1.3298899285, p: 0.1835545403, lo: -0.0141644735, hi: 0.0741644735, verdict: "Inconclusive — keep testing" },
  { c: [200000, 20000, 200000, 20400, 0.05], z: 2.0988889586, p: 0.0358266904, lo: 0.0001323898, hi: 0.0038676102, verdict: "Significant, but small" },
  { c: [12000, 1200, 12000, 1080, 0.05], z: -2.6417367202, p: 0.008248214512, lo: -0.0174181465, hi: -0.0025818535, verdict: "Keep Control A" },
  { c: [1000, 50, 1200, 90, 0.01], z: 2.391907299, p: 0.01676107519, lo: -0.0014336442, hi: 0.0514336442, verdict: "Inconclusive — keep testing" },
  { c: [5000, 300, 4800, 310, 0.1], z: 0.938809399, p: 0.3478286123, lo: -0.0034522272, hi: 0.0126188939, verdict: "Inconclusive — keep testing" },
];

test("normal distribution matches Python NormalDist", () => {
  close(S.normInv(0.975), 1.9599639845400536, 1e-13);
  close(S.normInv(0.995), 2.5758293035489, 1e-13);
  close(S.normInv(0.8), 0.8416212335729144, 1e-13);
  close(S.normInv(0.001), -3.090232306167813, 1e-13);
  close(S.normCdf(1), 0.8413447460685429, 1e-13);
  close(S.normCdf(-3.5), 0.0002326290790355401, 1e-12);
  close(S.erfc(5), 1.5374597944280349e-12, 1e-12); // tail accuracy (math.erfc)
  close(S.normCdf(0), 0.5, 1e-9);
  assert.equal(S.normInv(0), -Infinity);
  assert.equal(S.normInv(1), Infinity);
  assert.ok(Number.isNaN(S.normInv(1.5)));
});

test("two-proportion z-test reproduces reference results", () => {
  for (const r of REFERENCE) {
    const [nA, xA, nB, xB, alpha] = r.c;
    const out = S.twoProportionTest({ nA, xA, nB, xB, alpha });
    close(out.z, r.z, 1e-8);
    close(out.pValue, r.p, 1e-9);
    close(out.ci[0], r.lo, 1e-7, 1e-10);
    close(out.ci[1], r.hi, 1e-7, 1e-10);
    assert.equal(out.significant, r.p < alpha);
    assert.equal(S.recommend({ nA, xA, nB, xB, alpha, mde: 0.01, power: 0.8 }, out).verdict, r.verdict);
  }
});

test("CI contains the point estimate and widens with confidence", () => {
  const base = { nA: 5000, xA: 400, nB: 5000, xB: 460 };
  const c95 = S.twoProportionTest({ ...base, alpha: 0.05 });
  const c99 = S.twoProportionTest({ ...base, alpha: 0.01 });
  assert.ok(c95.ci[0] < c95.diff && c95.diff < c95.ci[1]);
  assert.ok(c99.ci[1] - c99.ci[0] > c95.ci[1] - c95.ci[0]);
});

test("test is symmetric: swapping groups flips z and keeps p", () => {
  const a = S.twoProportionTest({ nA: 3000, xA: 210, nB: 3100, xB: 260, alpha: 0.05 });
  const b = S.twoProportionTest({ nA: 3100, xA: 260, nB: 3000, xB: 210, alpha: 0.05 });
  close(a.z, -b.z, 1e-12);
  close(a.pValue, b.pValue, 1e-12);
});

test("identical and degenerate groups give p = 1, not NaN", () => {
  assert.equal(S.twoProportionTest({ nA: 100, xA: 10, nB: 100, xB: 10 }).pValue, 1);
  const zero = S.twoProportionTest({ nA: 100, xA: 0, nB: 100, xB: 0 });
  assert.equal(zero.pValue, 1);
  assert.equal(zero.relUplift, null);
  assert.equal(S.twoProportionTest({ nA: 50, xA: 50, nB: 50, xB: 50 }).pValue, 1);
});

test("sample size matches the classic Fleiss formula values", () => {
  assert.equal(S.sampleSizePerGroup({ baseline: 0.1, mde: 0.02 }), 3841); // textbook 10% → 12%
  assert.equal(S.sampleSizePerGroup({ baseline: 0.1, mde: 0.01 }), 14751);
  assert.equal(S.sampleSizePerGroup({ baseline: 0.05, mde: 0.01, alpha: 0.01, power: 0.9 }), 15465);
  assert.equal(S.sampleSizePerGroup({ baseline: 0.3, mde: -0.03 }), 3554);
  assert.equal(S.sampleSizePerGroup({ baseline: 0.99, mde: 0.02 }), null); // p2 > 1
});

test("achieved power at the required n equals the target power", () => {
  close(S.achievedPower({ baseline: 0.1, mde: 0.02, nA: 3841, nB: 3841 }), 0.8000165286163744, 1e-12);
  close(S.achievedPower({ baseline: 0.1, mde: 0.01, nA: 10000, nB: 10000 }), 0.6356078962785996, 1e-12);
});

test("sample ratio mismatch detection", () => {
  assert.equal(S.srmCheck(10000, 10000).mismatch, false);
  const srm = S.srmCheck(10300, 9700);
  close(srm.chi2, 18, 1e-12);
  close(srm.pValue, 2.2090496998639075e-5, 1e-11);
  assert.equal(srm.mismatch, true);
});

test("input validation catches every invalid case", () => {
  const ok = { nA: 100, xA: 10, nB: 100, xB: 12, alpha: 0.05, mde: 0.01, power: 0.8 };
  assert.equal(S.validateInputs(ok).valid, true);
  const bad = (patch, field) => {
    const v = S.validateInputs({ ...ok, ...patch });
    assert.equal(v.valid, false, JSON.stringify(patch));
    assert.ok(v.errors[field], `expected error on ${field} for ${JSON.stringify(patch)}`);
  };
  bad({ nA: "" }, "nA");
  bad({ nA: 0 }, "nA");
  bad({ nB: -5 }, "nB");
  bad({ xA: 2.5 }, "xA");
  bad({ xA: 101 }, "xA");
  bad({ xB: "abc" }, "xB");
  bad({ alpha: 0 }, "alpha");
  bad({ alpha: 0.6 }, "alpha");
  bad({ mde: 0 }, "mde");
  bad({ mde: "" }, "mde");
  bad({ power: 1 }, "power");
});

test("warnings: small samples, underpowered tests and SRM", () => {
  const small = { nA: 60, xA: 4, nB: 60, xB: 9, alpha: 0.05, mde: 0.01, power: 0.8 };
  const w = S.warnings(small, S.twoProportionTest(small));
  assert.ok(w.some((x) => /fewer than 10 conversions/.test(x.text)));
  assert.ok(w.some((x) => /Underpowered/.test(x.text)));
  const srm = { nA: 10300, xA: 1000, nB: 9700, xB: 1000, alpha: 0.05, mde: 0.01, power: 0.8 };
  assert.ok(S.warnings(srm, S.twoProportionTest(srm)).some((x) => /sample ratio mismatch/.test(x.text)));
});

test("non-significant results are never described as equivalence", () => {
  const inp = { nA: 400, xA: 40, nB: 400, xB: 52, alpha: 0.05, mde: 0.01, power: 0.8 };
  const rec = S.recommend(inp, S.twoProportionTest(inp));
  assert.match(rec.text, /does not show the variants are equivalent/);
  const tight = { nA: 200000, xA: 20000, nB: 200000, xB: 20050, alpha: 0.05, mde: 0.01, power: 0.8 };
  assert.equal(S.recommend(tight, S.twoProportionTest(tight)).verdict, "No meaningful lift detected");
});
