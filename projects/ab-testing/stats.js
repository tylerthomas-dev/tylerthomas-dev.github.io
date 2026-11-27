/**
 * A/B Testing & Product Analytics Lab — statistics core (pure functions).
 *
 * One question: should we ship the new checkout (B)?
 *  - Two-proportion z-test, pooled standard error (H0: pA = pB), two-sided  → is the lift real?
 *  - Confidence interval for pB − pA, unpooled standard error               → how big could it be?
 *  - Sample size per group for the minimum worthwhile effect                 → do we have enough data?
 *  - recommend(): four plain-language outcomes combining the above.
 *
 * Mirrors analysis.py (which uses Python's statistics.NormalDist); unit tests
 * compare both against the same reference values.
 */

/* ------------------------------------------------------------------ */
/* Normal distribution                                                 */
/* ------------------------------------------------------------------ */

/**
 * Complementary error function to ~1e-15 relative accuracy.
 *  x < 2.5 : erf via the positive-term series  erf(x) = 2/√π · e^(−x²) · Σ 2ⁿx^(2n+1) / (2n+1)!!
 *  x ≥ 2.5 : continued fraction  erfc(x) = e^(−x²)/√π · 1/(x + ½/(x + 1/(x + 3⁄2/(x + …))))
 * No cancellation-prone alternating series and no fitted coefficients.
 */
export function erfc(x) {
  if (Number.isNaN(x)) return NaN;
  if (x < 0) return 2 - erfc(-x);
  if (x < 2.5) {
    const x2 = x * x;
    let term = x, sum = x;
    for (let n = 1; n < 200; n++) {
      term *= (2 * x2) / (2 * n + 1);
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return 1 - (2 / Math.sqrt(Math.PI)) * Math.exp(-x2) * sum;
  }
  let t = x;
  for (let k = 80; k >= 1; k--) t = x + k / 2 / t;
  return Math.exp(-x * x) / (Math.sqrt(Math.PI) * t);
}

/** Standard normal CDF Φ(z). */
export const normCdf = (z) => 0.5 * erfc(-z / Math.SQRT2);


/** Inverse standard normal CDF (Acklam's rational approximation refined by one Halley step on the exact CDF). */
export function normInv(p) {
  if (!(p > 0 && p < 1)) {
    if (p === 0) return -Infinity;
    if (p === 1) return Infinity;
    return NaN;
  }
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425, hi = 1 - lo;
  let x;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= hi) {
    const q = p - 0.5, r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // Halley step
  const e = 0.5 * erfc(-x / Math.SQRT2) - p;
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2);
  return x - u / (1 + (x * u) / 2);
}

/* ------------------------------------------------------------------ */
/* Input validation                                                    */
/* ------------------------------------------------------------------ */
export const DEFAULTS = Object.freeze({
  nA: 10000, xA: 1000, nB: 10000, xB: 1120, alpha: 0.05, mde: 0.01, power: 0.8,
});

/** Returns { errors: {field: message}, values } — values are numbers when valid. */
export function validateInputs(raw) {
  const errors = {};
  const v = {};
  const int = (k, label) => {
    const n = Number(raw[k]);
    if (raw[k] === "" || raw[k] == null || !Number.isFinite(n)) errors[k] = `${label} is required`;
    else if (!Number.isInteger(n)) errors[k] = `${label} must be a whole number`;
    else if (n < 0) errors[k] = `${label} cannot be negative`;
    v[k] = n;
  };
  int("nA", "Visitors (A)"); int("xA", "Conversions (A)"); int("nB", "Visitors (B)"); int("xB", "Conversions (B)");
  for (const g of ["A", "B"]) {
    if (!errors["n" + g] && v["n" + g] === 0) errors["n" + g] = `Visitors (${g}) must be greater than zero`;
    if (!errors["x" + g] && !errors["n" + g] && v["x" + g] > v["n" + g]) errors["x" + g] = `Conversions (${g}) cannot exceed visitors`;
  }
  const num = (k, label, lo, hi, loInc = false) => {
    const n = Number(raw[k]);
    if (raw[k] === "" || raw[k] == null || !Number.isFinite(n)) errors[k] = `${label} is required`;
    else if (!(loInc ? n >= lo : n > lo) || !(n < hi)) errors[k] = `${label} must be between ${lo} and ${hi}`;
    v[k] = n;
  };
  num("alpha", "Significance level", 0, 0.5);
  num("mde", "Minimum detectable effect", 0, 1);
  num("power", "Target power", 0.5, 1, true);
  return { errors, values: v, valid: Object.keys(errors).length === 0 };
}

