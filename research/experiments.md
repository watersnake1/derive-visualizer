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

## 2. Directional bull/bear books (2026-12-15) — adopted as the vault mode, with known limits

**Decision (product, not a test result).** PRIME and RWA stop running the five market-neutral setups
on their own. Each asset holds a **bull** or **bear** book for its trend regime:
- The regime is set by the 20-day return and price against the 50-day average. Both must agree to switch.
- A bull book buys a call spread paying 5–10× after a rally of up to 1.5σ, plus a far put-spread hedge.
- A bear book buys a put spread paying 5–10× on a fall of about 1.5σ, plus a call-spread kicker.
- Premium is 5% of NAV per month, split equally across assets. Options last about 35 days and are held
  to expiry, with profit taken at 80% of the maximum payoff.
- The neutral signals only time entries. When VRP z ≥ 1, the keeper waits up to 7 days, then buys at
  half size.

**Backtest** (`directionalTrades`, 1 vol pt per leg + fees, 2026-06-18 → 12-15).
- **PRIME:** 10 entries, 25% of NAV spent in premium, 4 hits at about 4×. That is +3.05% per 30 days
  against −0.29% for the neutral setups. The worst month is −5%: the budget lost.
- **RWA:** too little history. Only gold has more than one month.

**Monte Carlo** (150 paths, 50% realised vol, implied settling at 50%, PRIME, 6 months; median with
10th–90th percentiles):

| Scenario | 35-day books (adopted) | 100-day books, quarterly | 50/50 hold |
|---|---|---|---|
| BTC $44k→$98k, ETH $1.3k→$2k | +3.2% (−6 / +16) | +14.6% (−5 / +31) | +88% |
| BTC and ETH +50% | −4.6% | −3.3% | +50% |
| Flat | −12.2% | −23.1% | 0% |
| BTC and ETH −30% | −6.6% | −18.3% | −30% |

**What this says.**
- The options do pay 5–10×, but only if the move happens inside the option's life. A 35-day 5–10×
  spread needs about a one-standard-deviation move within the month, roughly +24% for BTC at 65% vol.
  Smooth six-month trends average about ±6–14% a month, so they mostly bleed premium.
- The return on NAV is roughly budget × multiple × hit rate. At 5% a month the ceiling is about +25–50%
  of NAV in a perfect month, and it is far below the 2–5× NAV hoped for.
- The trend switch starts out bearish after the crash, so in the rally scenario the first purchases are
  puts.
- Longer options help strong trends and cost more everywhere else.

**Open levers** (each needs its own hypothesis and test):
- a larger budget, which brings more upside and more bleed
- a ladder of overlapping 100-day books, which smooths entry timing
- a faster or vol-aware regime switch
- per-vault tenor, since RWA chains only reach about 45–95 days
