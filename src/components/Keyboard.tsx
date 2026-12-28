import { useRef } from 'react'

interface Props {
  octave: number // octave of the lowest key
  active: Set<number>
  onNoteOn: (note: number, vel: number) => void
  onNoteOff: (note: number) => void
  /** Key ranges to draw above the keys (the parts of a split or layered performance). */
  zones?: Zone[]
}

export interface Zone {
  lo: number
  hi: number
  color: string
  label: string
}

const OCTAVES = 3
const BLACK = [1, 3, 6, 8, 10]
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']

export function Keyboard({ octave, active, onNoteOn, onNoteOff, zones }: Props) {
  const pointers = useRef(new Map<number, number>())
  const low = (octave + 1) * 12
  const notes = Array.from({ length: OCTAVES * 12 + 1 }, (_, i) => low + i)
  const whites = notes.filter((n) => !BLACK.includes(n % 12))
  const ww = 100 / whites.length

  // Note and velocity under a pointer: lower on the key plays harder.
  const hit = (e: React.PointerEvent): [number, number] | null => {
    const el = document.elementFromPoint(e.clientX, e.clientY)
    if (!(el instanceof HTMLElement) || el.dataset.note === undefined) return null
    const r = el.getBoundingClientRect()
    return [Number(el.dataset.note), 0.35 + 0.65 * Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]
  }

  const move = (e: React.PointerEvent, down: boolean) => {
    const prev = pointers.current.get(e.pointerId)
    if (!down && prev === undefined) return
    const h = hit(e)
    const note = h?.[0]
    if (note === prev) return
    if (prev !== undefined) onNoteOff(prev)
    if (h) {
      pointers.current.set(e.pointerId, h[0])
      onNoteOn(h[0], h[1])
    } else pointers.current.delete(e.pointerId)
  }

  const up = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId)
    if (prev !== undefined) onNoteOff(prev)
    pointers.current.delete(e.pointerId)
  }

  // Left edge of a key, in percent of the keyboard width.
  const high = low + OCTAVES * 12
  const edge = (n: number) => {
    if (n <= low) return 0
    if (n > high) return 100
    const below = whites.filter((w) => w < n).length
    return BLACK.includes(n % 12) ? below * ww - ww * 0.3 : below * ww
  }

  return (
    <>
      {zones && zones.length > 0 && (
        <div className="zones" role="list" aria-label="Key zones of the parts">
          {zones.map((z, i) => {
            const visible = z.hi >= low && z.lo <= high
            const left = edge(z.lo)
            const right = edge(z.hi + 1)
            return (
              <div key={i} className="zone-row" role="listitem" aria-label={z.label}>
                {visible && <div className="zone" title={z.label} style={{ left: `${left}%`, width: `${Math.max(0.6, right - left)}%`, background: z.color }} />}
              </div>
            )
          })}
        </div>
      )}
    <div
      className="keyboard"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e, true)
      }}
      onPointerMove={(e) => move(e, false)}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {whites.map((n) => (
        <div key={n} data-note={n} className={`key white${active.has(n) ? ' down' : ''}`} style={{ width: `${ww}%` }}>
          {n % 12 === 0 && <span>C{n / 12 - 1}</span>}
        </div>
      ))}
      {notes
        .filter((n) => BLACK.includes(n % 12))
        .map((n) => {
          const whitesBelow = whites.filter((w) => w < n).length
          return (
            <div
              key={n}
              data-note={n}
              title={NAMES[n % 12]}
              className={`key black${active.has(n) ? ' down' : ''}`}
              style={{ left: `${whitesBelow * ww - ww * 0.3}%`, width: `${ww * 0.6}%` }}
            />
          )
        })}
    </div>
    </>
  )
}
