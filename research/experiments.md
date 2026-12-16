# Strategy experiments

Each entry records a hypothesis written before testing, how it was tested, and the result. Raw
runs are in `trials.jsonl`. A change is adopted only if it passes the regression rule
(`scripts/trendResearch.ts`) and then runs in the keeper's dry run for at least 4 weeks.

Entries 1–6 tested strategies that have since been removed: the five market-neutral setups and the
bull/bear option books. Their code is in git history up to commit `d6acc5c`. Entry 7 is the
strategy both vaults run now.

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

## Scoring for #4–#6

Same two tests as #3, via `scripts/experiments/directionalHarness.ts`:
- **Real history:** the regression rule against the starting settings, for both vaults at 1 and 2 vol pts.
- **Simulation:** 100 PRIME paths per scenario (rally to $98k/$2,000; +50%; flat; −30%; V), the same
  paths for every variant.

**Decision rule** (set before the runs): adopt a variant only if it passes on history everywhere *and*
its median change against the current settings is not negative in any scenario. A variant that buys
one scenario at the cost of another is a trade-off, a product choice, not an improvement.

## 4. The premium budget (2026-12-16) — rejected

**Hypothesis.** A flat budget is leverage: every book's P&L scales with it, so the mean and the worst
block scale together and no level should be an improvement. Tilting the budget by the vol signal
(spend more when options are cheap, skip when rich) changes which books get the money, and might.

**Test** (`scripts/experiments/budget.ts`). Flat budgets of 2.5–15% a month. Cheap-vol sizing (VRP z ≤
−1) at 1.5× and 2×. When options stay rich: skip the month (at z ≥ 0.5, 1, 1.5), wait until fair, or
wait 14 days then half size.

| Variant | History PRIME @1/@2 | Rally | +50% | Flat | −30% | V |
|---|---|---|---|---|---|---|
| **current (5%, rich → wait 7d, half)** | **+3.1% / +2.3%** | **+1.7%** | **−5.4%** | **−14.5%** | **−9.2%** | **+12.3%** |
| 2.5% a month | FAIL +1.5% | +0.9% | −2.7% | −7.2% | −4.6% | +6.2% |
| 10% a month | FAIL +6.1% (worst −10%) | +3.4% | −10.8% | −29.0% | −18.4% | +24.6% |
| 15% a month | FAIL +9.2% (worst −15%) | +5.1% | −16.2% | −43.5% | −27.6% | +36.9% |
| cheap ×2 | PASS +3.1% | +1.9% | −5.7% | −14.7% | −9.3% | +13.3% |
| rich: skip the month | PASS +3.2% | +1.6% (Δ −1.4) | −5.3% (Δ −1.4) | −12.5% | −5.8% | +12.7% |
| rich: wait until fair | PASS +3.2% | +0.2% (Δ −1.7) | −7.5% (Δ −3.3) | −15.3% | −7.6% | +12.9% |

(Medians over 6 months, % of NAV; Δ = median change on the same paths where it is negative.)

**Result.**
- **Flat budgets scale exactly**, as expected. Even 15% a month leaves the +50% scenario at a median
  −16%: more budget amplifies the books, it doesn't fix them.
- **No vol tilt is better in every scenario.** Each wins some and loses others by 1–3 points, and the
  nearby thresholds disagree with each other (skip at z ≥ 0.5 vs 1 vs 1.5). That pattern is noise.
- A first run showed "skip the month" ahead everywhere. That came from a backtest artefact: a skipped
  month was booked as a zero-size position that blocked entries for 35 days rather than 28. Fixed
  before the run above.

**Conclusion.** Rejected; the budget stays a risk-appetite choice (5% a month, as chosen).
`cheapZ`/`cheapSize` stay as research-only parameters, off by default.

## 5. A ladder of longer-dated books (2026-12-16) — rejected (a trade-off)

**Hypothesis.** Most losses are premium bleed. A 35-day book needs the move inside its window: a +50%
half-year drift is ~8% a month against a 35-day σ√T of ~15%. Longer books let a trend show up (drift
grows with T, noise with √T); staggered entries spread the timing. Each entry spends budget ×
cooldown ÷ 28 days, so the monthly budget is unchanged.

