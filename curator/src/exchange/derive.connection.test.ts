import { DeriveTimeoutError } from '@derivexyz/derive-ts'
import { Wallet } from 'ethers'
import { describe, expect, it } from 'vitest'
import { runLoop } from '../runLoop'
import { CONNECTION_RETRY_MS } from './connection'
import { DeriveExchange } from './derive'

const OPEN = 1
const CLOSED = 3

type Handler = (sock: FakeSocket, msg: { id: number; method: string; params: unknown }) => void

class FakeSocket {
  readyState = 0
  onopen: ((event?: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number; reason?: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  constructor(private readonly respond: Handler) {
    queueMicrotask(() => {
      this.readyState = OPEN
      this.onopen?.()
    })
  }
  send(data: string) {
    this.respond(this, JSON.parse(data) as { id: number; method: string; params: unknown })
  }
  close() {
    if (this.readyState === CLOSED) return
    this.readyState = CLOSED
    this.onclose?.({ code: 1000 })
  }
  reply(id: number, result: unknown) {
    this.onmessage?.({ data: JSON.stringify({ id, result }) })
  }
}

const SUBACCOUNT = {
  subaccount_id: 90243,
  collaterals: [{ asset_name: 'USDC', currency: 'USDC', mark_value: '1000' }],
  positions: [],
  subaccount_value: '1000',
  initial_margin: '1000',
}

function exchangeWith(opts: { silentAfterLogin?: boolean; closeOnNextRequest?: boolean }) {
  const session = Wallet.createRandom()
  const owner = Wallet.createRandom()
  const sockets: FakeSocket[] = []
  const dead = new Set<FakeSocket>()
  let closeNext = false
  const factory = async () => {
    const sock = new FakeSocket((s, msg) => {
      if (msg.method === 'public/login') {
        s.reply(msg.id, [90243])
        if (opts.silentAfterLogin && sockets.length === 1) dead.add(s)
        if (opts.closeOnNextRequest && sockets.length === 1) closeNext = true
        return
      }
      if (closeNext) {
        closeNext = false
        s.readyState = CLOSED
        s.onclose?.({ code: 1006 })
        return
      }
      if (dead.has(s)) return
      if (msg.method === 'private/get_subaccount') s.reply(msg.id, SUBACCOUNT)
    })
    sockets.push(sock)
    return sock
  }
  const ex = new DeriveExchange(
    'testnet',
    { sessionKey: session.privateKey, ownerAddress: owner.address },
    { wsFactory: factory, requestTimeoutMs: 80 },
  )
  return {
    ex,
    sockets,
    /** New sockets answer again; the timed-out socket stays silent if it is still open. */
    healNewSockets() {
      dead.clear()
      closeNext = false
    },
  }
}

describe('DeriveExchange connection recovery', () => {
  it('replaces a socket that timed out while still appearing open, then reads the subaccount again', async () => {
    const { ex, sockets, healNewSockets } = exchangeWith({ silentAfterLogin: true })
    try {
      await expect(ex.portfolio(90243, 'USDC')).rejects.toSatisfy((err: unknown) => err instanceof DeriveTimeoutError && /private\/get_subaccount: no response within/.test((err as Error).message))
      expect(sockets).toHaveLength(1)
      expect(sockets[0]!.readyState).toBe(OPEN)

      healNewSockets()
      const p = await ex.portfolio(90243, 'USDC')
      expect(p.valueUsd).toBe(1000)
      expect(sockets.length).toBeGreaterThanOrEqual(2)
      expect(sockets[0]!.readyState).toBe(CLOSED)
      expect(sockets.at(-1)!.readyState).toBe(OPEN)
    } finally {
      await ex.close()
    }
  })

  it('replaces the connection after the websocket closes before a response arrives', async () => {
    const { ex, sockets, healNewSockets } = exchangeWith({ closeOnNextRequest: true })
    try {
      await expect(ex.portfolio(90243, 'USDC')).rejects.toSatisfy((err: unknown) => err instanceof DeriveTimeoutError && /websocket closed before a response was received/.test((err as Error).message))
      healNewSockets()
      const p = await ex.portfolio(90243, 'USDC')
      expect(p.subaccountId).toBe(90243)
      expect(sockets.length).toBeGreaterThanOrEqual(2)
    } finally {
      await ex.close()
    }
  })

  it('recover() drops the dead socket and logs in on a fresh one before the next cycle', async () => {
    const { ex, sockets, healNewSockets } = exchangeWith({ silentAfterLogin: true })
    try {
      await expect(ex.portfolio(90243, 'USDC')).rejects.toBeInstanceOf(DeriveTimeoutError)
      healNewSockets()
      await ex.recover()
      expect(sockets[0]!.readyState).toBe(CLOSED)
      expect(sockets.length).toBeGreaterThanOrEqual(2)
      const p = await ex.portfolio(90243, 'USDC')
      expect(p.cash).toBe(1000)
    } finally {
      await ex.close()
    }
  })

  it('after a timed-out cycle, recovers the connection and retries on the short interval', async () => {
    const { ex, sockets, healNewSockets } = exchangeWith({ silentAfterLogin: false })
    const waits: number[] = []
    let cycles = 0
    let completed = 0
    try {
      await runLoop({
        once: false,
        intervalMs: 300_000,
        retryMs: CONNECTION_RETRY_MS,
        runCycle: async () => {
          cycles += 1
          if (cycles === 2) {
            // First cycle logged in; now the live socket stops answering without closing.
            sockets[0]!.send = () => undefined
          }
          await ex.portfolio(90243, 'USDC')
          completed += 1
        },
        recover: async () => {
          healNewSockets()
          await ex.recover()
        },
        sleep: async (ms) => {
          waits.push(ms)
          if (completed >= 2) throw new Error('done')
        },
        onError: () => undefined,
      }).catch((err: Error) => {
        if (err.message !== 'done') throw err
      })
      expect(completed).toBe(2)
      expect(waits[0]).toBe(300_000)
      expect(waits[1]).toBe(CONNECTION_RETRY_MS)
      expect(sockets.length).toBeGreaterThanOrEqual(2)
      expect(sockets[0]!.readyState).toBe(CLOSED)
    } finally {
      await ex.close()
    }
  })
})
