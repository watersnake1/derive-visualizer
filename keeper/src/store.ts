import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canonicalJson } from './config'
import { dayKey, emptyState, type Decision, type KeeperState } from '../../src/domain/vaultCycle'
import { merkleRoot } from './merkle'

/**
 * Local files under keeper/data (gitignored): the paper book per vault, and one JSONL journal per vault
 * per UTC day. Each journal line is one decision in canonical JSON; the day's Merkle root over those
 * lines is what goes to DecisionLog, and the file itself is what gets published at the root's uri.
 */
export const DATA_DIR = process.env.KEEPER_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data')

const statePath = (vault: string) => join(DATA_DIR, vault, 'state.json')
export const journalPath = (vault: string, day: string) => join(DATA_DIR, vault, 'journal', `${day}.jsonl`)

/** The vault's paper book; a new vault starts with `startNav` in USDC. */
export function loadState(vault: string, startNav: number): KeeperState {
  const p = statePath(vault)
  if (!existsSync(p)) return emptyState(startNav)
  const s = JSON.parse(readFileSync(p, 'utf8')) as KeeperState
  if (s?.version !== 2 || typeof s.cash !== 'number') throw new Error(`${p}: not a version 2 keeper state file (delete it to start a fresh paper book)`)
  return s
}

/** Write-then-rename, so a crash mid-write never leaves a truncated book. */
export function saveState(vault: string, s: KeeperState) {
  const p = statePath(vault)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(`${p}.tmp`, JSON.stringify(s))
  renameSync(`${p}.tmp`, p)
}

export function appendDecisions(decisions: Decision[]) {
  for (const d of decisions) {
    const p = journalPath(d.vault, dayKey(d.at))
    mkdirSync(dirname(p), { recursive: true })
    appendFileSync(p, `${canonicalJson(d)}\n`)
  }
}

export function journalRecords(vault: string, day: string): string[] {
  const p = journalPath(vault, day)
  return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean) : []
}

export const dayRoot = (vault: string, day: string) => merkleRoot(journalRecords(vault, day))