**Test** (`scripts/experiments/ladder.ts`; new research-only parameters `maxBooks`, `bullTenorDays`).

| Variant | History PRIME @1 | Rally | +50% | Flat | −30% | V | Premium (6 mo) |
|---|---|---|---|---|---|---|---|
| **current (35d, monthly)** | **+3.1%** | **+1.7%** | **−5.4%** | **−14.5%** | **−9.2%** | **+12.3%** | 21–24% |
| same spend, 2 books (control) | PASS +6.7% | +3.2% | −8.1% | −16.6% | −9.1% | +16.5% | 27.5% |
| 35d, every 14d | PASS +5.2% | +1.1% | −6.3% | −15.9% | −10.9% | +15.3% | 28% |
| 70d ladder, every 14d | PASS +7.0% (RWA@2 FAIL) | +9.5% | −4.4% | −22.0% | −15.0% | +19.6% | 28% |
| 105d ladder, monthly | PASS +5.9% (RWA@2 FAIL) | +10.1% | −4.4% | −24.7% | −19.0% | +22.3% | 27.5% |
| 105d ladder, every 14d | PASS +5.2% (RWA@2 FAIL) | +12.9% | −4.8% | −23.5% | −16.4% | +22.8% | 28% |
| 105d ladder at 4% a month | PASS +4.7% (RWA@2 FAIL) | +8.1% | −3.5% | −19.8% | −15.2% | +17.8% | 22% |
| bull 105d ladder, bear 35d | PASS everywhere, +6.0% | +8.0% | −4.8% | −20.7% | −12.8% | +16.0% | 27.5% |

**Result.**
- **Longer books are a trade, not a fix.** In rallies and the V they win by 5–12 points; in flat markets
  they lose 5–12 points more, and in the −30% scenario 2–6 points more. A bear book at 105 days needs
  a ~40% fall for full payoff (its target is in σ√T), which a −30% half-year rarely delivers.
- **Most of the history gain is spend, not structure.** The current rule spends ~4% a month, not 5%,
  because a 35-day book blocks the next monthly entry. The same-spend control (two 35-day books) gets
  +6.7% on history, as much as any ladder, and is noise in simulation.
- **Pricing caveat:** the backtest surface is flat in term beyond 30 days. On 2026-12-16 the live BTC
  term structure was inverted (44d 70%, 100d 65%). Strikes are chosen in σ√T of each expiry's own vol,
  so this mostly washes out.

**Conclusion.** Rejected by the decision rule. If the vault should lean towards rallies, "bull 105d
ladder, bear 35d" is the cleanest version. It passes on history everywhere, and in simulation takes the rally
from +1.7% to +8.0% and the V from +12.3% to +16.0%. It costs ~6 points in flat markets and ~4 in
the −30% case. That is a product choice.

## 6. Hold spot alongside the books (2026-12-16) — rejected (a trade-off)

**Hypothesis.** The books participate little in a steady rally; a linear position would. Held
unconditionally it breaks the downside goal, so the useful versions follow the books' own regime.
The vault would hold perps (every vault asset has one on Derive, 0.03% taker fee).

**Test** (`scripts/experiments/spot.ts`). A perp position of 25% or 50% of NAV, split across the
vault's assets: always long; long in a bull regime and flat in a bear one; or long/short. Costs are
0.05% per trade, and funding of 10% a year paid on longs and received on shorts (the crypto perps
averaged about that over 180 days).

