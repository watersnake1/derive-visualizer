# Watchdog

An independent monitor for the vault subaccounts. It runs on a different host from the keeper, with its own key (the controller's `GUARDIAN_ROLE`).

It looks only at what Derive reports for each subaccount: `margin_watch`, plus the subaccount's fills from `get_trade_history`. It never reads the keeper's state, so a keeper bug or a stolen keeper key still shows up. When the registry is configured, it reads each vault's subaccount, strategy, assets and exposure limit from `StrategyRegistry.params`. Otherwise it uses `TREND_PERPS_SUBACCOUNT` / `TREND_OPTIONS_SUBACCOUNT` and the vaults in `src/domain/vaults.ts`.

| Check | Trips when |
|---|---|
| allowlist | Perps vault: anything but long BTC/ETH perps. Options vault: anything but long BTC/ETH calls. Either: collateral other than USDC. |
| exposure | Perps vault: perp notional above 1.25× the registry limit (1.5× NAV, so trips above 1.875×). The headroom covers price moves between daily rebalances. |
| expiry | A call runs more than 80 days out (the strategy buys at most 75) |
| fill | An option fill more than 6 vol pts worse than Derive's mark, or a perp fill more than 0.5% worse |
| drawdown | Subaccount value more than 40% below its trailing 24h high. Wide on purpose: at 1.5× a −25% day is −37%, and tripping in a crash would stop the keeper from selling. |

By default it only alerts. With `--arm`, the first critical finding sends `CuratorController.emergencyRevoke(keeperKey)`, which revokes the key and pauses renewals. If the registry is set, it also sends `StrategyRegistry.halt(vault)`. It trips once per vault, and only the Safe, through the timelock, can unpause.

```bash
pnpm watchdog --once --subaccount 123282 --vault TREND_OPTIONS   # watch any subaccount with that vault's rules, alert only
pnpm watchdog                                           # the vaults, every 60 s
pnpm watchdog --arm                                     # trip on critical findings
```

## Env

| Var | Use |
|---|---|
| `REGISTRY_ADDRESS`, `L1_RPC_URL` | Read targets from the registry; halt on trip |
| `TREND_PERPS_SUBACCOUNT`, `TREND_OPTIONS_SUBACCOUNT` | Fallback targets |
| `GUARDIAN_PRIVATE_KEY`, `CONTROLLER_ADDRESS`, `KEEPER_KEY_ADDRESS` | Needed for `--arm`. Set them on the watchdog host only, never in the repo. |
| `WATCHDOG_DATA_DIR` | NAV history and trip state (default `watchdog/data`, gitignored) |

## Verified

The armed path has been run end to end on a local anvil chain:
1. Deploy through `script/Deploy.s.sol`, with the mock ActionManager standing in for Derive.
2. Authorize a keeper key through the timelock.
3. Let the watchdog trip on a live Derive subaccount.

The controller submitted `SET_SESSION_KEY` with expiry 0, paused, and cleared the grant. A second armed run did not re-trip.

**Not covered yet:** a keeper heartbeat check (the keeper doesn't publish one), and ageing withdrawal requests (the vault withdrawal-queue fields aren't parsed). Both belong with live execution.
