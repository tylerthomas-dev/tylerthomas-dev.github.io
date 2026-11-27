# A/B Testing & Product Analytics Lab

**Live demo:** https://tylerthomas-dev.github.io/projects/ab-testing/
**Stack:** Statistics · JavaScript · Python · SQL (SQLite) · Chart.js

> Independent portfolio project. The experiment, users and events are fictional and simulated.

## The question

A product team redesigned its checkout. **Should they ship it?** That's really two questions:

1. **Is the lift real?** Could the difference just be random noise? → significance test
2. **Is it big enough to matter?** → compared against a *minimum worthwhile effect* the team picks up front

## How it works

You enter visitors and conversions for each version (A = old checkout, B = new), the significance
level, and the smallest lift worth shipping. The tool shows:

| Output | What it tells you |
|---|---|
| Conversion rates, difference, relative uplift | What happened |
| p-value (two-proportion z-test) | Is the difference real, or could it be chance? |
| 95% confidence interval for the difference | How big the true lift could plausibly be |
| Visitors needed per group | Whether the test has enough data |
| **Recommendation** | One of four outcomes, below |

### The four outcomes

| Real? | Big enough? | Outcome |
|---|---|---|
| Yes, B better | Yes | **Ship B** (if the interval dips below the threshold, ship but keep monitoring) |
| Yes, B better | No | **Real, but too small to matter** |
| Yes, B worse | | **Keep A** |
| No | | **No clear winner**: not proof A and B are the same. Either collect more data or, if there's already plenty, the data rules out a worthwhile lift |

Default example: A converts 10.0%, B 11.2%. Lift +1.2 pp, p = 0.0058, 95% CI +0.35 to +2.05 pp.
The lift is real and above the 1 pp threshold → **Ship B**, while monitoring, since the true lift could be as low as 0.35 pp.

## The statistics

```
Significance test (pooled standard error; assumes A = B):
  p̂ = (x_A + x_B) / (n_A + n_B)
  z = (p̂_B − p̂_A) / √( p̂(1 − p̂)(1/n_A + 1/n_B) ),   p = 2 · Φ(−|z|)

Confidence interval (unpooled; estimates the real gap):
  (p̂_B − p̂_A) ± z_{1−α/2} · √( p̂_A(1−p̂_A)/n_A + p̂_B(1−p̂_B)/n_B )

Visitors needed per group to detect a lift δ from baseline p₁ (80% power by default):
  n = [ z_{1−α/2}·√(2·p̄·q̄) + z_{1−β}·√(p₁q₁ + p₂q₂) ]² / δ²
```

Check: 10% → 12% at α = 0.05 and 80% power needs the textbook **3,841** per group (unit tested).
JavaScript and Python agree to better than 1e-9. The JS normal distribution functions match Python's
`statistics.NormalDist` to about 1e-14.

## From raw events to test inputs (SQL)

`analysis.py` simulates 20,000 users with the problems real logs have, and `analysis.sql` cleans them up:

| Problem in the logs | How the SQL handles it |
|---|---|
| 0.3% of users saw **both** versions (e.g. cleared cookies) | Excluded (they'd contaminate both groups) |
| 4% of purchases happen **after** the 7-day window | Not counted |
| 2% of purchase events **fired twice** | Count distinct users, not events |

Queries: `conversion_by_variant` (the z-test inputs), `funnel_by_variant` (where in checkout B helps),
`revenue_guardrail` (make sure revenue per visitor didn't drop). A test re-derives the counts with
independent pandas code and checks the SQL matches.

Result on the simulated logs: A 9.91% vs B 11.31%, **+1.41 pp, p = 0.0013**, 95% CI +0.55 to +2.26 pp
→ **Ship B**. Revenue per visitor rose from $8.32 to $9.88, so there's no revenue downside. The funnel
shows the gain comes from more people starting checkout (58.4% → 60.5%) and finishing payment (40.3% → 44.0%).

## Assumptions & limitations

- Users are randomly assigned and counted once; one main metric.
- **Fixed sample size.** Checking every day and stopping as soon as p < 0.05 ("peeking") inflates false positives.
- The z-test is unreliable with fewer than ~10 conversions per group (the tool warns).
- No sequential or Bayesian methods.

## Run it

```bash
python projects/ab-testing/analysis.py            # simulate logs → SQL → test → recommendation
python projects/ab-testing/analysis.py --visitors-a 10000 --conversions-a 1000 --visitors-b 10000 --conversions-b 1120
python -m pytest tests/python/test_ab_analysis.py -q && node --test tests/js/stats.test.mjs
```
