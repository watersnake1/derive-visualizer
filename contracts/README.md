# Vault contracts

L1 contracts for running the four trend vaults on Derive, all on manager 5: BULL_PERPS (long BTC/ETH perps), BULL_OPTIONS (BTC/ETH calls), BEAR_PERPS (short BTC/ETH perps) and BEAR_OPTIONS (BTC/ETH puts). **Not audited and not deployed.** Real capital is gated on the go-live checks at the bottom.

## Why these contracts are small

On Derive v3 a vault is not a contract. It is a subaccount with share accounting, held in Derive's off-chain engine and settled to Ethereum through zk proofs. Shares, NAV, fees and margin all live there. What an L1 contract *can* control is who holds the keys:

- the contract owns the vault subaccounts;
- it acts only through Derive's `OnchainActionManager` (`submit(SET_SESSION_KEY, …)`, `depositToNewSubaccount`);
- the keeper trades with a session key the contract authorised, with narrow scopes and a short expiry.

So these contracts enforce *who may do what, for how long, and with what notice*. They do not check individual trades. That job falls to the watchdog, the public decision log and the narrow key scopes.

```
Safe ──schedule/execute──► TimelockController (48h, no admin) ──GOVERNOR_ROLE──┐
Guardian key (watchdog) ──GUARDIAN_ROLE: revoke, pause, halt (instant)─────────┤
Operator key ──OPERATOR_ROLE: renew keeper key with approved scopes────────────┤
                                                                               ▼
       CuratorController ── owns subaccounts ──► Derive OnchainActionManager (L1)
       StrategyRegistry  ── params + config hash the keeper must match
       DecisionLog       ── one write-once Merkle root per vault per day
```

## Contracts

| Contract | Does | Guards |
|---|---|---|
| `CuratorController` | Owns the vault subaccounts; funds them; sets and revokes session keys; sweeps L1 funds | Keeper scopes limited to {5 perp, 6 option, 10 RFQ option, 19 vault mint/burn}. Only registered subaccounts, never an empty list (Derive reads empty as "all"). Keeper keys last ≤ 7 days, temporary keys ≤ 1 day. Admin, key-management and cross-owner transfer scopes are never granted. The guardian can revoke and pause instantly; only the governor unpauses. No upgradeability. |
| `StrategyRegistry` | Per-vault params: subaccount, manager, strategy (1 long perps, 2 calls, 3 short perps, 4 puts), exposure limit and premium-per-roll limit in bps, asset list, `paramsHash` of the keeper's full config | Bounds: exposure ≤ 2× NAV; options premium ≤ 50% of NAV per roll, perps none. Changes only via the timelock. The guardian can `halt`; only the governor can `resume`. The keeper calls `canTrade(vault, localHash)` each cycle. |
| `DecisionLog` | `postBatch(vault, day, root, uri)` for the keeper's daily decisions | Write-once per day; no future days. Leaves follow OZ `StandardMerkleTree` (`keccak256(bytes.concat(keccak256(record)))`). `verify()` lets anyone check a record against the root. |

## Session-key encoding

`submit(51, abi.encode(address key, uint256 expiry, uint256[] scopes, uint256[] subaccountIds))`. Revoking sends expiry 0 with empty arrays, which covers all subaccounts. The tests assert the exact bytes for both.

## Usage

```bash
cd contracts
forge soldeer install          # OpenZeppelin 5.1.0, forge-std 1.9.4 (pinned in soldeer.lock)
forge test

# Sepolia (testnet ActionManager is the default). No keys in env files:
# use a keystore account or a hardware wallet.
SAFE=0x… GUARDIAN=0x… OPERATOR=0x… REPORTER=0x… \
  forge script script/Deploy.s.sol --rpc-url $SEPOLIA_RPC_URL --account deployer --broadcast
```

Launch, all governor steps going through the timelock:

1. Fund the controller with USDC, then call `fundNewAccount(usdc, deriveUsdc, amount, 5)` once for each vault.
2. Read the new subaccount ids from the Derive API, check their owner is the controller, then call `setSubaccount(id, true)`.
3. Create each vault with `authorizeTemporaryKey(key, expiry, [18], [id])` (VaultCuratorCreate), using immutable fees and a cooldown.
4. Set the registry params (`pnpm keeper:config` prints each vault's hash and limits). Then authorise one keeper key per vault with only the scopes its strategy needs: `[5,19]` for a perps vault and `[6,10,19]` for an options vault, e.g. `authorizeKeeper(bearPerpsKey, expiry, [5,19], [bearPerps])`. Set the expiry relative to the end of the timelock delay.
5. From then on the operator calls `renewKeeper` weekly. The watchdog holds the guardian key.

## Open items (verify on testnet before mainnet)

- **Contract as curator.** Does a vault created by a key the contract authorised show the contract as `curator`?
- **Revoke semantics.** Does expiry 0 with empty arrays revoke the key everywhere, as assumed?
- **Top-ups.** Topping up an existing subaccount from L1 is not wired in. Only `depositToNewSubaccount` is in Derive's published examples.
- **Escape hatch.** The withdrawal-outbox ABI for when Derive's operator is offline is not documented here yet.

## Go-live checks

- Testnet end to end, including a watchdog revoke that takes effect.
- A forward record from the keeper's dry run long enough to include at least one trend change per asset, with fills and funding close to what the backtest assumes. The backtest (research/experiments.md #7) beats spot over 2021–26 mainly by sitting out crashes. It still fell 69–72% at worst, and it trailed spot badly in 2024.
- An external Solidity review of a frozen commit.
- Then mainnet with a small, whitelist-only vault.