| Variant | History PRIME @1 / RWA @1 | Rally | +50% | Flat | −30% | V |
|---|---|---|---|---|---|---|
| **books only** | **+3.1% / −0.3%** | **+1.7%** | **−5.4%** | **−14.5%** | **−9.2%** | **+12.3%** |
| hold 25% | FAIL +2.0% / FAIL | +17.5% | +4.9% | −14.5% | −17.8% | +22.7% |
| hold 50% | FAIL +1.0% / FAIL | +33.4% | +15.1% | −13.8% | −26.5% | +33.2% |
| trend 25% long/flat | PASS +4.1% / FAIL −0.3% | +11.1% | −1.5% | −15.0% | −13.0% | +24.5% |
| trend 50% long/flat | PASS +5.2% / FAIL −0.4% | +21.1% | +3.6% | −17.1% | −16.9% | +37.3% |
| trend 25% long/short | PASS +6.2% / FAIL +0.1% | +5.8% | −6.5% | −17.2% | −8.3% | +27.3% |
| trend 50% long/short | PASS +9.3% / FAIL +0.5% | +8.8% | −7.5% | −21.1% | −7.5% | +44.1% |

**Result.**
- **Holding spot does what spot does.** It wins big in up-scenarios and loses roughly its weight times
  the fall in the −30% case. It also fails the regression rule, because history fell.
- **Trend-following perps are the closest to a fix, but they whipsaw.** Long/flat adds 5–28 points in
  the up-scenarios but costs 4–8 points at −30%. Long/short helps in the V and on history, but it loses
  3–7 points in flat markets, and in the +50% scenario too: a 50% vol path flips the regime often.
- RWA fails narrowly in every trend version: the worst block is 0.03–0.10 points lower. Long/short
  raises RWA's mean (−0.3% → +0.1% / +0.5%).

**Conclusion.** Rejected by the decision rule. Every version adds a linear directional bet, which shows up
as gains in some scenarios and losses in others. None reaches the stated goal (well up at +50%, about
breakeven when BTC falls >10%) in both cases: the best +50% result that keeps −30% no worse than now
is −6.5%/−8.3% (trend 25% long/short).

## What #3–#6 add up to

No change to the directional books' timing, budget, tenor or a spot overlay beats the current settings
across scenarios. Each lever moves return between scenarios: towards rallies (ladders, long/flat
perps, more budget), towards V-shapes (long/short), or towards nothing happening (a smaller budget).
At 50% vol over six months, a +50% path and a flat path look alike for most of the window, so any rule
that pays more in one pays for it in the other. The remaining choice is which scenario to favour.

## 7. Trend vaults: beat spot in trends (2026-12-16) — adopted

**Goal** (set by the product, not tuned for): in an uptrend, return more than holding spot; in a
downtrend, lose less than spot or make money. Sideways markets are where any such strategy pays.

**Reasoning.** Beating spot when it rises needs more than 1× exposure, and beating it when it falls
needs less than 1×. That can come from a trend signal (exposure changes on the signal), from
convexity (calls: exposure grows as price rises and shrinks as it falls), or both.

**Test** (`scripts/experiments/trend.ts`). BTC/ETH 50/50 on Deribit's daily history. Prices and
funding run from 2020 and DVOL from 2021-03-24, so the test spans March 2021 to December 2026: the
2021 top and crash, the 2022 bear market, the 2023–24 recovery and the 2025–26 decline.
- Signals tried: the vault rule (20-day return and 50-day average must agree), a 50/200-day average
  cross, price vs its 100-day average, and 90-day momentum.
- Exposures tried: 1×, 1.25×, 1.5× and 2× long in perps; long/short versions; at-the-money calls on
  2× (60 and 90 days); calls held always, with no signal; and blends of these.
