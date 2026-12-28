import { useState } from 'react'
import { noteName } from '../engine/recording'
import { MAX_PARTS, type Part, type Performance } from '../engine/types'
import { fmt, Slider, Toggle } from './controls'

/** One colour per part, shared with the zone strip above the keyboard. */
export const PART_COLORS = ['var(--analog)', 'var(--fm)', 'var(--sample)', 'var(--scope)']

const SPLIT_NOTES = Array.from({ length: 61 }, (_, i) => 36 + i) // C2..C7

interface Props {
  perf: Performance
  selected: string
  user: Performance[]
  factory: Performance[]
  /** Position of the current performance in [...user, ...factory], or -1 if it isn't a saved one. */
  currentIndex: number
  onLoad: (index: number) => void
  onName: (name: string) => void
  onSave: () => void
  onDelete: () => void
  onSelect: (id: string) => void
  onPart: (id: string, p: Partial<Part>) => void
  onAdd: () => void
  onRemove: (id: string) => void
  onSplit: (note: number) => void
  onLayerAll: () => void
}

export function PerformancePanel({ perf, selected, user, factory, currentIndex, onLoad, onName, onSave, onDelete, onSelect, onPart, onAdd, onRemove, onSplit, onLayerAll }: Props) {
  const [splitAt, setSplitAt] = useState(60)
  const total = user.length + factory.length
  const isUser = currentIndex >= 0 && currentIndex < user.length
  const allFull = perf.parts.every((p) => p.lo === 0 && p.hi === 127)

  return (
    <section className="perf" aria-label="Performance">
      <div className="perf-head">
        <h2>Performance</h2>
        <button type="button" onClick={() => onLoad((currentIndex - 1 + total) % total)} aria-label="Previous performance">
          ◀
        </button>
        <select aria-label="Load performance" value={currentIndex} onChange={(e) => onLoad(Number(e.target.value))}>
          {currentIndex < 0 && <option value={-1}>(unsaved performance)</option>}
          {user.length > 0 && (
            <optgroup label="Your performances">
              {user.map((p, i) => (
                <option key={p.name} value={i}>
                  {p.name}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Factory">
            {factory.map((p, i) => (
              <option key={p.name} value={user.length + i}>
                {p.name}
              </option>
            ))}
          </optgroup>
        </select>
        <button type="button" onClick={() => onLoad((currentIndex + 1) % total)} aria-label="Next performance">
          ▶
        </button>
        <input
          type="text"
          aria-label="Performance name"
          placeholder="Performance name"
          maxLength={60}
          value={perf.name}
          onChange={(e) => onName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSave()
          }}
        />
        <button type="button" onClick={onSave}>
          Save
        </button>
        <button type="button" onClick={onDelete} disabled={!isUser}>
          Delete
        </button>

        <div className="perf-split" role="group" aria-label="Keyboard split">
          <span>Split at</span>
          <select aria-label="Split point" value={splitAt} onChange={(e) => setSplitAt(Number(e.target.value))}>
            {SPLIT_NOTES.map((n) => (
              <option key={n} value={n}>
                {noteName(n)}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => onSplit(splitAt)} title="Part 1 plays below the split point, part 2 from it upward">
            Split
          </button>
          <button type="button" onClick={onLayerAll} disabled={allFull} title="Give every part the whole keyboard, so they all sound together">
            Layer all
          </button>
        </div>
      </div>

      <div className="parts">
        {perf.parts.map((part, i) => {
          const set = (p: Partial<Part>) => onPart(part.id, p)
          const isSel = part.id === selected
          return (
            <article key={part.id} className={`part${isSel ? ' selected' : ''}${part.enabled ? '' : ' off'}`} style={{ '--part': PART_COLORS[i % PART_COLORS.length] } as React.CSSProperties}>
              <header className="part-head">
                <button type="button" className="part-pick" aria-pressed={isSel} onClick={() => onSelect(part.id)} title="Edit this part's patch below">
                  <span className="part-num">Part {i + 1}</span>
                  <span className="part-name">{part.patch.name || 'Untitled'}</span>
                </button>
                <Toggle label="On" checked={part.enabled} onChange={(enabled) => set({ enabled })} />
                <button type="button" className="ghost" disabled={perf.parts.length < 2} onClick={() => onRemove(part.id)} aria-label={`Remove part ${i + 1}`}>
                  ✕
                </button>
              </header>
              <div className="part-body">
                <Slider label="Level" value={part.level} min={0} max={1} onChange={(level) => set({ level })} />
                <Slider label="Pan" value={part.pan} min={-1} max={1} format={fmt.pan} onChange={(pan) => set({ pan })} />
                <Slider label="Low key" value={part.lo} min={0} max={127} step={1} format={noteName} onChange={(lo) => set({ lo: Math.min(lo, part.hi) })} />
                <Slider label="High key" value={part.hi} min={0} max={127} step={1} format={noteName} onChange={(hi) => set({ hi: Math.max(hi, part.lo) })} />
                <Slider label="Transpose" value={part.transpose} min={-36} max={36} step={1} format={fmt.semi} onChange={(transpose) => set({ transpose })} />
              </div>
            </article>
          )
        })}
        {perf.parts.length < MAX_PARTS && (
          <button type="button" className="part-add" onClick={onAdd}>
            + Add part
            <span>layer another patch</span>
          </button>
        )}
      </div>
    </section>
  )
}
