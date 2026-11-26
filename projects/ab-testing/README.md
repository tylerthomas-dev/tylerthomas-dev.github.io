# A/B Testing & Product Analytics Lab

**Live demo:** https://tylerthomas-dev.github.io/projects/ab-testing/
**Stack:** Statistics · JavaScript · Python (standard library + pandas) · SQL (SQLite) · Chart.js

> Independent portfolio project. The experiment, users and events are fictional and simulated.

---

## 1. Business question

A product team redesigned its checkout (one page instead of several steps). Before rolling it out to
everyone, they ran an experiment:

- **Control A**: original checkout · **Variant B**: redesigned checkout
- **Primary metric**: visitor → purchase conversion within 7 days of first exposure, counted once per user
- **Decision**: ship B only if the improvement is real (*statistically significant*) **and** large enough to
  matter (*practically significant*), defined up front as a minimum worthwhile effect (MDE)

## 2. What the tool does

Inputs: visitors and conversions per group, significance level α, minimum worthwhile effect, target power.
All inputs are validated as you type (whole numbers, conversions ≤ visitors, ranges).

Outputs: conversion rates with per-group CIs, absolute difference (pp), relative uplift, z-statistic,
two-sided p-value, CI for the difference at 1 − α (95% by default), significance, required sample size,
achieved power, warnings, and a recommendation. Charts show the rates with CI whiskers, the difference CI
against zero and the MDE, the sampling distributions, and power against sample size.
Five scenarios (clear winner, small sample, tiny lift, B worse) demonstrate each branch of the decision logic.

## 3. Methodology

**Two-proportion z-test** (H₀: p_A = p_B, two-sided), pooled standard error:

```
p̂ = (x_A + x_B) / (n_A + n_B)
z  = (p̂_B − p̂_A) / √( p̂(1 − p̂)(1/n_A + 1/n_B) )
p  = 2 · Φ(−|z|)
```

**Confidence interval** for p_B − p_A (Wald, unpooled standard error):

```
(p̂_B − p̂_A) ± z_{1−α/2} · √( p̂_A(1−p̂_A)/n_A + p̂_B(1−p̂_B)/n_B )
```

The pooled SE is right for testing "no difference". The unpooled SE is right for estimating the size of the difference.

**Sample size per group** for an absolute lift δ from baseline p₁ (Fleiss, no continuity correction):

```
n = [ z_{1−α/2}·√(2·p̄·q̄) + z_{1−β}·√(p₁q₁ + p₂q₂) ]² / δ²,   p₂ = p₁ + δ,  p̄ = (p₁ + p₂)/2
```

Check: 10% → 12% at α = 0.05 and 80% power gives the textbook **3,841** per group (unit tested).

**Sample-ratio mismatch**: χ² goodness-of-fit against the planned 50/50 split, flagged at p < 0.01.

### Decision rules

| Result | Recommendation |
|---|---|
| Significant, B better, whole CI ≥ MDE | **Ship Variant B** |
| Significant, B better, estimate ≥ MDE but CI dips below | **Lean towards shipping B** (ship if cheap, or extend to narrow the CI) |
| Significant, B better, estimate < MDE | **Significant, but small** (weigh cost; significance isn't a business case) |
| Significant, B worse | **Keep Control A** |
| Not significant, CI inside ±MDE | **No meaningful lift detected** (the data rule out effects as large as the MDE) |
| Not significant otherwise | **Inconclusive, keep testing**. Explicitly *not* "the variants are equivalent", with the sample needed |

Warnings: fewer than 10 conversions or non-conversions in a group (normal approximation unreliable),
underpowered for the MDE, possible sample-ratio mismatch.

### Numerical accuracy

The JavaScript normal CDF uses a positive-term series for erf (|x| < 2.5) and a continued fraction for the
erfc tail, with no fitted coefficients. The inverse uses Acklam's approximation refined by a Halley step.
Against Python's `math.erfc` the worst relative error is 6.5 × 10⁻¹⁴. Unit tests compare z, p, CI,
sample size and power with Python's `statistics.NormalDist` to 1e-9 or better.

## 4. From raw events to test inputs (SQL)

`analysis.py` simulates 20,000 users and their funnel events, **including the data problems real logs have**:

- 0.3% of users re-bucketed into the other variant (e.g. cookie reset) → *contamination*
- 4% of purchases outside the 7-day attribution window
- 2% of purchase events fired twice

`analysis.sql` (SQLite) turns those logs into the inputs for the test:

| Query | What it does |
|---|---|
| `assignment_counts` | Users per variant and share, the input to the SRM check |
| `conversion_by_variant` | First assignment per user (`ROW_NUMBER`), excludes contaminated users, converters = purchase within 7 days (`COUNT DISTINCT`) |
| `funnel_by_variant` | View → begin checkout → payment info → purchase, per variant, with step conversion rates |
| `daily_cumulative_conversion` | Cumulative conversion by day (for monitoring, *not* for stopping early) |
| `revenue_guardrail` | Revenue per visitor and average order value, de-duplicating double-fired events |

A test re-derives the visitor and conversion counts with independent pandas logic and checks they match the SQL.

### Result on the simulated logs (seed 2026)

```
Control A : 987 / 9,961  = 9.91%
Variant B : 1,129 / 9,979 = 11.31%
Difference: +1.41 pp (relative +14.2%),  z = 3.22,  p = 0.0013
95% CI    : +0.55 to +2.26 pp
Needed    : 14,638 per group for a 1 pp MDE at 80% power (achieved power 64%)
SRM       : χ² = 0.02, p = 0.90 (split is healthy)
Decision  : Lean towards shipping B
Guardrail : revenue per visitor $8.32 → $9.88; AOV $83.97 → $87.29
Funnel    : the lift comes from begin-checkout (58.4% → 60.5%) and payment → purchase (40.3% → 44.0%)
```

**Business recommendation:** B is very likely better, and the best estimate clears the 1 pp threshold.
The interval still allows a lift as small as 0.55 pp, though, and the test was planned for ~14.6k users per
group. If the redesign is cheap to maintain, roll it out with monitoring. If not, run to the planned sample
size first. Revenue per visitor moves the same way, so there's no guardrail concern.

## 5. Assumptions

Users are randomly and independently assigned. Each user is counted once. The sample size is fixed in
advance, with no peeking. There is a single primary metric, and the conversion window is the same for everyone.

## 6. Limitations

- Fixed-horizon frequentist test only. Repeatedly checking and stopping at p < 0.05 inflates false positives.
- No multiple-comparison correction across metrics or segments.
- No sequential (e.g. mSPRT), Bayesian or variance-reduction (CUPED) methods.
- The normal approximation is poor for very small counts; the tool warns but doesn't switch to an exact test.

## 7. Extending it

Connect `analysis.sql` to the product event warehouse, add guardrail metrics with their own thresholds,
automate SRM alerts, add sequential testing for early stopping, and report results to stakeholders
through a dashboard instead of a spreadsheet.

## 8. Run it locally

```bash
pip install -r requirements.txt
python projects/ab-testing/analysis.py            # simulate logs → SQL → statistics → decision
python projects/ab-testing/analysis.py --visitors-a 10000 --conversions-a 1000 \
                                       --visitors-b 10000 --conversions-b 1120
python -m pytest tests/python/test_ab_analysis.py -q
node --test tests/js/stats.test.mjs
```
