import { describe, expect, it } from 'vitest'
import { parseHash } from './router'

describe('parseHash', () => {
  it('routes surface by default and vaults with an optional id', () => {
    expect(parseHash('')).toEqual({ page: 'surface' })
    expect(parseHash('#/')).toEqual({ page: 'surface' })
    expect(parseHash('#/vaults')).toEqual({ page: 'vaults', vaultId: undefined })
    expect(parseHash('#/vaults/122172')).toEqual({ page: 'vaults', vaultId: 122172 })
    expect(parseHash('#/nope')).toEqual({ page: 'surface' })
  })

  it('routes the pnl analyzer with an optional asset', () => {
    expect(parseHash('#/pnl')).toEqual({ page: 'pnl', asset: undefined })
    expect(parseHash('#/pnl/eth')).toEqual({ page: 'pnl', asset: 'ETH' })
    expect(parseHash('#/pnl/US500')).toEqual({ page: 'pnl', asset: 'US500' })
    expect(parseHash('#/scanner/btc')).toEqual({ page: 'scanner', asset: 'BTC' })
    expect(parseHash('#/flow')).toEqual({ page: 'flow', asset: undefined })
    expect(parseHash('#/strategy')).toEqual({ page: 'strategy' })
  })
})
