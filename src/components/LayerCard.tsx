import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { engine, type SampleInfo } from '../engine/engine'
import { noteName } from '../engine/recording'
import { detectRoot, SampleEditError, type SampleEditOp } from '../engine/sampleEdit'
import { FM_ALGOS, type AnalogLayer, type FMAlgo, type FMLayer, type Layer, type SampleLayer } from '../engine/types'
import { EnvSliders, fmt, Group, Segmented, Slider, Toggle } from './controls'
import { RecordButton } from './RecordButton'

export type SampleOption = SampleInfo

interface Props {
  layer: Layer
  index: number
  samples: SampleOption[]
  onChange: (patch: object) => void
  onRemove: () => void
  onUpload: (file: File) => void
  onNotice: (message: string) => void
}

const TYPE_LABEL = { analog: 'Analog', fm: 'FM', sample: 'Sample' } as const

export function LayerCard({ layer, index, samples, onChange, onRemove, onUpload, onNotice }: Props) {
  return (
    <article className={`layer ${layer.type}${layer.enabled ? '' : ' off'}`}>
      <header className="layer-head">
        <span className="layer-badge">
          {index + 1} · {TYPE_LABEL[layer.type]}
        </span>
        <Toggle label="On" checked={layer.enabled} onChange={(enabled) => onChange({ enabled })} />
        <div className="layer-mix">
          <Slider label="Level" value={layer.level} min={0} max={1} onChange={(level) => onChange({ level })} />
          <Slider label="Pan" value={layer.pan} min={-1} max={1} format={fmt.pan} onChange={(pan) => onChange({ pan })} />
        </div>
        <button type="button" className="ghost" onClick={onRemove} aria-label={`Remove layer ${index + 1}`}>
          Remove
        </button>
      </header>

      <div className="layer-body">
        {layer.type === 'analog' && <AnalogControls layer={layer} set={onChange} />}
        {layer.type === 'fm' && <FMControls layer={layer} set={onChange} />}
        {layer.type === 'sample' && <SampleControls layer={layer} set={onChange} samples={samples} onUpload={onUpload} onNotice={onNotice} />}

        <Group title="Amp envelope">
          <EnvSliders value={layer.amp} onChange={(amp) => onChange({ amp })} />
          <Slider label="Velocity" value={layer.velSens} min={0} max={1} onChange={(velSens) => onChange({ velSens })} />
        </Group>

        <Group title="Pitch & LFO">
          <Slider
            label="Transpose"
            value={layer.transpose}
            min={-24}
            max={24}
            step={1}
            format={fmt.semi}
            onChange={(transpose) => onChange({ transpose })}
          />
          <Slider label="Fine" value={layer.fine} min={-50} max={50} step={1} format={fmt.cents} onChange={(fine) => onChange({ fine })} />
          <Slider
            label="LFO rate"
            value={layer.lfo.rate}
            min={0.05}
            max={20}
            exp
            format={fmt.hz}
            onChange={(rate) => onChange({ lfo: { ...layer.lfo, rate } })}
          />
          <Slider
            label="→ Pitch"
            value={layer.lfo.pitch}
            min={0}
            max={100}
            step={1}
            format={fmt.cents}
            onChange={(pitch) => onChange({ lfo: { ...layer.lfo, pitch } })}
          />
          {layer.type !== 'fm' && (
            <Slider label="→ Filter" value={layer.lfo.filter} min={0} max={1} onChange={(filter) => onChange({ lfo: { ...layer.lfo, filter } })} />
          )}
          <Slider label="→ Pan" value={layer.lfo.pan} min={0} max={1} onChange={(pan) => onChange({ lfo: { ...layer.lfo, pan } })} />
        </Group>
      </div>
    </article>
  )
}

// ---------------------------------------------------------------- analog

