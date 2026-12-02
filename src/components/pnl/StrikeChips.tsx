import { formatPrice } from '../../domain/format'

interface Props {
  strikes: number[]
  selected: number[]
  max: number
  decimals: number
  suffix: string
  onToggle: (strike: number) => void
}

export function StrikeChips({ strikes, selected, max, decimals, suffix, onToggle }: Props) {
  const chosen = new Set(selected)
  const full = selected.length >= max
  return (
    <div className="chips" role="group" aria-label="Strikes to compare">
      {strikes.map((k) => {
        const on = chosen.has(k)
        return (
          <button
            key={k}
            type="button"
            className={`chip ${on ? 'active' : ''}`}
            aria-pressed={on}
            disabled={(!on && full) || (on && selected.length === 1)}
            onClick={() => onToggle(k)}
          >
            {formatPrice(k, decimals)}
            {suffix}
          </button>
        )
      })}
    </div>
  )
}
