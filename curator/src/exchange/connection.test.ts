import { DeriveConnectionError, DeriveTimeoutError } from '@derivexyz/derive-ts'
import { describe, expect, it } from 'vitest'
import { CONNECTION_RETRY_MS, isConnectionError } from './connection'

describe('isConnectionError', () => {
  it('matches the SDK timeout and websocket errors seen by the curator', () => {
    expect(isConnectionError(new DeriveTimeoutError('private/get_subaccount: no response within 20000ms'))).toBe(true)
    expect(isConnectionError(new DeriveTimeoutError('websocket closed before a response was received'))).toBe(true)
    expect(isConnectionError(new DeriveConnectionError('websocket is not connected — call connect() first'))).toBe(true)
    expect(isConnectionError(new Error('private/get_subaccount: no response within 20000ms'))).toBe(true)
  })

  it('leaves strategy and RPC rejections alone', () => {
    expect(isConnectionError(new Error('insufficient margin'))).toBe(false)
    expect(isConnectionError(new Error('--subaccount <id> must be a subaccount id'))).toBe(false)
  })

  it('retries a connection failure in 20 seconds, inside the requested 15–30s window', () => {
    expect(CONNECTION_RETRY_MS).toBeGreaterThanOrEqual(15_000)
    expect(CONNECTION_RETRY_MS).toBeLessThanOrEqual(30_000)
  })
})
