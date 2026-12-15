import { useCallback, useState } from 'react'
import { emptyBook, parseBook, type PaperBook } from '../domain/paper'

const KEY = 'derive-surface.paper.v1'

/** Read the paper book from browser storage; storage can be empty, blocked or corrupt. */
function load(): PaperBook {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? parseBook(raw) : emptyBook()
  } catch {
    return emptyBook()
  }
}

function save(book: PaperBook) {
  try {
    localStorage.setItem(KEY, JSON.stringify(book))
  } catch {
    // Storage unavailable (private window, quota): the book lives for this session only.
  }
}

/** The paper book, persisted per browser. Export/import JSON to move or back it up. */
export function usePaperBook() {
  const [book, setBook] = useState<PaperBook>(load)
  const update = useCallback((fn: (b: PaperBook) => PaperBook) => {
    setBook((prev) => {
      const next = fn(prev)
      if (next !== prev) save(next)
      return next
    })
  }, [])
  return [book, update] as const
}
