import { GREEKS, type Greek, type OptionType } from '../domain/types'
import { GREEK_LABELS } from './GreeksSurface'
import type { XMode } from './SurfacePlot'

// Derive lists options for more assets (see public/get_all_currencies); BTC first.
export const ASSETS = ['BTC'] as const
export type Asset = (typeof ASSETS)[number]

export interface ControlState {
  asset: Asset
  greek: Greek
  side: OptionType
  xMode: XMode
  logTime: boolean
  strikeRange: number
  minDte: number
}

export const DEFAULT_CONTROLS: ControlState = {
  asset: 'BTC',
  greek: 'delta',
  side: 'C',
  xMode: 'strike',
  logTime: false,
  strikeRange: 0.5,
  minDte: 1,
}

const STRIKE_RANGES = [0.2, 0.35, 0.5, 0.75, 1]
const MIN_DTES = [0, 1, 3, 7]

interface Props {
  value: ControlState
  onChange: (next: ControlState) => void
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            className={o.value === value ? 'active' : ''}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Controls({ value, onChange }: Props) {
  const set = <K extends keyof ControlState>(key: K, v: ControlState[K]) => onChange({ ...value, [key]: v })
  return (
    <div className="controls">
      <label className="field">
        <span className="field-label">Asset</span>
        <select value={value.asset} onChange={(e) => set('asset', e.target.value as Asset)}>
          {ASSETS.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      <Segmented
        label="Greek"
        options={GREEKS.map((g) => ({ value: g, label: GREEK_LABELS[g].title.split(' ')[0]! }))}
        value={value.greek}
        onChange={(v) => set('greek', v)}
      />
      <Segmented
        label="Side"
        options={[
          { value: 'C', label: 'Calls' },
          { value: 'P', label: 'Puts' },
        ]}
        value={value.side}
        onChange={(v) => set('side', v)}
      />
      <Segmented
        label="X axis"
        options={[
          { value: 'strike', label: 'Strike' },
          { value: 'moneyness', label: 'ln(K/F)' },
        ]}
        value={value.xMode}
        onChange={(v) => set('xMode', v)}
      />
      <label className="field">
        <span className="field-label">Strikes</span>
        <select value={value.strikeRange} onChange={(e) => set('strikeRange', Number(e.target.value))}>
          {STRIKE_RANGES.map((r) => (
            <option key={r} value={r}>
              spot ±{r * 100}%
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Min expiry</span>
        <select value={value.minDte} onChange={(e) => set('minDte', Number(e.target.value))}>
          {MIN_DTES.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? 'all' : `≥ ${d}d`}
            </option>
          ))}
        </select>
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={value.logTime} onChange={(e) => set('logTime', e.target.checked)} />
        <span>Log time axis</span>
      </label>
    </div>
  )
}