function AnalogControls({ layer, set }: { layer: AnalogLayer; set: (p: Partial<AnalogLayer>) => void }) {
  return (
    <>
      <Group title="Oscillators">
        <Segmented
          label="Waveform"
          value={layer.wave}
          onChange={(wave) => set({ wave })}
          options={[
            { value: 0, label: 'Saw' },
            { value: 1, label: 'Pulse' },
            { value: 2, label: 'Tri' },
            { value: 3, label: 'Sine' },
          ]}
        />
        {layer.wave === 1 && <Slider label="Pulse width" value={layer.pw} min={0.05} max={0.95} onChange={(pw) => set({ pw })} />}
        <Slider label="Osc level" value={layer.osc ?? 1} min={0} max={1} onChange={(osc) => set({ osc })} />
        <Slider label="Unison" value={layer.unison} min={1} max={7} step={1} format={fmt.int} onChange={(unison) => set({ unison })} />
        <Slider label="Detune" value={layer.detune} min={0} max={60} step={0.5} format={fmt.cents} onChange={(detune) => set({ detune })} />
        <Slider label="Stereo spread" value={layer.spread} min={0} max={1} onChange={(spread) => set({ spread })} />
        <Slider label="Sub" value={layer.sub} min={0} max={1} onChange={(sub) => set({ sub })} />
        <Slider label="Noise" value={layer.noise} min={0} max={1} onChange={(noise) => set({ noise })} />
      </Group>

      <Group title="Filter">
        <Segmented
          label="Filter type"
          value={layer.filterType}
          onChange={(filterType) => set({ filterType })}
          options={[
            { value: 0, label: 'Low' },
            { value: 1, label: 'Band' },
            { value: 2, label: 'High' },
          ]}
        />
        <Slider label="Cutoff" value={layer.cutoff} min={30} max={18000} exp format={fmt.hz} onChange={(cutoff) => set({ cutoff })} />
        <Slider label="Resonance" value={layer.res} min={0} max={1} onChange={(res) => set({ res })} />
        <Slider label="Env amount" value={layer.envAmt} min={-1} max={1} format={fmt.bipolar} onChange={(envAmt) => set({ envAmt })} />
        <Slider label="Key track" value={layer.keyTrack} min={0} max={1} onChange={(keyTrack) => set({ keyTrack })} />
      </Group>

      <Group title="Filter envelope">
        <EnvSliders value={layer.fenv} onChange={(fenv) => set({ fenv })} />
      </Group>
    </>
  )
}

// ---------------------------------------------------------------- FM

function AlgoDiagram({ algo }: { algo: FMAlgo }) {
  const cols = Math.max(...algo.pos.map((p) => p[0]))
  const rows = Math.max(...algo.pos.map((p) => p[1]))
  const x = (c: number) => 39 + (c - cols / 2) * 12.5
  const y = (r: number) => 39 - (r - rows / 2) * 12.5
  return (
    <svg viewBox="0 0 78 78" width="74" height="74" aria-hidden="true">
      {algo.mods.map((mods, target) =>
        mods.map((m) => (
          <line
            key={`${m}-${target}`}
            x1={x(algo.pos[m][0])}
            y1={y(algo.pos[m][1])}
            x2={x(algo.pos[target][0])}
            y2={y(algo.pos[target][1])}
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.6"
          />
        )),
      )}
      {algo.pos.map(([c, r], i) => (
        <g key={i}>
          <rect
            x={x(c) - 5}
            y={y(r) - 5}
            width="10"
            height="10"
            rx="2"
            fill={algo.carriers.includes(i) ? 'currentColor' : 'var(--panel)'}
            stroke="currentColor"
            strokeWidth="1.2"
          />
          <text
            x={x(c)}
            y={y(r) + 2.8}
            textAnchor="middle"
            fontSize="7.5"
            fontWeight="700"
            fill={algo.carriers.includes(i) ? 'var(--panel)' : 'currentColor'}
          >
            {i + 1}
          </text>
        </g>
      ))}
    </svg>
  )
}

function FMControls({ layer, set }: { layer: FMLayer; set: (p: Partial<FMLayer>) => void }) {
  const algo = FM_ALGOS[layer.algorithm] ?? FM_ALGOS[0]
  const setOp = (i: number, p: object) => set({ ops: layer.ops.map((op, j) => (j === i ? { ...op, ...p } : op)) })
  return (
    <>
      <Group title="Algorithm" wide>
        <div className="algos" role="group" aria-label="FM algorithm">
          {FM_ALGOS.map((a, i) => (
            <button
              key={i}
              type="button"
              aria-pressed={i === layer.algorithm}
              aria-label={`Algorithm ${i + 1}`}
              title={`Algorithm ${i + 1} — filled boxes are carriers`}
              onClick={() => set({ algorithm: i })}
            >
              <AlgoDiagram algo={a} />
            </button>
          ))}
        </div>
        <div className="algo-params">
          <Slider label={`Op ${algo.fb + 1} feedback`} value={layer.feedback} min={0} max={1} onChange={(feedback) => set({ feedback })} />
          <Slider
            label="Stereo detune"
            value={layer.detune}
            min={0}
            max={30}
            step={0.5}
            format={(v) => (v === 0 ? 'mono' : fmt.cents(v))}
            onChange={(detune) => set({ detune })}
          />
          <Slider label="Stereo spread" value={layer.spread} min={0} max={1} onChange={(spread) => set({ spread })} />
        </div>
      </Group>

      <Group title="Operators" wide>
        <div className="ops">
          {layer.ops.map((op, i) => (
            <div className="op" key={i}>
              <span className={`op-tag${algo.carriers.includes(i) ? ' carrier' : ''}`} title={algo.carriers.includes(i) ? 'Carrier' : 'Modulator'}>
                {i + 1}
              </span>
              <Slider label="Ratio" value={op.ratio} min={0.25} max={16} step={0.01} format={fmt.ratio} onChange={(ratio) => setOp(i, { ratio })} />
              <Slider label="Level" value={op.level} min={0} max={1} onChange={(level) => setOp(i, { level })} />
              <EnvSliders value={op.env} onChange={(env) => setOp(i, { env })} />
            </div>
          ))}
        </div>
      </Group>
    </>
  )
}

