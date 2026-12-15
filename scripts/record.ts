/**
 * Daily recorder: refreshes the last few days of history and stores today's exact SVI point.
 * `pnpm record [--assets BTC,ETH]` — run it once a day (manually or from the GitHub workflow).
 */
import { run } from './historyJob'

const argv = process.argv.slice(2)
await run(argv.includes('--days') ? argv : [...argv, '--days', '3'])
