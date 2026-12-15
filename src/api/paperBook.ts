import { useCallback, useState } from 'react'
import { emptyBook, parseBook, type PaperBook } from '../domain/paper'


/** Read the paper book from browser storage; storage can be empty, blocked or corrupt. */
export const PAPER_KEY = 'derive-surface.paper.v1'
export const LIVE_KEY = 'derive-surface.live.v1'

function load(key: string): PaperBook {
  try {
    const raw = localStorage.getItem(key)
    return raw ? parseBook(raw) : emptyBook()
  } catch {
    return emptyBook()
  }
}

function save(key: string, book: PaperBook) {
  try {
    localStorage.setItem(key, JSON.stringify(book))
  } catch {
    // Storage unavailable (private window, quota): the book lives for this session only.
  }
}

/** A position book (paper or live journal), persisted per browser. Export/import JSON to move or back it up. */
export function usePaperBook(key = PAPER_KEY) {
  const [book, setBook] = useState<PaperBook>(() => load(key))
  const update = useCallback(
    (fn: (b: PaperBook) => PaperBook) => {
      setBook((prev) => {
        const next = fn(prev)
        if (next !== prev) save(key, next)
        return next
      })
    },
    [key],
  )
  return [book, update] as const
}
