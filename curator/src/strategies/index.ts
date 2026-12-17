import { optionsStrategy } from './options'
import { perpsStrategy } from './perps'
import { perpsStraddleStrategy } from './perpsStraddle'
import type { Strategy, StrategyId } from './types'

export const STRATEGIES: Record<StrategyId, Strategy> = {
  BULL_PERPS: perpsStrategy('long'),
  BULL_OPTIONS: optionsStrategy('long'),
  BEAR_PERPS: perpsStrategy('short'),
  BEAR_OPTIONS: optionsStrategy('short'),
  BULL_PERPS_STRADDLE: perpsStraddleStrategy,
}

export function strategyById(id: string): Strategy {
  const s = STRATEGIES[id.toUpperCase() as StrategyId]
  if (!s) throw new Error(`unknown strategy ${id}: use ${Object.keys(STRATEGIES).join(', ')}`)
  return s
}

export type { Strategy, StrategyId } from './types'
