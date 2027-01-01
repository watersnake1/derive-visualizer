import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dayKey } from '../../src/domain/vaultCycle'
import { emptyMemory, type StrategyMemory } from './strategies/types'

/**
 * Local files under curator/data (gitignored), one folder per vault: the strategy's memory, the
 * paper book in paper mode, and a JSONL journal per UTC day of every signal, order, fill, mint and
 * burn. Positions and NAV are never stored here: they come from Derive each cycle.
 */
export const DATA_DIR = process.env.CURATOR_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data')

export const vaultDir = (key: string) => join(DATA_DIR, key)

export function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined
}

/** Write-then-rename, so a crash mid-write never leaves a truncated file. */
export function writeJson(path: string, x: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.tmp`, `${JSON.stringify(x, null, 1)}\n`)
  renameSync(`${path}.tmp`, path)
}

export function loadMemory(key: string): StrategyMemory {
  const m = readJson<StrategyMemory>(join(vaultDir(key), 'memory.json'))
  if (m && m.version !== 1) throw new Error(`${key}/memory.json: unknown version ${String((m as { version?: unknown }).version)}`)
  return m ?? emptyMemory()
}

export const saveMemory = (key: string, m: StrategyMemory) => writeJson(join(vaultDir(key), 'memory.json'), m)

export interface JournalEvent {
  at: number
  vault: string
  kind: 'signal' | 'target' | 'skip' | 'expiry' | 'order' | 'mint' | 'burn' | 'reject' | 'warn' | 'cycle' | 'breaker'
  asset?: string
  reason: string
  data?: Record<string, unknown>
}

export function appendJournal(key: string, events: JournalEvent[]) {
  for (const e of events) {
    const p = join(vaultDir(key), 'journal', `${dayKey(e.at)}.jsonl`)
    mkdirSync(dirname(p), { recursive: true })
    appendFileSync(p, `${JSON.stringify(e)}\n`)
  }
}
