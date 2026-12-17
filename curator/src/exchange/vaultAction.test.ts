import { encodeVaultDeposit, encodeVaultWithdraw } from '@derivexyz/derive-ts/codecs'
import { describe, expect, it } from 'vitest'
import { decodeVaultAction } from './vaultAction'

const hexToBytes = (h: string) => (h.replace(/^0x/, '').match(/../g) ?? []).map((b) => parseInt(b, 16))

describe('decodeVaultAction', () => {
  it('reads shares from a withdraw action encoded by the SDK', () => {
    const data = encodeVaultWithdraw({ vaultSubaccountId: 86_273, sharesToBurn: '1234.567891' } as never)
    expect(decodeVaultAction(data)).toEqual({ kind: 'withdraw', vaultId: 86_273, shares: 1234.567891 })
    expect(decodeVaultAction(hexToBytes(data))).toEqual({ kind: 'withdraw', vaultId: 86_273, shares: 1234.567891 })
  })
  it('reads the amount and asset from a deposit action', () => {
    const data = encodeVaultDeposit({ vaultSubaccountId: 42, depositSpotAsset: '0x57B03E14d409ADC7fAb6CFc44b5886CAD2D5f02b', amount: '5000.25' } as never)
    expect(decodeVaultAction(data)).toEqual({ kind: 'deposit', vaultId: 42, asset: '0x57b03e14d409adc7fab6cfc44b5886cad2d5f02b', amount: 5000.25 })
  })
  it('returns undefined for anything else', () => {
    expect(decodeVaultAction('0x1234')).toBeUndefined()
    expect(decodeVaultAction([])).toBeUndefined()
    expect(decodeVaultAction(`0x${'0'.repeat(63)}9${'0'.repeat(128)}`)).toBeUndefined()
  })
})
