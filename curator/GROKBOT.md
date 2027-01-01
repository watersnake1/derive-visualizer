# Grokbot: run a trend strategy on your own Derive subaccount

These instructions take you from a funded wallet to a bot trading one of this repo's strategies on Derive. You will trade your own money in an ordinary Derive subaccount. No vault is involved, so skip every `create` and `--vault` command you see elsewhere in the repo.

The path:

1. Install the repo.
2. Deposit USDC. The first deposit creates your Derive account and its first subaccount.
3. Create a session key that can trade that subaccount and do nothing else.
4. Print the orders the strategy would send, send them once, then leave it running.

Do the whole thing on **testnet** first, then repeat it on mainnet.

## Rules

- **Mainnet spends real money.** Before any mainnet command with `--yes`, and before starting the bot on mainnet, get your operator's explicit approval of the strategy and the amount.
- **Never print, log, commit or send a private key.** That covers the owner key and the session key. The files in `~/derive` hold both.
- **One strategy per subaccount, one process per subaccount.** The bot treats every BTC and ETH position in its subaccount as its own and will trade it to its targets.
- **If a deposit seems stuck, do not send another.** Check it with `accounts.ts` (step 5).
- **If something fails in a way this file does not cover, stop and report the exact error.** Do not change the strategy code to get past it.

## Words used here

| Term | Meaning |
|---|---|
| Owner wallet | The wallet you already have. It owns the Derive account. Its key signs the deposit, the session key and withdrawals. |
| Subaccount | A numbered trading balance inside your Derive account, e.g. `12345`. |
| Session key | A new key the owner authorises for the bot. Here it can trade one subaccount for 30 days. It cannot withdraw or transfer. |
| Manager | Derive's margin rules for a subaccount. Use manager `1` (standard margin), which trades BTC and ETH perps and options. |

## 1. What you need

| | Testnet | Mainnet |
|---|---|---|
| Chain the money is on | Sepolia (chain 11155111) | Ethereum mainnet (chain 1) |
| Gas | Sepolia ETH, from a faucet such as https://cloud.google.com/application/web3/faucet/ethereum/sepolia | ETH |
| USDC | Derive's test USDC `0x73Efab09362052D26FB93A730Be4F8a5EdC833af`, free to mint in step 4 | USDC `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48` |
| RPC URL | `https://sepolia.drpc.org` works | Your own provider, or `https://1rpc.io/eth` |

If your funds are on another chain (Base, Arbitrum, Solana and so on), bridge them to Ethereum mainnet first. The deposit script only spends USDC on the chains above.

You also need:

- the owner wallet's private key, in a form a script can sign with;
- an always-on Linux or macOS machine with git and Node 22.

### Choose a strategy and an amount

| Strategy | What it does | Suggested minimum |
|---|---|---|
| `BEAR_PERPS` | Short BTC and ETH perps, 1.5× on each half, while that asset trends down | $650 |
| `BULL_PERPS` | Long BTC and ETH perps, 1.5× on each half, while that asset trends up | $650 |
| `BEAR_OPTIONS` | Buys 45–75 day puts on 2× each half while that asset trends down | $500 |
| `BULL_OPTIONS` | Buys 45–75 day calls on 2× each half while that asset trends up | $500 |
| `BULL_PERPS_STRADDLE` | `BULL_PERPS`, plus a straddle worth 7.5% of the account after an unusually strong trend change | $1,200 |

- "Trending up" means the daily close is above both the close 20 days ago and the 50-day average. "Trending down" means below both.
- **The minimums come from Derive's smallest order: 0.01 BTC or 0.1 ETH.** They were worked out on 2026-12-21, with BTC near $45,000 and ETH near $1,470, and rise with the price of BTC. Below them the bot skips the BTC side and trades only ETH.
- **Having no position is normal.** A bull strategy holds only USDC while both assets trend down, and a bear strategy does the same while both trend up. Straddles are rare: 28 in the 2021–2026 backtest.

The examples below use `BEAR_PERPS` and 700 USDC. Substitute your own.

## 2. Install