// ---------------------------------------------------------------- sample

interface WaveformProps {
  layer: SampleLayer
  /** Changes whenever the sample's audio does. */
  rev: number
  /** Edit selection as fractions of the length; drawn and draggable when onSel is given. */
  sel: [number, number]
  onSel?: (sel: [number, number]) => void
}

function Waveform({ layer, rev, sel, onSel }: WaveformProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ anchor: number; moved: boolean } | null>(null)
  const { sampleId, loop, loopStart, loopEnd, start } = layer
  const selecting = !!onSel
  const [selA, selB] = sel

  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    canvas.width = w * dpr
    canvas.height = h * dpr
    const g = canvas.getContext('2d')!
    g.scale(dpr, dpr)
    g.clearRect(0, 0, w, h)
    const s = engine.samples.get(sampleId)
    if (!s) return
    const css = getComputedStyle(canvas)
    const accent = css.getPropertyValue('--accent')
    const n = s.channels[0].length

    if (loop) {
      g.fillStyle = css.getPropertyValue('--accent-dim')
      g.fillRect(loopStart * w, 0, Math.max(1, (loopEnd - loopStart) * w), h)
    }
    // One lane per channel, min/max per pixel column.
    s.channels.forEach((ch, c) => {
      const laneH = h / s.channels.length
      const mid = laneH * (c + 0.5)
      g.fillStyle = accent
      for (let px = 0; px < w; px++) {
        const a = Math.floor((px / w) * n)
        const b = Math.max(a + 1, Math.floor(((px + 1) / w) * n))
        const stride = Math.max(1, Math.floor((b - a) / 64))
        let lo = 1
        let hi = -1
        for (let i = a; i < b; i += stride) {
          const v = ch[i]
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
        const y0 = mid - hi * laneH * 0.46
        const y1 = mid - lo * laneH * 0.46
        g.fillRect(px, y0, 1, Math.max(1, y1 - y0))
      }
    })
    g.fillStyle = css.getPropertyValue('--text')
    g.fillRect(Math.min(w - 1, start * w), 0, 1, h)
    if (selecting && (selA > 0 || selB < 1)) {
      // Dim what lies outside the edit selection and mark its edges.
      g.fillStyle = 'rgb(0 0 0 / 0.55)'
      g.fillRect(0, 0, selA * w, h)
      g.fillRect(selB * w, 0, w - selB * w, h)
      g.fillStyle = css.getPropertyValue('--text')
      g.fillRect(Math.min(w - 2, selA * w), 0, 2, h)
      g.fillRect(Math.max(0, selB * w - 2), 0, 2, h)
    }
  }, [sampleId, loop, loopStart, loopEnd, start, rev, selecting, selA, selB])

  const frac = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
  }
  const s = engine.samples.get(sampleId)
  const seconds = s ? s.channels[0].length / s.sr : 0
  return (
    <div className="waveform">
      <canvas
        ref={ref}
        className={selecting ? 'selecting' : undefined}
        onPointerDown={
          onSel &&
          ((e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { anchor: frac(e), moved: false }
          })
        }
        onPointerMove={
          onSel &&
          ((e) => {
            const d = drag.current
            if (!d) return
            const f = frac(e)
            if (!d.moved && Math.abs(f - d.anchor) * e.currentTarget.clientWidth < 3) return
            d.moved = true
            onSel([Math.min(d.anchor, f), Math.max(d.anchor, f)])
          })
        }
        onPointerUp={
          onSel &&
          (() => {
            // A plain click (no drag) selects everything again.
            if (drag.current && !drag.current.moved) onSel([0, 1])
            drag.current = null
          })
        }
        onPointerCancel={() => (drag.current = null)}
      />
      <span className="waveform-info">
        {s
          ? `${s.channels.length === 2 ? 'Stereo' : 'Mono'} · ${fmt.time(seconds)}${
              selecting && (selA > 0 || selB < 1) ? ` · selected ${fmt.time(selA * seconds)} to ${fmt.time(selB * seconds)}` : ''
            }`
          : 'Sample not loaded'}
      </span>
    </div>
  )
}

