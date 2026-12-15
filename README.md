# Options Surface

Interactive 3D views of crypto option chains from [Derive](https://derive.xyz):

- **Greeks surface**: strike × days to expiry × delta / gamma / vega / theta / rho, calls or puts.
- **Volatility surface**: strike (or log-moneyness `ln(K/F)`) × days to expiry × implied vol, using the
  out-of-the-money side at each strike.

Every asset with an option market on Derive is available from the asset picker (BTC, ETH, SOL, HYPE,
XRP, ZEC, NVDA, US100, US500, XAUT, WTI and others); the list comes from `get_all_currencies` at runtime,
so newly listed assets appear automatically.

## Vaults page (`#/vaults`)

One Derive vault at a time, chosen from a selector (the vault id is kept in the URL):

- **P&L profile**: vault P&L vs the underlying's price today and at a chosen option expiry, with
  breakevens, spot and the ±1σ expected move. Options are repriced with Black-76 at their live
  implied vol; perps and spot collateral move linearly.
- **Position map**: the vault's options by strike × days to expiry (2D), and the same positions
  placed on the live OTM vol surface (3D). Blue = long, orange = short, size = notional.
- **Risk ladder + greek tiles**: net delta / gamma / vega / theta in USD, by expiry and in total.
- **Share price history** against the high-water mark, and a table of every position.

Vault data is public: `get_vaults`, `get_vault_performance_history`, and `margin_watch` (live
positions and collateral for any subaccount, vaults included).

## P&L analyzer (`#/pnl/<ASSET>`)

Compares strikes of one expiry for any asset: long or short, calls or puts, entered at the mark or
across the spread, in USD per contract or % of capital, at a horizon (today, +1/3/7d or expiry)
with an optional implied-vol shift.

- **Payoff compare**: P&L vs the underlying for up to 8 chosen strikes.
- **Heatmap**: every strike × underlying price, with the breakeven boundary drawn as a contour.
- **Scorecard**: premium, breakeven move, risk-neutral probability of profit, theta drag and vega by strike.
- **Scenario attribution**: value change for a spot move / vol shift / time step, split into
  delta, gamma, vega and theta terms next to a full Black-76 repricing.

Greeks here are recomputed with Black-76 from Derive's IV and forward (they match Derive's to
rounding, and stay non-zero on low-priced assets). Fees are not included.

## Rich/cheap scanner (`#/scanner/<ASSET>`)

Derive publishes its vol model: a raw-SVI fit per expiry (`public/get_latest_signed_feeds`), which is
exactly what its mark IVs come from (except capped far wings). The scanner compares live quotes and
trades against that model:

- **Smile**: SVI curve vs bid–ask ranges, mids (coloured rich → cheap), marks and the last 24h of trades.
- **Rich/cheap map**: every OTM option by log-moneyness × expiry, coloured by mid − model, bid − model
  (sell edge) or model − ask (buy edge), limited to quotes tighter than `--max-spread`.
- **Term structure**: ATM vol and skew per expiry from the fits.
- **Ranked table**: most and least rich, with the gap in vol points and $ per contract.

## Options flow (`#/flow/<ASSET>`)

The public trade tape (`public/get_trade_history`), deduplicated to the taker side, over 1h–7d:
summary tiles (premium bought/sold, put/call, net delta and vega), a strike × time bubble timeline
with the index, premium by strike for calls and puts, net premium and vega by expiry, implied vol
paid vs mark at the moment of each trade (order book vs RFQ), and the tape itself. Wallets are not shown.

## Strategy (`#/strategy`)

A systematic options research tab across 12 liquid assets. Nine signals per asset, each scored
against that asset's own history where there is enough of it:

| Signal | Meaning |
|---|---|
| VRP | implied 30d vol − HAR-forecast realised vol |
| skew / wings | 25-delta risk reversal ÷ ATM vol, 25-delta butterfly (vs realised down/up vol and kurtosis) |
| term | 7d − 30d ATM vol |
| flow, vaults, funding | aggressor net vega (24h), Derive vaults' net vega, perp funding |
| quote cost, trend | near-money ask IV − SVI model, 20-day return |

