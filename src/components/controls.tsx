import type { ReactNode } from 'react'
import type { EnvParams } from '../engine/types'

export const fmt = {
  pct: (v: number) => `${Math.round(v * 100)}%`,
  hz: (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)} kHz` : `${v < 10 ? v.toFixed(2) : Math.round(v)} Hz`),
  time: (v: number) => (v >= 1 ? `${v.toFixed(2)} s` : `${Math.round(v * 1000)} ms`),
  pan: (v: number) => (Math.abs(v) < 0.005 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`),
  semi: (v: number) => `${v > 0 ? '+' : ''}${v} st`,
  cents: (v: number) => `${v > 0 ? '+' : ''}${Math.round(v)} ¢`,
  bipolar: (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`,
  int: (v: number) => String(Math.round(v)),
  ratio: (v: number) => `×${v.toFixed(2)}`,
}

interface SliderProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  /** Exponential mapping, for frequencies and times (min must be > 0). */
  exp?: boolean
  format?: (v: number) => string
  onChange: (v: number) => void
}

export function Slider({ label, value, min, max, step, exp, format = fmt.pct, onChange }: SliderProps) {
  const pos = exp ? Math.round((Math.log(value / min) / Math.log(max / min)) * 1000) : value
  return (
    <label className="slider">
      <span className="slider-head">
        <span className="slider-label">{label}</span>
        <span className="slider-value">{format(value)}</span>
      </span>
      <input
        type="range"
        min={exp ? 0 : min}
        max={exp ? 1000 : max}
        step={exp ? 1 : (step ?? (max - min) / 200)}
        value={pos}
        onChange={(e) => {
          const raw = Number(e.target.value)
          onChange(exp ? min * Math.pow(max / min, raw / 1000) : raw)
        }}
      />
    </label>
  )
}

export function Group({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <fieldset className={wide ? 'group wide' : 'group'}>
      <legend>{title}</legend>
      <div className="group-body">{children}</div>
    </fieldset>
  )
}

export function Segmented<T extends number | string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function EnvSliders({ value, onChange }: { value: EnvParams; onChange: (v: EnvParams) => void }) {
  const set = (k: keyof EnvParams) => (v: number) => onChange({ ...value, [k]: v })
  return (
    <>
      <Slider label="Attack" value={value.a} min={0.001} max={8} exp format={fmt.time} onChange={set('a')} />
      <Slider label="Decay" value={value.d} min={0.005} max={8} exp format={fmt.time} onChange={set('d')} />
      <Slider label="Sustain" value={value.s} min={0} max={1} onChange={set('s')} />
      <Slider label="Release" value={value.r} min={0.005} max={8} exp format={fmt.time} onChange={set('r')} />
    </>
  )
}
