/** Full rebuild of the strategy history: `pnpm backfill [--days 180] [--assets BTC,ETH]`. */
import { run } from './historyJob'

await run(process.argv.slice(2))
