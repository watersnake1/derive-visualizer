# Curator: the trend strategies as Derive vaults

This package runs the five strategies as [Derive vaults](https://docs.derive.xyz/vaults/create-a-vault) through the official TypeScript SDK, [`@derivexyz/derive-ts`](https://www.npmjs.com/package/@derivexyz/derive-ts). A Derive vault is a subaccount that shareholders buy shares in. The curator trades it like any other subaccount and settles queued deposits and withdrawals by minting and burning shares. The curator does all of that here, so it needs no contracts of its own.

| Strategy | What it holds |
|---|---|
| `BULL_PERPS` | 1.5× long BTC and ETH perps on each half of NAV while that asset trends up, USDC otherwise |
| `BEAR_PERPS` | 1.5× short perps while the asset trends down |
| `BULL_OPTIONS` | at-the-money calls on 2× each half, about 60 days out, while the asset trends up |
| `BEAR_OPTIONS` | at-the-money puts on 2× each half while the asset trends down |
| `BULL_PERPS_STRADDLE` | bull perps, plus a ~30-day at-the-money straddle for 7.5% of NAV when a trend change is at least twice as strong as the median earlier change |

**The trend rule:** an asset trends up when its daily 00:00 UTC close is above both the close 20 days earlier and its 50-day average. It trends down when it is below both. Otherwise the previous state holds.

**Where the logic lives:** in `src/domain` (`trend.ts`, `overlay.ts`). The backtests, the web app and the dry-run keeper use the same code. `pnpm test` includes regression tests:
- The overlay backtest must reproduce the published $58,296 (and $47,204 without the overlay).
- A day-by-day replay of the live straddle strategy must open straddles on the same 28 days.

## Deploying a vault

You provide four things:
- the seed capital, in a funded curator subaccount;
- the fee rates;
- the deposit asset, which is also the payout asset;
- a session key.

1. **Configure.** Copy an example from `vaults/` and set:
   - `seedAmount`, the seed in the deposit asset. At least $10,000, which Derive requires.
   - `managementFeeBps`, at most 300.
   - `performanceFeeBps`, at most 5000, charged above the high-water mark in USD.
   - `depositAsset`, e.g. `USDC`. Shareholders deposit it and are paid out in it.
   - Optionally `name`, `description`, `cooldownSec`, `maxSlippageBps`, `mtmCapUsd` and `whitelistOnly`.

   The schema in `src/deploy/config.ts` rejects anything outside Derive's global limits.
2. **Set the environment on the host** (see `.env.example`):
   - `DERIVE_SESSION_KEY` and `DERIVE_OWNER_ADDRESS`. The key needs the scopes `vault:curator_create`, `vault:curator_mint_and_burn` and trading.
   - `DERIVE_FUNDING_SUBACCOUNT`.
   - `DERIVE_NETWORK` is `testnet` unless set to `mainnet`.
3. **Check the request.**
   ```bash
   pnpm curator create --config curator/vaults/my-vault.json
   ```
   It resolves the margin manager (the portfolio-margin manager of the PRIME universe that lists the strategy's instruments) and the deposit asset's address on that network. It then prints the exact request and sends nothing.
4. **Create it.**
   ```bash
   pnpm curator create --config curator/vaults/my-vault.json --yes
   ```
   This signs `createVault`, waits for the new vault id, sets the name and description, and records the vault in `curator/data/deployments.json`. Derive charges a $500 creation fee.
5. **Run it.**
   ```bash
   pnpm curator run --vault <id or STRATEGY>
   ```
   Run it on an always-on host (VM or container, not Vercel), for example under systemd with `Restart=always`.
   A cycle is every 5 minutes. If a request times out or the websocket drops, the curator closes that socket, connects and logs in again, and retries in 20 seconds. The Derive SDK leaves a timed-out socket open and does not reconnect on its own.

## What a cycle does (every 5 minutes, `src/engine/cycle.ts`)

0. **Circuit breaker check** (see below). While it is tripped, the rest of the cycle runs but the book is held in cash.
1. **Read** the vault row (NAV, share price, total shares), the vault subaccount (positions, deposit-asset cash, margin surplus) and the markets. If Derive cannot price the vault, nothing is settled or traded that cycle.
2. **Deposits:** mint queued deposits first-in first-out at Derive's `simulated_share_price_usd`. A deposit that would take NAV past `mtmCapUsd` is rejected, which releases the holder's funds. Deposits go first because their cash can fund withdrawals.
3. **Size the book** for the shares that will remain after queued withdrawals, and run the strategy:
   - At each new daily close, targets are set from NAV, as in the backtest.
   - Between closes, targets follow the share count, so flows resize the book pro rata. Price moves alone never cause a trade.
4. **Trade** to the targets with immediate-or-cancel limit orders at the touch:
   - The cap is 0.3% past the mark for perps and 2 vol points for options.
   - Reductions go first.
   - Changes under 2% of a target are skipped.
   - Expired options are left to Derive's cash settlement.
5. **Withdrawals:** burn them first-in first-out as far as the cash and 80% of the margin surplus allow. Whatever cannot be paid waits for the next cycle, after the unwind.

A withdrawal still queued after 7 days raises a warning in the journal; Derive requires processing within 14 days.

Positions and NAV always come from Derive. `curator/data/<network>-<vault>/memory.json` holds only the strategy's own memory: the trend state, the last targets and share count, and open straddles. Each cycle's decisions, orders, mints and burns go to `journal/<day>.jsonl`.

## Circuit breaker (`src/engine/breaker.ts`)

This is an emergency stop for a catastrophic move against the book, like a stock-exchange circuit breaker.

**When it trips.** It is checked at the start of every cycle and every minute in between (`--breaker-check <seconds>`, default 60; `0` checks at cycle starts only):

| Strategies | Trips when any traded asset is… |
|---|---|
| BULL_PERPS, BULL_OPTIONS, BULL_PERPS_STRADDLE | **20% or more below its 24-hour high and** its DVOL is **at least 1.5×** its 24-hour low |
| BEAR_PERPS, BEAR_OPTIONS | **25% or more above its 24-hour low** (price alone) |

- If DVOL cannot be read, the bull rule falls back to a 25% drop alone and the cycle log warns about it.
- One asset tripping trips the whole book.

**What happens when it trips.**
1. Every position is closed: perps, calls, puts and open straddles. The orders are immediate-or-cancel and reduce-only, at emergency limits (2% past the mark for perps, 10 vol points for options).
2. It tries up to five times, 3 seconds apart, re-reading the book and quotes each time. Anything still open is retried at every check. An option with no bid can stay open until a bid appears or it settles.
3. On a plain subaccount, only the strategy's own BTC/ETH positions are closed.
4. **Halt:** nothing is bought for at least 24 hours, and until the trigger no longer holds.
5. **Resume:** the strategy re-enters at the first daily close after that, following its trend signal as usual. Perps are sized from NAV, calls or puts are bought if the trend is on, and the straddle overlay starts with no straddle open.

While it is halted, vault deposits and withdrawals keep settling (the vault is all cash). The state is kept in `memory.json` under `breaker`. `pnpm curator status` and every cycle line show it. A trip, the end of the halt and the re-entry are all journaled as `breaker` events.

**Data.**
- Price: Derive's own index, as 5-minute candles over the last 24 hours (`public/get_index_chart_data`).
- Vol: Deribit's 30-day implied-vol index, DVOL (`public/get_volatility_index_data`, hourly; no keys). DVOL exists for BTC and ETH, the only assets the strategies trade. Derive has no vol index of its own.
- An asset whose candles are missing or more than 20 minutes old gives no reading, and cannot trip.

**Calibration** (hourly BTC and ETH data, March 2021 to January 2027):
- The bull rule would have tripped about once a year: BTC twice and ETH five times, in the LUNA, FTX, August 2024, February 2025 and December 2026 crashes.
- DVOL never doubled within a day in that history (the most was 1.88×), so a 2× vol rule would never have fired.
- Squeezes do not come with vol spikes: DVOL was 1.0–1.4× its 24-hour low on the largest rallies. So the bear rule uses price alone. It would have tripped BTC twice and ETH seven times.

**What it costs.** In that history the bull-side trips mostly sold near the bottom: price was higher a day later in 17 of 21 drops of 20% or more. The breaker is insurance against a collapse that keeps going. The short halt and the return at the next close are what keep that cost small.

## Running on a plain subaccount (testing)

For testing a strategy with real orders before creating a vault, or with less than a vault's $10k seed, run it on an ordinary subaccount of your account. No vault, shares or deposit and withdrawal queues are involved:

```bash
pnpm curator run --subaccount <id> --strategy BEAR_PERPS --once --plan   # see what it would send
pnpm curator run --subaccount <id> --strategy BEAR_PERPS                 # trade every 5 minutes
pnpm curator run --paper BEAR_PERPS --plain --seed 200 --once            # the same on a simulated subaccount
```

It needs `DERIVE_SESSION_KEY` and `DERIVE_OWNER_ADDRESS` (with trading scope) but no funding subaccount. Each cycle reads the subaccount, runs the strategy and trades to its targets with the same orders as the vault cycle (`runSubaccountCycle` in `src/engine/cycle.ts`). The differences from a vault:

- **Sizing.** At each daily close the strategy sizes on the subaccount's whole mark-to-market value, then holds that book until the next close. Transfers in or out between closes change nothing until the next close.
- **Dedicate the subaccount to one strategy.** Positions on the assets the strategy trades (any `BTC-…` or `ETH-…` instrument) are treated as its own and traded to its targets. Positions on other assets are logged and left alone.
- **Minimum order sizes.** An order smaller than Derive's minimum (0.01 BTC and 0.1 ETH on perps) is skipped and logged. At small balances a leg may never open. For example, at $200 bear perps only shorts about 0.1 ETH, and every later change is a whole lot, so the strategy enters and exits in fixed lots.
- **Memory.** Kept per subaccount and strategy, in `curator/data/<network>-sub<id>-<STRATEGY>/`.

## Without keys

```bash
pnpm curator strategies                       # what each strategy does
pnpm curator market --network testnet         # live public data through the SDK
pnpm curator run --paper BULL_PERPS_STRADDLE --once --deposit 50000 --withdraw 20000
pnpm curator run --vault <id> --strategy BULL_PERPS --plan   # plan orders without sending (needs keys to read the subaccount)
```

`--paper` runs any strategy against live public market data on a simulated vault, kept in `curator/data/paper-…/paper.json`:
- fills at the touch plus Derive's fees;
- funding;
- option settlement;
- a deposit and withdrawal queue.

## Files

| Path | Role |
|---|---|
| `src/strategies/` | One pure module per strategy: memory, NAV, shares and markets in, target positions out |
| `src/engine/` | The vault cycle (queues, sizing, orders), the plain-subaccount cycle, the order planner and the circuit breaker |
| `src/exchange/dvol.ts` | Deribit DVOL for the circuit breaker |
| `src/exchange/derive.ts` | The SDK: market data via `client.send` into the shared loader, vault and subaccount reads, `mintShares`, `burnShares`, `rejectDepositRequest`, `orders.place` |
| `src/exchange/paper.ts` | The simulated vault for `--paper` and the tests |
| `src/exchange/vaultAction.ts` | Reads the amount or shares out of a queued request's signed action |
| `src/deploy/` | Config schema with Derive's global limits; manager and asset resolution; `createVault` |
| `vaults/*.example.json` | One deploy config per strategy |

## Not done yet

- **Accounts and keys.** Accounts, session keys and the funding subaccount are set up outside this package.
- **Watchdog and old contracts.** The watchdog (`watchdog/`) and the L1 contracts (`contracts/`) are untouched and not used here. The watchdog would need adapting to vault ids and session-key revocation.
- **Live-key testing.** Nothing here has been run with keys against a live vault yet. Do the first runs on testnet.