```bash
npm install -g pnpm@9        # skip if you have pnpm 9
cd ~
git clone https://github.com/watersnake1/derive-visualizer.git
cd derive-visualizer
git checkout curator-subaccount-mode   # if this branch no longer exists, it was merged: stay on main
pnpm install --frozen-lockfile
```

Check the install. None of these need a key:

```bash
grep -c runSubaccountCycle curator/src/engine/cycle.ts     # must print 1 or more
pnpm curator market --network testnet                      # BTC and ETH prices from Derive
pnpm curator run --paper BEAR_PERPS --plain --seed 700 --once   # one simulated cycle, no real orders
```

The rest of this file assumes the repo is at `~/derive-visualizer`.

## 3. Create the settings file and scripts

### Settings

```bash
mkdir -p ~/derive && chmod 700 ~/derive
cat > ~/derive/setup.env <<'EOF'
DERIVE_NETWORK=testnet
RPC_URL=https://sepolia.drpc.org
OWNER_PRIVATE_KEY=0xREPLACE_ME
EOF
chmod 600 ~/derive/setup.env
```

Replace `0xREPLACE_ME` with the owner wallet's private key by editing the file, so the key stays out of your shell history. Only the setup scripts read this file. The running bot never sees the owner key.

### Launchers

```bash
cat > ~/derive/setup.sh <<'EOF'
#!/usr/bin/env bash
# usage: ~/derive/setup.sh <script.ts> [--yes]      (uses the owner key)
set -euo pipefail
set -a; . "$HOME/derive/setup.env"; set +a
cd "$HOME/derive-visualizer/curator"
exec npx tsx "data/setup/$1" "${@:2}"
EOF
cat > ~/derive/bot.sh <<'EOF'
#!/usr/bin/env bash
# usage: ~/derive/bot.sh <network>-<subaccount id> <STRATEGY> [--once] [--plan]      (uses the session key)
set -euo pipefail
set -a; . "$HOME/derive/$1.env"; set +a
cd "$HOME/derive-visualizer"
exec pnpm -s curator run --subaccount "${1##*-}" --strategy "$2" "${@:3}"
EOF
cat > ~/derive/flatten.sh <<'EOF'
#!/usr/bin/env bash
# usage: ~/derive/flatten.sh <network>-<subaccount id> <STRATEGY> [--yes]      (uses the session key)
set -euo pipefail
set -a; . "$HOME/derive/$1.env"; set +a
export SUBACCOUNT_ID="${1##*-}" STRATEGY="$2"
cd "$HOME/derive-visualizer/curator"
exec npx tsx data/setup/flatten.ts "${@:3}"
EOF
chmod 700 ~/derive/*.sh
```

### Setup scripts

