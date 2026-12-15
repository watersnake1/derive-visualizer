# Keeper (dry run)

Runs the strategy tab's sleeves for the two vaults. It uses the same domain code as the web app, so it makes the same decisions the tab shows:

| Step | Code |
|---|---|
| Signals | `computeSignals` from `src/domain/signals.ts` |
| Proposals | `proposalsFor` and `relativeValue` from `src/domain/sleeves.ts` |
| Ticket checks and risk limits | `buildTicket` from `src/domain/ticket.ts` |
| Price-based exits | `markPosition` from `src/domain/paper.ts` |
| Signal-based exits | `EXITS`, via `signalExits` in `src/domain/vaultCycle.ts` (the same exits the backtest applies) |

**It sends no orders.** Each cycle it marks a paper book, opens trades whose signal is on and whose ticket checks all pass, and closes trades whose exit fires. It writes every decision to a daily journal, and that forward record is what the 8-week go-live gate is judged on. `--live` refuses to start: placing orders needs Derive order signing with the vault session key, and the gates in [../contracts/README.md](../contracts/README.md) come first.

```bash
pnpm keeper                              # both vaults, a cycle every 5 minutes, plus the daily recorder
pnpm keeper --once --vault RWA           # one cycle
pnpm keeper --root --vault PRIME --day 2026-12-15   # that day's DecisionLog root
pnpm keeper --fills [--days 30]          # would resting at the model price have filled?
pnpm keeper:config [--json]              # paramsHash per vault (and the canonical JSON)
```

Run it from the repo root on an always-on host (VM or container), not Vercel, for example under systemd:

```ini
[Service]
WorkingDirectory=/srv/derive-visualizer
ExecStart=/usr/bin/pnpm keeper
Restart=always
Environment=KEEPER_DATA_DIR=/var/lib/keeper
```

### Daily recorder

Once per UTC day the keeper runs the history recorder (`pnpm record --days 3`) for all 12 assets on its host. The recorder refreshes the surface, the flow and, new, a **quote snapshot**: the near-the-money bid–ask spread in vol points (3–14 days and 15–45 days), how many options are quoted on both sides, and the size at the touch. Backtests assume a flat spread; these snapshots are the measured one. Nothing is committed from the host. Set `KEEPER_NO_RECORD=1` to skip it.

### Fill measurement (shadow orders)

The paper book assumes every order crosses the spread. Each leg the keeper opens or closes also gets a **shadow order** at the patient price: the model price for entries, Derive's mark for exits. It is kept for up to 24 hours. A shadow buy counts as filled once the tape prints at or below its price, or the ask comes down to it; a sell, the reverse. Each outcome is a `fill` record in the journal with the wait and the spread it would have saved, and `--fills` summarises the fill rate per vault, asset and stage. That says whether resting orders are a realistic way to stop paying the spread.

## Files

| File | Role |
|---|---|
| `src/domain/vaults.ts` | PRIME (BTC, ETH; manager 5) and RWA (NVDA, ANT, US500, US100, XAUT, WTI; manager 8). Pairs are limited to each universe; sizing and limits come from `DEFAULT_SETTINGS` and `LIMITS`; each asset is its own concentration bucket. Lives in `src/domain` so the strategy tab can show the same vaults. |
| `config.ts` | Canonical config JSON: thresholds, exits, fees, sizing, limits, assets. Its keccak256 is the registry's `paramsHash`. |
| `src/domain/vaultCycle.ts` | One cycle as a pure function: shadow orders resolve, exits run, then entries, then a summary record. |
| `market.ts` | Live Derive data in Node: the chain (`scripts/chain.ts`), SVI feeds, 24h trades, history file. |
| `store.ts` | `keeper/data/<VAULT>/state.json` (the book, written atomically) and `journal/<day>.jsonl`, one canonical-JSON decision per line. |
| `merkle.ts` | Daily root over journal lines, matching `DecisionLog.verify`. A shared test vector is checked on both sides. |
| `registry.ts` | Optional read-only `canTrade` check. With `REGISTRY_ADDRESS` and `L1_RPC_URL` set, a hash mismatch stops the cycle, and a halt allows exits only. |

## Env

All env vars are optional, and none of them are secrets.

| Var | Effect |
|---|---|
| `KEEPER_NAV` | Paper NAV per vault, default 10000 |
| `KEEPER_DATA_DIR` | Where the books and journals are written |
| `REGISTRY_ADDRESS`, `L1_RPC_URL` | Enable the on-chain params check |

No private keys are read. Posting roots on-chain and placing orders are future steps that need keys held on the service host only.