/* ------------------------------------------------------------------ */
/* Core test                                                           */
/* ------------------------------------------------------------------ */
export function twoProportionTest({ nA, xA, nB, xB, alpha = 0.05 }) {
  const pA = xA / nA, pB = xB / nB;
  const diff = pB - pA;
  const pooled = (xA + xB) / (nA + nB);
  const sePooled = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  const seUnpooled = Math.sqrt((pA * (1 - pA)) / nA + (pB * (1 - pB)) / nB);
  let z, pValue;
  if (sePooled === 0) { z = 0; pValue = 1; } // both groups 0% or 100%: no evidence of a difference
  else { z = diff / sePooled; pValue = Math.min(1, 2 * normCdf(-Math.abs(z))); }
  const zCrit = normInv(1 - alpha / 2);
  const margin = zCrit * seUnpooled;
  return {
    pA, pB, diff,
    relUplift: pA > 0 ? diff / pA : null,
    pooled, sePooled, seUnpooled,
    z, pValue, zCrit,
    confidence: 1 - alpha,
    ci: [diff - margin, diff + margin],
    ciA: wald(pA, nA, zCrit), ciB: wald(pB, nB, zCrit),
    significant: pValue < alpha,
  };
}
const wald = (p, n, z) => { const m = z * Math.sqrt((p * (1 - p)) / n); return [Math.max(0, p - m), Math.min(1, p + m)]; };

/** Required visitors per group to detect an absolute lift `mde` from `baseline`. */
export function sampleSizePerGroup({ baseline, mde, alpha = 0.05, power = 0.8 }) {
  const p1 = baseline, p2 = baseline + mde;
  if (!(p1 > 0 && p1 < 1) || !(p2 > 0 && p2 < 1) || mde === 0) return null;
  const pBar = (p1 + p2) / 2;
  const za = normInv(1 - alpha / 2), zb = normInv(power);
  const num = za * Math.sqrt(2 * pBar * (1 - pBar)) + zb * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
  return Math.ceil((num * num) / (mde * mde));
}

/* ------------------------------------------------------------------ */
/* Interpretation                                                      */
/* ------------------------------------------------------------------ */
const pp = (v, d = 2) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)} pp`;
export const fmtP = (p) => (p < 0.0001 ? "< 0.0001" : p.toFixed(4));

/** The z-test relies on a normal approximation that breaks down for tiny counts. */
export function warnings(inp) {
  const w = [];
  for (const g of ["A", "B"]) {
    const n = inp["n" + g], x = inp["x" + g];
    if (x < 10 || n - x < 10) {
      w.push({ level: "bad", text: `Group ${g} has fewer than 10 ${x < 10 ? "conversions" : "non-conversions"}, so the z-test's normal approximation is unreliable. Collect more data before trusting this result.` });
    }
  }
  return w;
}

/**
 * Four outcomes. "Is it real?" (significance) and "is it big enough?" (the
 * minimum worthwhile effect, mde) are separate questions, and a non-significant
 * result is never presented as proof that the variants are the same.
 */
export const VERDICTS = Object.freeze({
  SHIP: "Ship B",
  KEEP: "Keep A",
  TOO_SMALL: "Real, but too small to matter",
  NO_WINNER: "No clear winner",
});

export function recommend(inp, res) {
  const { ci, diff, significant } = res;
  const mde = inp.mde;
  const conf = `${Math.round(res.confidence * 100)}%`;
  const range = `${pp(ci[0])} to ${pp(ci[1])}`;

  if (significant && diff >= mde) {
    const caveat = ci[0] < mde ? ` The true lift could be as low as ${pp(ci[0])}, so keep monitoring after launch.` : "";
    return { tone: "good", verdict: VERDICTS.SHIP, text: `B's lift of ${pp(diff)} is statistically real and at least the ${pp(mde)} you said is worth shipping (${conf} CI ${range}).${caveat}` };
  }
  if (significant && diff > 0) {
    return { tone: "warn", verdict: VERDICTS.TOO_SMALL, text: `B is genuinely better, but only by ${pp(diff)}, below the ${pp(mde)} needed to justify the change. Statistical significance alone isn't a business case.` };
  }
  if (significant && diff < 0) {
    return { tone: "bad", verdict: VERDICTS.KEEP, text: `B converts significantly worse (${pp(diff)}, ${conf} CI ${range}). Don't ship it.` };
  }
  const need = sampleSizePerGroup({ baseline: res.pA > 0 && res.pA < 1 ? res.pA : 0.5, mde, alpha: inp.alpha, power: inp.power });
  let next = "";
  if (need && Math.min(inp.nA, inp.nB) < need) next = ` Keep the test running until about ${need.toLocaleString("en-US")} visitors per group.`;
  else if (ci[1] < mde) next = ` With this much data the interval rules out a lift of ${pp(mde)} or more, so B is unlikely to be worth shipping.`;
  return { tone: "warn", verdict: VERDICTS.NO_WINNER, text: `The difference isn't statistically significant (p = ${fmtP(res.pValue)}). That doesn't mean A and B are the same: the true difference could be anywhere from ${range}.${next}` };
}