function SampleControls({
  layer,
  set,
  samples,
  onUpload,
  onNotice,
}: {
  layer: SampleLayer
  set: (p: Partial<SampleLayer>) => void
  samples: SampleOption[]
  onUpload: (file: File) => void
  onNotice: (message: string) => void
}) {
  const current = samples.find((s) => s.id === layer.sampleId)
  const missing = !current
  const id = layer.sampleId
  const [editing, setEditing] = useState(false)
  const [sel, setSel] = useState<[number, number]>([0, 1])
  const previewId = useSyncExternalStore(
    (fn) => engine.subscribe(fn),
    () => engine.previewId,
  )
  const playing = previewId === id
  const whole = sel[0] <= 0 && sel[1] >= 1
  const editable = !!current && !current.builtin
  const data = engine.samples.get(id)
  const root = data?.root ?? 60
  const rootNote = Math.round(root)
  const rootCents = Math.round((root - rootNote) * 100)

  // The selection belongs to one sample: start over when the layer switches to another.
  useEffect(() => setSel([0, 1]), [id])

  // The layer's start and loop points are fractions of the length, so they go stale when it changes.
  const lengthChanged = () => {
    setSel([0, 1])
    set({ start: 0, loopStart: 0, loopEnd: 1 })
  }
  const edit = (op: SampleEditOp) => {
    try {
      engine.editSample(id, { op, from: sel[0], to: sel[1] })
      if (op === 'trim' || op === 'cut') lengthChanged()
      onNotice('')
    } catch (e) {
      onNotice(e instanceof SampleEditError ? e.message : 'That edit could not be applied.')
    }
  }
  const part = whole ? 'the whole sample' : 'the selection'

  return (
    <>
      <Group title="Sample" wide>
        <div className="sample-pick">
          <select
            aria-label="Sample"
            value={layer.sampleId}
            onChange={(e) => {
              const s = engine.samples.get(e.target.value)
              set({ sampleId: e.target.value, loop: s?.loop ?? false, loopStart: 0, loopEnd: 1, start: 0 })
            }}
          >
            {missing && <option value={layer.sampleId}>(missing sample)</option>}
            {samples.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <label className="file-button">
            Load audio file…
            <input
              type="file"
              accept="audio/*"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) onUpload(f)
                e.target.value = ''
              }}
            />
          </label>
          <RecordButton
            label="Record mic"
            onError={onNotice}
            onRecorded={(r) => {
              set({ sampleId: r.sample.id, loop: false, loopStart: 0, loopEnd: 1, start: 0 })
              onNotice(`Recorded ${fmt.time(r.seconds)}${r.pitch ? `, tuned from its detected pitch (${r.pitch})` : ''}.`)
            }}
          />
          <Toggle label="Loop" checked={layer.loop} onChange={(loop) => set({ loop })} />
        </div>
        <div className="sample-pick">
          <button
            type="button"
            disabled={missing}
            aria-pressed={playing}
            title="Plays the sample on its own at its original pitch, without the layer's envelope, filter or effects"
            onClick={() => (playing ? engine.stopPreview() : void engine.preview(id, editing ? sel[0] : 0, editing ? sel[1] : 1))}
          >
            {playing ? '■ Stop' : editing && !whole ? '▶ Play selection' : '▶ Play sample'}
          </button>
          <button type="button" disabled={missing} aria-pressed={editing} onClick={() => setEditing(!editing)}>
            Edit sample
          </button>
          {editable && (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                if (window.confirm(`Delete the sample “${current.name}”? Any patch that uses it will fall silent. This can't be undone.`)) {
                  engine.removeSample(current.id)
                  setEditing(false)
                }
              }}
            >
              Delete sample
            </button>
          )}
        </div>
        <Waveform layer={layer} rev={current?.rev ?? -1} sel={sel} onSel={editing && editable ? setSel : undefined} />
        {editing && current && !editable && (
          <div className="sample-edit">
            <p className="hint">Built-in samples can't be changed or deleted. Make a copy to edit; this layer will switch to it.</p>
            <button
              type="button"
              onClick={() => {
                const copy = engine.copySample(id)
                if (copy) set({ sampleId: copy.id })
              }}
            >
              Make an editable copy
            </button>
          </div>
        )}
        {editing && editable && (
          <div className="sample-edit">
            <p className="hint">Drag across the waveform to select part of it; click it to select everything again. Edits change the sample in every patch that uses it.</p>
            <div className="sample-tools" role="group" aria-label="Sample edits">
              <button type="button" disabled={whole} title="Keep only the selection" onClick={() => edit('trim')}>
                Trim to selection
              </button>
              <button type="button" disabled={whole} title="Remove the selection and close the gap" onClick={() => edit('cut')}>
                Cut selection
              </button>
              <button type="button" title={`Fade in across ${part}`} onClick={() => edit('fadeIn')}>
                Fade in
              </button>
              <button type="button" title={`Fade out across ${part}`} onClick={() => edit('fadeOut')}>
                Fade out
              </button>
              <button type="button" title={`Reverse ${part}`} onClick={() => edit('reverse')}>
                Reverse
              </button>
              <button type="button" disabled={whole} title="Replace the selection with silence" onClick={() => edit('silence')}>
                Silence
              </button>
              <button type="button" title="Bring the loudest point of the whole sample up to full level" onClick={() => edit('normalize')}>
                Normalise
              </button>
              <button
                type="button"
                className="ghost"
                disabled={!current.canUndo}
                onClick={() => {
                  engine.undoSample(id)
                  lengthChanged()
                }}
              >
                Undo
              </button>
            </div>
            <div className="sample-params">
              <label className="sample-name">
                <span className="slider-label">Name</span>
                <input type="text" value={current.name} maxLength={60} onChange={(e) => engine.renameSample(id, e.target.value)} />
              </label>
              <Slider
                label="Root note"
                value={rootNote}
                min={0}
                max={127}
                step={1}
                format={noteName}
                onChange={(n) => engine.setSampleRoot(id, n + rootCents / 100)}
              />
              <Slider
                label="Root fine"
                value={rootCents}
                min={-50}
                max={50}
                step={1}
                format={fmt.cents}
                onChange={(c) => engine.setSampleRoot(id, rootNote + c / 100)}
              />
              <button
                type="button"
                title="Work out the sample's pitch and set the root note from it, so it plays in tune"
                onClick={() => {
                  const r = data ? detectRoot(data.channels, data.sr) : null
                  if (r === null) onNotice('No clear pitch was found in this sample. Set the root note by hand.')
                  else {
                    engine.setSampleRoot(id, r)
                    onNotice(`Root note set to ${noteName(r)} from the detected pitch.`)
                  }
                }}
              >
                Detect pitch
              </button>
            </div>
          </div>
        )}
        <div className="sample-params">
          <Slider label="Start" value={layer.start} min={0} max={0.95} onChange={(start) => set({ start })} />
          {layer.loop && (
            <>
              <Slider
                label="Loop start"
                value={layer.loopStart}
                min={0}
                max={1}
                step={0.001}
                format={(v) => `${(v * 100).toFixed(1)}%`}
                onChange={(v) => set({ loopStart: Math.min(v, layer.loopEnd - 0.001) })}
              />
              <Slider
                label="Loop end"
                value={layer.loopEnd}
                min={0}
                max={1}
                step={0.001}
                format={(v) => `${(v * 100).toFixed(1)}%`}
                onChange={(v) => set({ loopEnd: Math.max(v, layer.loopStart + 0.001) })}
              />
            </>
          )}
        </div>
      </Group>

      <Group title="Tone & width">
        <Slider
          label="Stereo width"
          value={layer.width}
          min={0}
          max={2}
          format={(v) => (v === 0 ? 'mono' : fmt.pct(v))}
          onChange={(width) => set({ width })}
        />
        <Slider
          label="Low-pass"
          value={layer.cutoff}
          min={100}
          max={20000}
          exp
          format={(v) => (v >= 19000 ? 'open' : fmt.hz(v))}
          onChange={(cutoff) => set({ cutoff })}
        />
        <Slider label="Resonance" value={layer.res} min={0} max={1} onChange={(res) => set({ res })} />
      </Group>
    </>
  )
}
