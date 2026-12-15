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

## 3. A faster regime switch (2026-12-15) — rejected

**Hypothesis** (written before testing). The switch lags. It needs the 20-day return and the 50-day
average to agree, and a wrong-way book is held to expiry, so the vault sits on the wrong side for up to a
month after a turn. Shorter windows, or selling the book on a flip, should help in trending and V-shaped
markets, at the cost of whipsaws in flat ones.

**Test** (`scripts/experiments/regimeSpeed.ts`). Each variant was scored two ways:
- On real history, with the regression rule against the current settings.
- On 100 simulated 6-month PRIME paths per scenario, using the same paths for every variant.

The scenarios were: a rally to $98k/$2,000; +50%; flat; −30%; and a V (−25% by day 60, then +50%).
Prices move at 50% vol from $44k/$1,300, with 1 vol pt per leg.

Mean per 30 days on real history (PRIME @ 1 pt), then the median 6-month return in simulation:

| Variant | History | Rally | +50% | Flat | −30% | V | Premium spent (6 mo) |
|---|---|---|---|---|---|---|---|
| **current 20/50, hold** | **+3.1%** | **+1.7%** | −5.4% | −14.5% | −9.2% | **+12.3%** | ~21–24% |
| windows 10/20 | +2.4% (FAIL) | +1.2% | −4.6% | −12.0% | −9.2% | +9.5% | ~21–24% |
| windows 5/10 | +2.3% (FAIL) | +0.2% | −6.4% | −12.4% | −8.2% | +9.1% | ~21–24% |
| flip: sell and re-buy at once | +3.3% (FAIL) | −11.1% | −22.3% | −28.0% | −21.1% | +8.6% | 33–48% |
| flip: sell, keep the budget | +2.0% (FAIL) | −4.1% | −13.6% | −19.2% | −14.2% | +6.8% | ~27% |
| 10/20 + sell and re-buy | −7.2% (FAIL) | −28.2% | −36.0% | −43.6% | −39.0% | −10.6% | 59–74% |
| 5/10 + sell and re-buy | −8.5% (FAIL) | −54.2% | −62.2% | −68.1% | −63.4% | −41.6% | 96–114% |

**Result.**
- **Shorter windows are noise.** In simulation they land within about ±2 points of the current switch and
  are better on 29–58% of paths. On real history they fail the regression rule for both vaults.
- **Selling on a flip loses in every scenario.** At 50% vol the trend flips often:
  - Re-buying at once multiplies the premium spent, by up to 5×.
  - Keeping the budget still recovers little from a wrong-way out-of-the-money spread, and it pays the
    spread twice.
- **Even the V, the case built for a faster switch, is best with the current rule.**

**Conclusion.** Rejected. The current switch (20/50, both must agree, books held to expiry) stays. The
backtest keeps the `flipExit` and window options, off by default, for later tests.

**What this suggests.** The switch's speed is not the problem. In four of the five scenarios the books
lose mostly to premium bleed: options expiring worthless when the move doesn't arrive inside a 35-day
window. The levers that address that are the budget, the tenor or a ladder of books, and keeping some
participation outside options (trade-offs 1, 2 and 4).