Six sleeves turn them into defined-risk trades on the live chain (strikes by delta, fills at the
bid/ask, max loss, greeks, stress grid, sizing, exits): **sell vol** (iron condor), **buy convexity**
(straddle or cheap-wing spread), **skew** (risk reversal), **calendar**, **relative value**
(vega-neutral pair) and **execution** (every leg checked against Derive's SVI model and the book).

Below the live trades:

- **Backtest**: each sleeve replayed day by day on the reconstructed history with point-in-time signals,
  priced off each day's smile with spread costs and Derive's fee schedule; results in R with a greek
  P&L split, plus the execution sleeve's spread-cost sensitivity.
- **Paper portfolio**: paper trade any proposal at its live fills; positions are marked to the live chain,
  raise their sleeve's exit alerts, and roll up into portfolio greeks, a stress grid and risk-limit
  warnings. Stored in the browser, with JSON export/import.
- **Execution ticket + live journal**: the selected trade as exchange-ready orders (amounts and limits
  rounded to each instrument's step and tick, post-only vs IOC, fee estimate, RFQ flags), checked against
  Derive's margin simulator and the portfolio limits. The app never places orders: copy the ticket into
  Derive, then record the actual fills into a live journal that is marked like the paper book.
- **Vault allocation**: what the PRIME and RWA vaults would hold if $100k landed in each right now. It is
  the keeper's own cycle (`src/domain/vaultCycle.ts`) run once on an empty book with the live data,
  showing positions, orders (RFQ when larger than the book), max loss, Derive's standard margin, the USDC
  left over, risk per asset, and why any triggered trade was skipped. It is a snapshot: nothing is tracked
  over time.

This is a research tool, not investment advice.

## Strategy research data (`public/data/history`)

The strategy tab reads per-asset history files built from Derive's public API:

- daily index closes (up to ~3 years) and perp funding,
- a daily 7d/30d vol-surface summary (ATM vol, 25-delta risk reversal and butterfly) reconstructed
  from the option tape — every trade carries Derive's mark price at that moment, which is inverted to
  implied vol and fitted per expiry,
- daily taker flow (premium bought/sold, put/call, net vega),
- an exact daily point from Derive's live SVI fits whenever the recorder runs.

```bash
pnpm backfill --days 180            # rebuild everything (a few minutes)
pnpm record                         # refresh the last 3 days + today's SVI point
pnpm backfill --assets BTC --days 30
```

`.github/workflows/record-history.yml` runs the recorder from the Actions tab and commits the result;
add a `schedule` trigger there to record daily.

## Strategy research (`pnpm research`)

`src/domain/research.ts` scores settings on non-overlapping 30-day blocks of the backtest, at 1 and 2 vol
points of spread. The accepted settings live in `research/accepted.json`. `scripts/strategy.regression.test.ts`
runs with `pnpm test` and fails if the settings in code (`THRESHOLDS`, `EXITS`, each vault's setups) do worse
than the accepted ones: a lower average, more blocks worse than better, or a deeper worst block.

```bash
pnpm research                         # per-vault, per-block returns; current vs accepted
pnpm research --sweep [--weights-only]   # purged, blocked cross-validation over parameter grids
pnpm research --accept "why"          # adopt the current settings as the baseline
```

Every run is appended to `research/trials.jsonl`, so the number of variants tried stays on record.
Hypotheses, tests and results are written up in [research/experiments.md](research/experiments.md), with
the experiment scripts in `scripts/experiments/`.

## Vault contracts (`contracts/`)

A Foundry project with the L1 contracts for running the strategy as two Derive vaults (PRIME and RWA).
`CuratorController` owns the vault subaccounts and gives the keeper a session key that can only trade
and mint/burn shares. `StrategyRegistry` publishes the keeper's parameters behind a 48h timelock.
`DecisionLog` commits the keeper's daily decisions as Merkle roots. These contracts are not audited and
not deployed; see [contracts/README.md](contracts/README.md).

Both vaults run in **directional mode** (`src/domain/directional.ts`). Each asset holds a bull or bear book
for its trend regime:
- **Bull:** a call spread paying 5–10× on a rally of up to about 1σ, plus a small put-spread hedge.
- **Bear:** a put spread paying 5–10× on a fall of about 1.5σ, plus a small call-spread kicker.

The books spend 5% of NAV a month on premium. The market-neutral setups now only time entries, and their
results and limits are in [research/experiments.md](research/experiments.md).

`keeper/` runs the same logic for both vaults against live data as a dry run. It keeps a paper book
and a daily decision journal and sends no orders (`pnpm keeper`); see [keeper/README.md](keeper/README.md).
`watchdog/` independently checks each vault subaccount (allowlist, fill quality, expiries, 24h drawdown)
and, when armed with the guardian key, revokes the keeper key and halts the vault; see
[watchdog/README.md](watchdog/README.md). The web build never imports `contracts/`, `keeper/` or `watchdog/`.

## Run

```bash
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # unit tests (chain assembly, gridding, schema parsing)
pnpm build
pnpm preview    # serve the production build, with the same /api/derive proxy
```

## Deploy

Import the GitHub repo in Vercel and keep the detected Vite defaults. `vercel.json` rewrites
`/api/derive/*` to `https://api.derive.xyz/v3/public/*`, so no serverless function or env vars are needed.

## Data sources

Everything comes from Derive's public REST API (`https://api.derive.xyz/v3/public/<method>`, no auth).

| Data | Method | Notes |
|---|---|---|
| Strikes and expiries | `get_all_instruments` | `instrument_type: "option"`, `expired: false`, `page_size: 1000`; inactive instruments are dropped. |
| Greeks, IV, mark, forward | `get_tickers` | `expiry_date` (YYYYMMDD) is required for options, so one call per expiry. Compact keys: `option_pricing.{d,g,v,t,r,i,bi,ai,f,m,df}`. |
| Spot price | `get_currency` | Header stat and strike-window centre. |
| Asset list | `get_all_currencies` | Currencies whose `option` field is non-null. |

Greeks are Derive's own (Black-76 on the forward, per 1-coin contract): vega in USD per vol point,
theta in USD per day. Derive rounds greeks to 5 decimals, so on very low-priced assets (e.g. PUMP)
vega and theta can be exactly 0; the app says so instead of drawing a flat surface. Assets with a
single listed expiry (currently CC, ADA, VVV) are drawn as a curve, since a surface needs two expiries.

Derive doesn't send CORS headers for arbitrary origins, so the browser calls `/api/derive/*` and the
server forwards it to Derive: the Vite dev/preview server locally (`vite.config.ts`) and a rewrite on
Vercel (`vercel.json`).

Tickers refresh every 30s; instruments every 5 minutes.

## License

Proprietary. Copyright (c) 2026 Christian (watersnake1). All rights reserved. The code is public for
reference only: no right to use, copy, modify, deploy, host or distribute it is granted without written
permission. See [LICENSE](LICENSE).
