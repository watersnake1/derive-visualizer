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

The four vaults' strategy. All hold BTC and ETH half and half and follow one daily trend signal per
asset: **up** when the close is above the close 20 days earlier and above its 50-day average, **down**
when it is below both, otherwise unchanged. The bull vaults are invested while an asset trends up, the
bear vaults while it trends down; otherwise that half sits in USDC.

| | while the trend is up | while the trend is down |
|---|---|---|
| **BULL_PERPS** | 1.5× long in perps, rebalanced at each daily close | USDC |
| **BULL_OPTIONS** | at-the-money calls on 2× the position, ~60 days, rolled at expiry | USDC (calls sold) |
| **BEAR_PERPS** | USDC | 1.5× short in perps, rebalanced at each daily close |
| **BEAR_OPTIONS** | USDC (puts sold) | at-the-money puts on 2× the position, ~60 days, rolled at expiry |

The bear vaults mirror the bull ones: over 2021–26 they beat spot in every 90-day downtrend but never in
an uptrend, and lost money overall (research/experiments.md #8).

The tab shows:

- **Signal:** each asset's trend after the last daily close, since when, and roughly where it would flip.
- **Vault allocation:** what each vault would buy if $100k landed right now. It is the keeper's own cycle
  (`src/domain/vaultCycle.ts`) run once on an empty book at live prices. It is a snapshot; nothing is
  tracked over time.
- **Backtest vs spot:** $10,000 in each vault and in spot since March 2021, the worst fall, the return
  for each calendar year, how often each vault beat spot in 90-day uptrends and downtrends, and how
  often it made money in downtrends.

The backtest (`src/domain/trend.ts`) replays Deribit's daily history (`public/data/trend`, refreshed with
`pnpm trend:data`): perpetual closes and actual funding since 2020, and DVOL since March 2021 to price
the options (no skew, so puts look slightly cheaper than they trade). It is a backtest, not live
results. The research is in [research/experiments.md](research/experiments.md) #7 and #8.

This is a research tool, not investment advice.

## Strategy research (`pnpm research`)

`pnpm research` prints both vaults against spot and checks the current settings against the accepted
ones in `research/accepted.json`, on the data they were accepted on. `scripts/strategy.regression.test.ts`
runs the same check with `pnpm test`. For each vault, a change fails if:
- it ends more than 1% lower,
- its worst fall is more than 2 points deeper, or
- it beats spot in uptrends or downtrends less often, by more than 3 points.

```bash
pnpm trend:data                       # refresh the Deribit history
pnpm research                         # summary and regression check
pnpm research --accept "why"          # adopt the current settings as the baseline
```

Every run is appended to `research/trials.jsonl`. Hypotheses, tests and results are written up in
[research/experiments.md](research/experiments.md). The experiment script for the trend strategies is
`scripts/experiments/trend.ts`.

## Vault contracts (`contracts/`)

A Foundry project with the L1 contracts for running the four vaults on Derive. `CuratorController` owns
the vault subaccounts and gives the keeper a session key that can only trade and mint/burn shares.
`StrategyRegistry` publishes each vault's strategy, its exposure and premium limits, and the hash of the
keeper's config, behind a 48h timelock. `DecisionLog` commits the keeper's daily decisions as Merkle
roots. These contracts are not audited and not deployed; see [contracts/README.md](contracts/README.md).

`keeper/` runs all four vaults against live data as a dry run. It keeps a paper book and a daily decision
journal and sends no orders (`pnpm keeper`); see [keeper/README.md](keeper/README.md). `watchdog/`
independently checks each vault subaccount (allowed instruments, exposure, fill quality, expiries, 24h
drawdown) and, when armed with the guardian key, revokes the keeper key and halts the vault; see
[watchdog/README.md](watchdog/README.md). The web build never imports `contracts/`, `keeper/` or `watchdog/`.

## Run

```bash
pnpm install
pnpm dev        # http://localhost:5173
pnpm test       # unit tests, including the strategy regression test
pnpm build
pnpm preview    # serve the production build, with the same /api/derive proxy
```

## Deploy

Import the GitHub repo in Vercel and keep the detected Vite defaults. `vercel.json` rewrites
`/api/derive/*` to `https://api.derive.xyz/v3/public/*`, so no serverless function or env vars are needed.

## Data sources

Everything live comes from Derive's public REST API (`https://api.derive.xyz/v3/public/<method>`, no auth).
The strategy backtest's history comes from Deribit's public API (`scripts/trendData.ts`), which reaches back further.

| Data | Method | Notes |
|---|---|---|
| Strikes and expiries | `get_all_instruments` | `instrument_type: "option"`, `expired: false`, `page_size: 1000`; inactive instruments are dropped. |
| Greeks, IV, mark, forward | `get_tickers` | `expiry_date` (YYYYMMDD) is required for options, so one call per expiry. Compact keys: `option_pricing.{d,g,v,t,r,i,bi,ai,f,m,df}`. |
| Spot price | `get_currency` | Header stat and strike-window centre. |
| Asset list | `get_all_currencies` | Currencies whose `option` field is non-null. |
| Daily closes (strategy) | `get_index_chart_data` | 150 days of daily index candles for the trend signal; today's partial candle is ignored. |
| Perp quotes (strategy) | `get_ticker`, `get_instrument` | `BTC-PERP` / `ETH-PERP`: mark, best bid/ask, hourly funding (`f`), amount step. |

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
