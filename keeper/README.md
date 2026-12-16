# Keeper (dry run)

Runs the two trend vaults. It uses the same domain code as the web app, so it makes the same decisions the strategy tab shows:

| Step | Code |
|---|---|
| Trend signal | `trendState` / `regimeFor` from `src/domain/trend.ts` |
| Targets | `perpTarget`, `callQty` and `pickCall` from `src/domain/trend.ts` |
| One cycle | `runCycle` from `src/domain/vaultCycle.ts` |
| Live data | `loadTrendMarket` from `src/api/trendMarket.ts` (the same loader the tab uses) |

**It sends no orders.** Every cycle (5 minutes) it marks a paper book: perp P&L and funding, call marks, and settlement of expired calls. Once per UTC day, after the 00:00 close, it reads the trend and trades the paper book to the target:
- **TREND_PERPS:** 1.5× of each half in perps while that asset trends up, flat otherwise.
- **TREND_OPTIONS:** buys at-the-money calls on 2× the half when the trend turns up, about 60 days out. It rolls them at expiry and sells them when the trend turns down.

Fills are at the touch (ask to buy, bid to sell) plus Derive's fees. Every decision goes to a daily journal, and that forward record is what the go-live gate is judged on. `--live` refuses to start: placing orders needs Derive order signing with the vault session key, and the gates in [../contracts/README.md](../contracts/README.md) come first.

```bash
pnpm keeper                                    # both vaults, a cycle every 5 minutes
pnpm keeper --once --vault TREND_OPTIONS       # one cycle
pnpm keeper --root --vault TREND_PERPS --day 2026-12-16   # that day's DecisionLog root
pnpm keeper:config [--json]                    # paramsHash per vault (and the canonical JSON)
```

Run it from the repo root on an always-on host (VM or container), not Vercel, for example under systemd:

```ini
[Service]
WorkingDirectory=/srv/derive-visualizer
ExecStart=/usr/bin/pnpm keeper
Restart=always
Environment=KEEPER_DATA_DIR=/var/lib/keeper
```

## Files

| File | Role |
|---|---|
| `src/domain/vaults.ts` | TREND_PERPS and TREND_OPTIONS: BTC/ETH 50/50 on manager 5, the strategy, and the exposure and premium limits the registry publishes. Lives in `src/domain` so the strategy tab shows the same vaults. |
| `config.ts` | Canonical config JSON: the signal, the vault's own strategy settings, weights, limits and fees. Its keccak256 is the registry's `paramsHash`. Each vault's hash covers only its own strategy. |
| `src/domain/vaultCycle.ts` | One cycle as a pure function: mark the book, read the signal after a new daily close, trade to the target, record. |
| `market.ts` | Live Derive data in Node: 150 daily index closes, the perp quote, and for the options vault the chain in the 45–75 day window plus the expiries it holds. |
| `store.ts` | `keeper/data/<VAULT>/state.json` (the paper book, written atomically) and `journal/<day>.jsonl`, one canonical-JSON decision per line. |
| `merkle.ts` | Daily root over journal lines, matching `DecisionLog.verify`. A shared test vector is checked on both sides. |
| `registry.ts` | Optional read-only `canTrade` check. With `REGISTRY_ADDRESS` and `L1_RPC_URL` set, a hash mismatch stops the cycle. A halt lets the book shrink but not grow. |

A state file from the earlier option-book keeper (version 1) is refused with a message: delete it to start a fresh paper book.

## Env

All env vars are optional, and none of them are secrets.

| Var | Effect |
|---|---|
| `KEEPER_NAV` | Starting paper NAV per vault, default 10000 |
| `KEEPER_DATA_DIR` | Where the books and journals are written |
| `REGISTRY_ADDRESS`, `L1_RPC_URL` | Enable the on-chain params check |

No private keys are read. Posting roots on-chain and placing orders are future steps that need keys held on the service host only.