- Costs: perps pay 0.05% per trade and Deribit's actual daily funding. Calls are priced off DVOL ×
  0.94 (Derive's ATM vol ÷ DVOL this year) with 1 vol pt of spread and Derive fees.
- Each strategy was scored on every rolling 90- and 180-day window, by how often it beat spot in
  uptrends (spot > +20%) and in downtrends (spot < −20%).

**Result.**
- **The signal matters more than the instrument.** The vault rule did best by far. The 50/200 cross
  and 90-day momentum lost most of the money with leverage. It held up in 2021–23, before the rule was
  designed (on 2026 data), but two correlated coins over six years is about five major trends.
- **Leverage trades uptrend wins for downtrend protection and drawdown:**

| Exposure in a bull / bear regime | Beats spot in uptrends | in downtrends | 5.7 years | Max drawdown |
|---|---|---|---|---|
| spot 50/50 | – | – | −7% | −77% |
| 1× perps / flat | 11% | 97% | +227% | −56% |
| 1.5× perps / flat | 69% | 76% | +343% | −72% |
| 2× perps / flat | 83% | 70% | +392% | −83% |
| 2× ATM calls, 60 days / flat | 67% | 86% | +326% | −69% |
| 2× calls held always, no signal | 68% | 65% | +10% | −87% |

- **The trend vaults lead because they sat out the crashes, not because they beat spot every year.**
  In 2024 spot made +76% while the vaults made +19% (perps) and +27% (calls): the rally kept stopping
  and starting, so the signal got in late and was shaken out several times. In 2022 they still lost
  about half, because bear-market rallies pulled them back in.

**Decision** (the product's choice between the options above). Two vaults: TREND_PERPS (1.5× perps
when the trend is up, flat when it is down) and TREND_OPTIONS (at-the-money calls on 2×, ~60 days,
rolled at expiry, sold when the trend turns down). Both are BTC/ETH 50/50 and use the vault rule. The
RWA vault is dropped: there is not enough RWA history to test anything.

**Implementation notes.**
- The domain engine (`src/domain/trend.ts`) warms the signal up on data before the start date, so it
  begins March 2021 already in the right regime. Over the same window it shows $47.2k (perps) and
  $43.7k (calls) per $10k, against $44.3k and $42.6k in the experiment script, which starts cold.
- Live, the calls are the listed expiry closest to 60 days within 45–75 days, at the listed strike
  closest to the forward. BTC strikes are $5,000 apart there, so "at the money" can be ~5% away.
- `pnpm research` scores both vaults; the regression rule is in `scripts/trendResearch.ts`.

## 8. Bear vaults: the inverse of #7 (2026-12-16) — added as two more vaults

**Goal** (the product's request): the mirror image of the bull vaults, doing best when the market
trends down. Same signal, same assets and costs. BEAR_PERPS goes 1.5× short in perps while an asset
trends down. BEAR_OPTIONS buys at-the-money puts on 2× the position, ~60 days out, while it trends
down. Both are flat otherwise.

**Result** (`pnpm research`, March 2021 to December 2026, $10,000 per vault):

| | Worth | Worst fall | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Beats spot in uptrends | in downtrends | Makes money in downtrends |
|---|---|---|---|---|---|---|---|---|---|---|---|
| spot 50/50 | $9,685 | −77% | +51% | −65% | +134% | +76% | −7% | −51% | – | – | – |
| BEAR_PERPS | $8,919 | −86% | −36% | +5% | −26% | −53% | +46% | +162% | 0% | 100% | 77% (median +24%) |
| BEAR_OPTIONS | $8,778 | −82% | −28% | −11% | −21% | −43% | +40% | +121% | 0% | 100% | 83% (median +19%) |

- **They do what was asked in downtrends.** They beat spot in every 90-day window where spot fell
  more than 20%, by a median of 54 points (perps) and 46 points (puts). They made +162% and +121% so
  far in 2026.
- **They lose a lot the rest of the time.** In a rising market the bear signal fires on pullbacks, and
  the next leg up hits the short or the puts. They lost 53% and 43% in 2024, and their worst falls
  (−86%, −82%) are deeper than spot's. Over the whole period both lost money.
- **2022 was only about flat** for both, despite spot falling 65%: bear-market rallies flipped the signal
  back and forth.
- **Pricing caveat:** the backtest prices puts with no skew. Out-of-the-money and at-the-money puts
  usually trade above calls in crypto, so the puts vault's real costs are somewhat higher.

**Decision.** Added as BEAR_PERPS and BEAR_OPTIONS, and the bull vaults renamed BULL_PERPS and
BULL_OPTIONS. The bear vaults suit a depositor who wants exposure to falls, or a hedge for spot
holdings, and accepts steady losses in rising markets.
