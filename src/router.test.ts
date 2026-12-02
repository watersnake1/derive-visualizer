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
})
