import { DeriveTimeoutError } from '@derivexyz/derive-ts'
import { describe, expect, it } from 'vitest'
import { CONNECTION_RETRY_MS } from './exchange/connection'
import { runLoop } from './runLoop'

describe('runLoop', () => {
  it('waits the normal interval after a successful cycle', async () => {
    const waits: number[] = []
    let n = 0
    await runLoop({
      once: false,
      intervalMs: 300_000,
      runCycle: async () => {
        n += 1
        if (n >= 2) throw new Error('stop')
      },
      sleep: async (ms) => {
        waits.push(ms)
        if (waits.length >= 2) throw new Error('done')
      },
      onError: () => undefined,
    }).catch((err: Error) => {
      if (err.message !== 'done' && err.message !== 'stop') throw err
    })
    expect(waits[0]).toBe(300_000)
  })

  it('recovers and retries soon after a connection timeout, then keeps the normal interval', async () => {
    const waits: number[] = []
    const recovered: string[] = []
    let n = 0
    await runLoop({
      once: false,
      intervalMs: 300_000,
      retryMs: CONNECTION_RETRY_MS,
      runCycle: async () => {
        n += 1
        if (n === 1) throw new DeriveTimeoutError('private/get_subaccount: no response within 20000ms')
      },
      recover: async () => {
        recovered.push('recover')
      },
      sleep: async (ms) => {
        waits.push(ms)
        if (waits.length >= 2) throw new Error('done')
      },
      onError: () => undefined,
    }).catch((err: Error) => {
      if (err.message !== 'done') throw err
    })
    expect(recovered).toEqual(['recover'])
    expect(waits[0]).toBe(CONNECTION_RETRY_MS)
    expect(waits[0]).toBeGreaterThanOrEqual(15_000)
    expect(waits[0]).toBeLessThanOrEqual(30_000)
    expect(waits[1]).toBe(300_000)
  })

  it('keeps the normal interval after a non-connection cycle failure', async () => {
    const waits: number[] = []
    await runLoop({
      once: false,
      intervalMs: 300_000,
      runCycle: async () => {
        throw new Error('strategy blew up')
      },
      recover: async () => {
        throw new Error('recover should not run')
      },
      sleep: async (ms) => {
        waits.push(ms)
        throw new Error('done')
      },
      onError: () => undefined,
    }).catch((err: Error) => {
      if (err.message !== 'done') throw err
    })
    expect(waits).toEqual([300_000])
  })

  it('runs the watch check between cycles, not after the last slice', async () => {
    const log: string[] = []
    let cycles = 0
    await runLoop({
      once: false,
      intervalMs: 300_000,
      watch: { everyMs: 60_000, check: async () => void log.push('check') },
      runCycle: async () => {
        cycles += 1
        log.push('cycle')
      },
      sleep: async (ms) => {
        if (cycles >= 2) throw new Error('done')
        log.push(`sleep ${ms}`)
      },
      onError: () => undefined,
    }).catch((err: Error) => {
      if (err.message !== 'done') throw err
    })
    expect(log).toEqual(['cycle', 'sleep 60000', 'check', 'sleep 60000', 'check', 'sleep 60000', 'check', 'sleep 60000', 'check', 'sleep 60000', 'cycle'])
  })

  it('recovers the connection when a watch check loses it, and runs the cycle after the short retry', async () => {
    const waits: number[] = []
    const recovered: string[] = []
    let checks = 0
    await runLoop({
      once: false,
      intervalMs: 300_000,
      retryMs: 20_000,
      watch: {
        everyMs: 60_000,
        check: async () => {
          checks += 1
          if (checks === 1) throw new DeriveTimeoutError('public/get_index_chart_data: no response within 20000ms')
        },
      },
      runCycle: async () => undefined,
      recover: async () => void recovered.push('recover'),
      sleep: async (ms) => {
        waits.push(ms)
        if (waits.length >= 3) throw new Error('done')
      },
      onError: () => undefined,
    }).catch((err: Error) => {
      if (err.message !== 'done') throw err
    })
    expect(recovered).toEqual(['recover'])
    // 60s, the check fails, then at most the 20s retry before the next cycle
    expect(waits.slice(0, 2)).toEqual([60_000, 20_000])
  })
})
