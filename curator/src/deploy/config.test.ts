import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDeployConfig } from './config'

const dir = join(process.cwd(), 'curator', 'vaults')
const example = JSON.parse(readFileSync(join(dir, 'bull-perps.example.json'), 'utf8')) as Record<string, unknown>

describe('vault deploy config', () => {
  it('accepts every example config', () => {
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) expect(() => parseDeployConfig(JSON.parse(readFileSync(join(dir, f), 'utf8')))).not.toThrow()
  })
  it('fills the defaults', () => {
    const c = parseDeployConfig({ strategy: 'BEAR_OPTIONS', seedAmount: 20_000, managementFeeBps: 0, performanceFeeBps: 0 })
    expect(c).toMatchObject({ network: 'testnet', depositAsset: 'USDC', initialSharePriceUsd: 1, maxSlippageBps: 50, cooldownSec: 86_400, maxFeeUsd: 500, mtmCapUsd: null })
  })
  it.each([
    [{ managementFeeBps: 301 }, 'managementFeeBps'],
    [{ performanceFeeBps: 5_001 }, 'performanceFeeBps'],
    [{ maxSlippageBps: 301 }, 'maxSlippageBps'],
    [{ cooldownSec: 59 }, 'cooldownSec'],
    [{ cooldownSec: 604_801 }, 'cooldownSec'],
    [{ seedAmount: 9_999 }, 'seedAmount'],
    [{ initialSharePriceUsd: 0.001 }, 'initialSharePriceUsd'],
    [{ strategy: 'SELL_VOL' }, 'strategy'],
    [{ maxFeeUsd: 100 }, 'maxFeeUsd'],
    [{ privateKey: '0xabc' }, '(config)'],
  ])('rejects %o', (patch, field) => {
    expect(() => parseDeployConfig({ ...example, ...patch })).toThrow(field)
  })
})
