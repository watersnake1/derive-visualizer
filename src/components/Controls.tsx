import { GREEKS, type Greek, type OptionType } from '../domain/types'
import type { XMode } from './SurfacePlot'

export interface ControlState {
  asset: string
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
  /** Currencies with an option market; undefined while loading. */
  assets: string[] | undefined
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  hideLabel = false,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
  hideLabel?: boolean
}) {
  return (
    <div className="field">
      {!hideLabel && <span className="field-label">{label}</span>}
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

export function Controls({ value, onChange, assets }: Props) {
  const set = <K extends keyof ControlState>(key: K, v: ControlState[K]) => onChange({ ...value, [key]: v })
  return (
    <div className="controls">
      <label className="field">
        <span className="field-label">--asset</span>
        <select value={value.asset} onChange={(e) => set('asset', e.target.value)} disabled={!assets}>
          {(assets ?? [value.asset]).map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
      </label>
      <Segmented
        label="--greek"
        options={GREEKS.map((g) => ({ value: g, label: g }))}
        value={value.greek}
        onChange={(v) => set('greek', v)}
      />
      <Segmented
        label="--side"
        options={[
          { value: 'C', label: 'call' },
          { value: 'P', label: 'put' },
        ]}
        value={value.side}
        onChange={(v) => set('side', v)}
      />
      <Segmented
        label="--x"
        options={[
          { value: 'strike', label: 'strike' },
          { value: 'moneyness', label: 'ln(K/F)' },
        ]}
        value={value.xMode}
        onChange={(v) => set('xMode', v)}
      />
      <label className="field">
        <span className="field-label">--strikes</span>
        <select value={value.strikeRange} onChange={(e) => set('strikeRange', Number(e.target.value))}>
          {STRIKE_RANGES.map((r) => (
            <option key={r} value={r}>
              ±{r * 100}%
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">--min-dte</span>
        <select value={value.minDte} onChange={(e) => set('minDte', Number(e.target.value))}>
          {MIN_DTES.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? 'all' : `${d}d`}
            </option>
          ))}
        </select>
      </label>
      <label className="field checkbox">
        <input type="checkbox" checked={value.logTime} onChange={(e) => set('logTime', e.target.checked)} />
        <span aria-hidden="true">[{value.logTime ? 'x' : ' '}]</span>
        <span>--log-time</span>
      </label>
    </div>
  )
}
