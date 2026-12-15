# Strategy experiments

Each entry records a hypothesis written before testing, how it was tested, and the result. Raw
runs are in `trials.jsonl`. A change is adopted only if it passes the regression rule
(`src/domain/research.ts`) and then runs in the keeper's dry run for at least 4 weeks.

## 1. Correct the VRP forecast's bias (2026-12-15) — rejected

**Hypothesis.** The HAR realised-vol forecast that VRP is measured against runs too high for crypto.
That makes VRP look negative almost every day: sell vol can't fire in PRIME (median VRP −10 pts BTC,
−18 pts ETH), and part of buy convexity's "vol is cheap" signal is the bias rather than cheap options.
Correcting the forecast should make both setups trade on real mispricing and improve returns.

**Part 1: forecast accuracy** (`scripts/experiments/forecastBias.ts`; walk-forward, each forecast vs the
realised vol over the next 30 days). Bias in vol points since 2026-06-18:

| | HAR | HAR debiased | trailing rv30 | implied 30d |
|---|---|---|---|---|
| BTC | +4.4 | −6.1 | −5.0 | −5.8 |
| ETH | +14.1 | −2.8 | −3.0 | −3.7 |
| SOL | +16.1 | −6.1 | −2.5 | −6.1 |
| HYPE | +25.1 | +8.2 | +4.3 | −4.3 |

The forecast is biased high, as suspected. But implied vol was biased *low* for every asset: options
were cheaper than the volatility that followed, so the true premium for selling vol was negative over
this period.

**Part 2: strategy** (`scripts/experiments/forecastStrategy.ts`; regression rule vs current, 30-day
blocks). Mean 30-day return at 1 vol pt per leg:

| | HAR (current) | HAR debiased | trailing rv30 |
|---|---|---|---|
| PRIME | −0.29% | −1.35% (FAIL, worse in 4/6) | −1.77% (FAIL, worse in 6/6) |
| all 12 assets | +1.68% | −0.72% (FAIL, worse in 5/6) | −1.51% (FAIL, worse in 6/6) |
| RWA | −1.81% | unchanged (too little history to debias) | −1.95% (FAIL) |

Same verdict at 2 pts. A corrected forecast switches sell vol on, and it loses 4–10% because implied
really was below realised. It also dilutes buy convexity (+9.6% → about 0% on 12 assets).

**Conclusion.** Rejected. The forecast's high bias acted as a filter that kept the strategy long vol in a
period when long vol paid. That is a property of this six-month regime, not a design. The live forecast
is unchanged; `buildDays(h, { forecast })` keeps the variants for later tests.

**Next hypothesis this suggests.** Gate selling vol on whether the premium has actually been earned
lately: implied 30 days ago minus the realised vol since, a point-in-time measure. Sell only when that
recent ex-post VRP is positive, and favour buying when it is negative.