Create the folder, then save each script from the [appendix](#appendix-the-setup-scripts) into it under the name shown there:

```bash
mkdir -p ~/derive-visualizer/curator/data/setup
```

Git ignores that folder. The scripts must live there because they use the repo's installed packages. There are seven: `lib.ts`, `accounts.ts`, `mint-testnet-usdc.ts`, `deposit.ts`, `session-key.ts`, `flatten.ts` and `withdraw.ts`.

Check that they load:

```bash
~/derive/setup.sh accounts.ts
```

A wallet that has never used Derive prints `0 subaccounts on testnet: none (the first deposit creates one)`.

## 4. Testnet only: mint test USDC

The wallet needs a little Sepolia ETH first.

```bash
AMOUNT_USDC=5000 ~/derive/setup.sh mint-testnet-usdc.ts
```

It prints the wallet's balances before and after. If the mint fails for a reason other than missing gas, connect the wallet at https://testnet.app.derive.xyz, click **Deposit**, and mint USDC there.

## 5. Deposit and create the subaccount

Print the plan first. This sends nothing:

```bash
AMOUNT_USDC=700 ~/derive/setup.sh deposit.ts
```

Check the wallet address, the network and the amount. Then send it:

```bash
AMOUNT_USDC=700 ~/derive/setup.sh deposit.ts --yes
```

This sends up to two transactions, a USDC approval and the deposit. It then waits for Derive to credit the money, usually about 2 minutes, and ends with your new subaccount's number:

```
SUBACCOUNT_ID=12345
```

Write that number down. **If the script stops or times out after `deposit mined`, the money has already left the wallet, so do not run it again.** Run `~/derive/setup.sh accounts.ts` every few minutes until the new subaccount appears. The same command shows deposits still being credited.

## 6. Create the bot's session key

```bash
SUBACCOUNT_ID=12345 ~/derive/setup.sh session-key.ts
```

This writes `~/derive/testnet-12345.env` with the three settings the bot needs: the network, the owner address and the session key.

The key expires after 30 days. Add `KEY_DAYS=60` in front of the command for a longer life. Record the expiry date it prints, because the bot stops being able to trade at that moment.

## 7. Run the strategy

**Print the orders without sending them:**

```bash
~/derive/bot.sh testnet-12345 BEAR_PERPS --once --plan
```

The output looks like this (figures are illustrative):

```
2026-12-21 14:13:22 [testnet-sub12345-BEAR_PERPS] subaccount 12345 · value $700.00 · cash $700.00 · no positions · trend BTC down, ETH down · new close
  signal BTC starts down: 20-day return -25.2%, close -27.2% vs its 50-day average (close of 2026-12-20)
  target BTC trend down: short 0.01164 BTC-PERP (1.5× its half of NAV)
  order  would sell 0.0116 BTC-PERP (limit 44947.8, 0 → -0.0116400)
```

Before going on, check that:

- the value matches your deposit;
- the direction is right: `BEAR_PERPS` sells perps, `BULL_PERPS` buys them, and the options strategies only buy;
- each side is worth about 0.75 × the account value for the perps strategies.

**Send the orders once:**

```bash
~/derive/bot.sh testnet-12345 BEAR_PERPS --once
```

Look for `filled` on each order line. Confirm the positions with `~/derive/setup.sh accounts.ts`.

**Leave it running.** It runs a cycle every 5 minutes:

```bash
tmux new -d -s derive-12345 '~/derive/bot.sh testnet-12345 BEAR_PERPS 2>&1 | tee -a ~/derive/testnet-12345.log'
```

`tmux attach -t derive-12345` shows it live; press Ctrl-b then d to leave it running. tmux does not survive a reboot. After one, start the bot again with the same command.

### What it does while running

- **New targets once a day.** After each 00:00 UTC close it re-reads the trend and resizes to the account's current value. Most other cycles send no orders.
- **Partial fills.** Orders fill at once or cancel. The bot tries again for the rest on the next cycle.
- **Money you add or remove** is taken into account at the next daily close.
- **Circuit breaker.** Every minute it checks for a crash against the strategy.
  - **Bull strategies:** BTC or ETH 20% or more below its 24-hour high, with Deribit's implied-vol index (DVOL) 1.5× or more its 24-hour low.
  - **Bear strategies:** BTC or ETH 25% or more above its 24-hour low.
  - **When it trips:** it closes every BTC/ETH position in the subaccount to cash, halts for at least 24 hours, then resumes by itself at the next 00:00 UTC close.
- **Restarts are safe.** Positions are read from Derive each cycle. The bot's own memory is in `curator/data/testnet-sub12345-BEAR_PERPS/`. Do not delete that folder while positions are open.

## 8. Monitor it

| Check | How |
|---|---|
| Latest cycles | `tail -n 30 ~/derive/testnet-12345.log` |
| Balance and positions at Derive | `~/derive/setup.sh accounts.ts` |
| Full record of decisions and orders | `~/derive-visualizer/curator/data/testnet-sub12345-BEAR_PERPS/journal/<day>.jsonl` |

Check at least once a day, shortly after 00:00 UTC. Tell your operator about:

- any line containing `cycle failed`, or an order that `failed`, for more than three cycles in a row;
- no new log line for 15 minutes;
- a position that does not match the last `target` lines (unless the breaker is halted: then the positions should be empty);
- any `breaker` line, above all `TRIPPED`, or `still open after 5 attempts`;
- a session key within 5 days of expiring.

The circuit breaker is not a stop-loss. It only trips on a crash or squeeze of 20–25% within a day, about once a year. Perps at 1.5× can still lose a large part of the account over a slower move against the position. The bull perps strategy fell 72% from its peak at its worst in the 2021–2026 backtest.

## 9. Stop, close and withdraw

**Stopping the bot does not close its positions.** To exit fully:

```bash
tmux kill-session -t derive-12345                        # 1. stop the bot
~/derive/flatten.sh testnet-12345 BEAR_PERPS             # 2. print the closing orders
~/derive/flatten.sh testnet-12345 BEAR_PERPS --yes       #    send them
~/derive/setup.sh accounts.ts                            # 3. confirm "no positions"
SUBACCOUNT_ID=12345 AMOUNT_USDC=600 ~/derive/setup.sh withdraw.ts         # 4. print the withdrawal
SUBACCOUNT_ID=12345 AMOUNT_USDC=600 ~/derive/setup.sh withdraw.ts --yes   #    send it
```

- Stop the bot before closing, or it will reopen the positions on its next cycle. Restarting it later reopens them too.
- If a closing order fills only partly, run the `--yes` command again.
- The withdrawal goes to the owner wallet on Ethereum (Sepolia on testnet). Derive charges a $1 fee, so leave at least that much in the subaccount. It does not arrive instantly.

## 10. Move to mainnet

Go ahead once testnet has filled orders, passed at least one 00:00 UTC close without errors, and been closed out with step 9. Get your operator's approval of the strategy and the amount.

1. In `~/derive/setup.env`, set `DERIVE_NETWORK=mainnet` and `RPC_URL` to an Ethereum mainnet endpoint.
2. Run `~/derive/setup.sh accounts.ts` and check that it says `mainnet`.
3. Repeat steps 5 to 9, skipping the mint. Your mainnet subaccount has a different number, and the bot's settings file is `~/derive/mainnet-<id>.env`. Use `mainnet-<id>` wherever the examples say `testnet-12345`.

The scripts compare the RPC's chain with the network and refuse to run if they differ.

## 11. Other tasks

**Renew the session key.** Stop the bot, run step 6 again for the same subaccount, and start the bot. The settings file is replaced with the new key. The old key keeps working until it expires.

**Run a second strategy.** Run step 5 again to make another subaccount, then steps 6 and 7 with its number. Each strategy needs its own subaccount, session key and tmux session.

**Update the code.** Stop the bot, run `git pull && pnpm install --frozen-lockfile` in the repo, print a `--once --plan` cycle, then start it again.

## 12. Troubleshooting

| Message | Cause and fix |
|---|---|
| `RPC_URL is chain X, but Derive … settles on chain Y` | `RPC_URL` and `DERIVE_NETWORK` in `setup.env` are for different networks. |
| `INSUFFICIENT_FUNDS` or `the wallet has no ETH for gas` | The owner wallet needs ETH on Ethereum, or Sepolia ETH on testnet. |
| `the wallet holds only N USDC` | The USDC is missing, on another chain, or a different token. Compare the token address with step 1. |
| `[14000] Account not found` | No deposit has been credited yet on this network. Run `accounts.ts`. |
| `live runs need a Derive signer` | The bot's settings file was not loaded. Start the bot with `bot.sh`. |
| `[14026] Session key not found`, or other login errors from the bot | The session key has expired, was never registered, or the settings file is for the other network. Renew the key (step 11). |
| `change … is below the minimum 0.01` | The account is too small for that side at current prices. Add funds or accept trading ETH only. |
| `1/2 assets loaded: skipping this cycle` | A market data request failed. The bot retries on the next cycle; report it if it keeps happening. |
| `filled 0` | The price moved past the bot's limit (0.3% past the mark for perps, 2 vol points for options). It retries on the next cycle. |
| `breaker: Deribit DVOL … falls back to the price-only rule` | Deribit's vol index could not be read. The bull strategies then trip on a 25% drop alone. Report it if it lasts more than an hour. |
| `breaker HALTED since …` | The circuit breaker tripped. The positions were closed and the bot waits at least 24 hours. Nothing to do: it resumes by itself at a later 00:00 UTC close. |

## 13. Report back

When the bot is running, send your operator:

- the network, subaccount number and strategy;
- the amount deposited and the deposit transaction hash;
- the first orders and their fill prices;
- the session key's expiry date;
- anything that did not match these instructions.

Do not include any private key or the contents of the `~/derive/*.env` files.

## What has and has not been tested

- **Tested:** the install checks, the strategies on a simulated subaccount with live prices, and each script against Derive testnet with an empty wallet, up to the point where funds are needed. The test USDC mint was simulated on Sepolia.
- **Not tested yet:** a real deposit, session key, order, closing order or withdrawal. You will be the first to run these, which is why testnet comes first.

## Appendix: the setup scripts

Save each one in `~/derive-visualizer/curator/data/setup/` under the name in its heading.

### `lib.ts`

```ts
// Shared by the setup scripts: the network, the owner wallet and the Derive client.
import { DeriveClient } from '@derivexyz/derive-ts'
import { Contract, formatEther, formatUnits, JsonRpcProvider, Wallet } from 'ethers'

export function need(name: string): string {
  const v = process.env[name]?.trim()
  if (!v) throw new Error(`${name} is not set`)
  return v
}

export const NETWORK = (process.env.DERIVE_NETWORK?.trim() || 'testnet') as 'testnet' | 'mainnet'
if (NETWORK !== 'testnet' && NETWORK !== 'mainnet') throw new Error(`DERIVE_NETWORK must be testnet or mainnet, not ${NETWORK}`)

export const YES = process.argv.includes('--yes')

/** The owner's client: signs with the owner key. Used for setup only, never by the running bot. */
export const ownerClient = () => new DeriveClient({ network: NETWORK, wallet: need('OWNER_PRIVATE_KEY') })

export const ERC20 = ['function balanceOf(address) view returns (uint256)', 'function mint(address,uint256)']

/** The owner wallet connected to the right chain, with its gas and USDC balances. */
export async function ownerOnChain(client: DeriveClient) {
  const provider = new JsonRpcProvider(need('RPC_URL'))
  const { chainId } = await provider.getNetwork()
  if (Number(chainId) !== client.network.chainId) throw new Error(`RPC_URL is chain ${chainId}, but Derive ${NETWORK} settles on chain ${client.network.chainId}`)
  const wallet = new Wallet(need('OWNER_PRIVATE_KEY'), provider)
  const usdcAddress = client.network.contracts.usdc
  if (!usdcAddress) throw new Error(`the SDK has no USDC address for ${NETWORK}`)
  const usdc = new Contract(usdcAddress, ERC20, wallet)
  const [gas, units] = await Promise.all([provider.getBalance(wallet.address), usdc.balanceOf!(wallet.address) as Promise<bigint>])
  const usdcBalance = Number(formatUnits(units, 6))
  console.log(`owner ${wallet.address} on ${NETWORK}: ${formatEther(gas)} ETH for gas, ${usdcBalance} USDC`)
  return { wallet, usdc, gas, usdcBalance }
}
```

### `accounts.ts`

```ts
// Lists the owner's subaccounts, balances, positions and any deposit still being credited. Sends nothing.
import { NETWORK, ownerClient } from './lib'

const client = ownerClient()
try {
  const ids = await client.subaccounts.list()
  console.log(`${ids.length} subaccounts on ${NETWORK}: ${ids.join(', ') || 'none (the first deposit creates one)'}`)
  for (const id of ids) {
    const s = await client.subaccounts.get(id)
    const cash = s.collaterals.filter((c) => Number(c.amount) !== 0).map((c) => `${c.amount} ${c.asset_name}`).join(', ')
    const pos = s.positions.filter((p) => Number(p.amount) !== 0).map((p) => `${p.amount} ${p.instrument_name}`).join(', ')
    console.log(`  ${id}: value $${Number(s.subaccount_value).toFixed(2)} · ${cash || 'no collateral'} · ${pos || 'no positions'}`)
  }
  const pending = await client.deposits.getPending()
  console.log('pending deposits:', JSON.stringify(pending))
} finally {
  await client.close()
}
```

### `mint-testnet-usdc.ts`

```ts
// Testnet only: mints Derive's test USDC to the owner wallet on Sepolia.
import { parseUnits } from 'ethers'
import { need, NETWORK, ownerClient, ownerOnChain } from './lib'

if (NETWORK !== 'testnet') throw new Error('test USDC exists on testnet only')
const client = ownerClient()
const { wallet, usdc } = await ownerOnChain(client)
const amount = need('AMOUNT_USDC')
const tx = await usdc.mint!(wallet.address, parseUnits(amount, 6))
console.log(`minting ${amount} test USDC: ${tx.hash}`)
await tx.wait()
await ownerOnChain(client)
await client.close()
```

### `deposit.ts`

```ts
// Deposits USDC from the owner wallet into a NEW Derive subaccount. The first deposit also creates the
// Derive account. Prints the plan and sends nothing unless --yes is passed.
import { need, NETWORK, ownerClient, ownerOnChain, YES } from './lib'

const amount = need('AMOUNT_USDC')
const managerId = Number(process.env.MANAGER_ID ?? 1) // 1 = PRIME standard margin, 5 = PRIME portfolio margin
const client = ownerClient()
try {
  const { wallet, gas, usdcBalance } = await ownerOnChain(client)

  // The manager decides what the subaccount can trade and hold. Look it up rather than trust the id.
  const universes = await client.marketData.getRiskUniverses()
  const manager = universes.flatMap((u) => u.managers).find((m) => m.manager_id === managerId)
  const usdc = manager?.collaterals.find((c) => c.name === 'USDC')
  const wanted = ['BTC-PERP', 'ETH-PERP', 'BTC-OPTION', 'ETH-OPTION']
  if (!manager || !usdc || !wanted.every((i) => manager.instruments.includes(i))) throw new Error(`manager ${managerId} does not trade ${wanted.join(', ')} with USDC collateral`)

  const known = await client.subaccounts.list()
  console.log(`existing subaccounts: ${known.join(', ') || 'none'}`)
  console.log(`plan: deposit ${amount} USDC into a new subaccount under manager ${managerId} (${manager.margin_type}) on ${NETWORK}`)
  if (!(Number(amount) > 0)) throw new Error('AMOUNT_USDC must be a positive number')
  if (Number(amount) > usdcBalance) throw new Error(`the wallet holds only ${usdcBalance} USDC`)
  if (gas === 0n) throw new Error('the wallet has no ETH for gas')
  if (!YES) {
    console.log('nothing sent: re-run with --yes to deposit')
  } else {
    const { txHash } = await client.deposits.contractCall.depositToNewSubaccount({ signer: wallet, asset: usdc.address, erc20: usdc.erc20.underlying_erc20 ?? undefined, amount, managerId })
    console.log(`deposit mined: ${txHash}\nwaiting for Derive to credit it (usually about 2 minutes)...`)
    const id = await client.deposits.awaitNewSubaccount({ knownSubaccountIds: known, timeoutMs: 20 * 60_000, pollIntervalMs: 10_000 })
    console.log(`\nSUBACCOUNT_ID=${id}`)
  }
} finally {
  await client.close()
}
```

### `session-key.ts`

```ts
// Creates a trading-only session key for one subaccount and writes the bot's env file (mode 600).
// The key can place and cancel orders on that subaccount; it cannot withdraw or transfer anything.
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { expiresIn, OffchainScope, ProtocolScopeCode } from '@derivexyz/derive-ts'
import { Wallet } from 'ethers'
import { need, NETWORK, ownerClient } from './lib'

const subaccountId = Number(need('SUBACCOUNT_ID'))
const days = Number(process.env.KEY_DAYS ?? 30)
const client = ownerClient()
try {
  await client.connect()
  const owned = await client.login()
  if (!owned.includes(subaccountId)) throw new Error(`subaccount ${subaccountId} is not one of yours: ${owned.join(', ') || 'none'}`)
  const key = Wallet.createRandom()
  const res = await client.sessionKeys.set({
    publicSessionKey: key,
    expirySec: expiresIn(days * 86_400),
    protocolScopes: [ProtocolScopeCode.TradeOrderbookAll],
    offchainScopes: [OffchainScope.AccountInfo],
    subaccountIds: [subaccountId],
    label: `curator-${subaccountId}`,
  })
  const dir = join(homedir(), 'derive')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, `${NETWORK}-${subaccountId}.env`)
  const owner = new Wallet(need('OWNER_PRIVATE_KEY')).address
  writeFileSync(file, `DERIVE_NETWORK=${NETWORK}\nDERIVE_OWNER_ADDRESS=${owner}\nDERIVE_SESSION_KEY=${key.privateKey}\n`, { mode: 0o600 })
  console.log(`session key ${key.address} for subaccount ${subaccountId}`)
  console.log(`  scopes ${res.protocol_scopes.join(', ')} · expires ${new Date(res.expiry_sec * 1000).toISOString()}`)
  console.log(`  env file ${file} (contains the private key: never print, commit or share it)`)
} finally {
  await client.close()
}
```

### `flatten.ts`

```ts
// Closes every position the strategy holds in one subaccount, with the same price caps the curator uses.
// Runs on the bot's env file (session key). Prints the orders and sends nothing unless --yes is passed.
import { credentials, network } from '../../src/env'
import { marketRequest } from '../../src/engine/cycle'
import { planOrders } from '../../src/engine/orders'
import { DeriveExchange } from '../../src/exchange/derive'
import { strategyById } from '../../src/strategies'
import { emptyMemory } from '../../src/strategies/types'

const id = Number(process.env.SUBACCOUNT_ID)
const strategy = strategyById(process.env.STRATEGY ?? '')
if (!Number.isInteger(id) || id <= 0) throw new Error('SUBACCOUNT_ID is not set')
const ex = new DeriveExchange(network(), credentials())
try {
  const now = Date.now()
  const { positions } = await ex.portfolio(id, 'USDC')
  const mine = positions.filter((p) => p.amount !== 0 && strategy.assets.some((a) => p.instrument.startsWith(`${a}-`)))
  const req = marketRequest(strategy, emptyMemory(), mine)
  const markets = new Map(await Promise.all(strategy.assets.map(async (a) => [a, await ex.loadMarket(a, req, now)] as const)))
  const specs = new Map(await Promise.all(mine.map(async (p) => [p.instrument, await ex.instrument(p.instrument)] as const)))
  const { orders, skipped } = planOrders({ targets: {}, positions: mine, markets, specs, nowMs: now, label: `flatten-${id}` })
  for (const s of skipped) console.log(`cannot close ${s.instrument}: ${s.reason}`)
  if (!orders.length) console.log('no positions to close')
  for (const o of orders) {
    console.log(`${o.side} ${o.amount} ${o.instrument}, limit ${o.limitPrice}`)
    if (process.argv.includes('--yes')) {
      const f = await ex.placeIoc(id, o)
      console.log(`  filled ${f.filled} at ${f.avgPrice} (${f.status})`)
    }
  }
  if (orders.length && !process.argv.includes('--yes')) console.log('nothing sent: re-run with --yes to close them')
} finally {
  await ex.close()
}
```

### `withdraw.ts`

```ts
// Withdraws USDC from a subaccount to the owner wallet on Ethereum (Sepolia on testnet), signed by the owner.
// Derive charges a $1 fee. Prints the plan and sends nothing unless --yes is passed.
import { need, NETWORK, ownerClient, YES } from './lib'

const subaccountId = Number(need('SUBACCOUNT_ID'))
const amount = need('AMOUNT_USDC')
const client = ownerClient()
try {
  const s = await client.subaccounts.get(subaccountId)
  console.log(`subaccount ${subaccountId} on ${NETWORK}: value $${Number(s.subaccount_value).toFixed(2)}, ${s.positions.filter((p) => Number(p.amount) !== 0).length} open positions`)
  console.log(`plan: withdraw ${amount} USDC to the owner wallet`)
  if (!YES) console.log('nothing sent: re-run with --yes to withdraw')
  else console.log(JSON.stringify(await client.withdrawals.withdraw({ subaccountId, asset: 'USDC', amount })))
} finally {
  await client.close()
}
```
