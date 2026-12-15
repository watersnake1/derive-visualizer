import { concat, keccak256, stringToBytes, type Hex } from 'viem'

/**
 * Merkle tree over the day's decision records, matching DecisionLog.verify on-chain:
 * leaf = keccak256(bytes.concat(keccak256(record))), parents hash the sorted pair
 * (OpenZeppelin MerkleProof's commutative hashing). An odd node moves up unchanged.
 */
export const leafOf = (record: string): Hex => keccak256(concat([keccak256(stringToBytes(record))]))

const hashPair = (a: Hex, b: Hex): Hex => (BigInt(a) < BigInt(b) ? keccak256(concat([a, b])) : keccak256(concat([b, a])))

function layers(leaves: Hex[]): Hex[][] {
  const out = [leaves]
  while (out.at(-1)!.length > 1) {
    const prev = out.at(-1)!
    const next: Hex[] = []
    for (let i = 0; i < prev.length; i += 2) next.push(i + 1 < prev.length ? hashPair(prev[i]!, prev[i + 1]!) : prev[i]!)
    out.push(next)
  }
  return out
}

export function merkleRoot(records: string[]): Hex | undefined {
  if (!records.length) return undefined
  return layers(records.map(leafOf)).at(-1)![0]
}

export function merkleProof(records: string[], index: number): Hex[] {
  const proof: Hex[] = []
  let i = index
  for (const layer of layers(records.map(leafOf)).slice(0, -1)) {
    const sibling = i % 2 === 0 ? i + 1 : i - 1
    if (sibling < layer.length) proof.push(layer[sibling]!)
    i = Math.floor(i / 2)
  }
  return proof
}

export function verifyProof(record: string, proof: Hex[], root: Hex): boolean {
  return proof.reduce((h, p) => hashPair(h, p), leafOf(record)) === root
}
