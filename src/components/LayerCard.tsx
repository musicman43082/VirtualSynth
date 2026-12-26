import { useEffect, useRef } from 'react'
import { engine } from '../engine/engine'
import { FM_ALGOS, type AnalogLayer, type FMAlgo, type FMLayer, type Layer, type SampleLayer } from '../engine/types'
import { EnvSliders, fmt, Group, Segmented, Slider, Toggle } from './controls'

export interface SampleOption {
  id: string
  name: string
}

interface Props {
  layer: Layer
  index: number
  samples: SampleOption[]
  onChange: (patch: object) => void
  onRemove: () => void
  onUpload: (file: File) => void
}

const TYPE_LABEL = { analog: 'Analog', fm: 'FM', sample: 'Sample' } as const

export function LayerCard({ layer, index, samples, onChange, onRemove, onUpload }: Props) {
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
        {layer.type === 'sample' && <SampleControls layer={layer} set={onChange} samples={samples} onUpload={onUpload} />}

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

function Waveform({ layer }: { layer: SampleLayer }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { sampleId, loop, loopStart, loopEnd, start } = layer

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
  }, [sampleId, loop, loopStart, loopEnd, start])

  const s = engine.samples.get(sampleId)
  return (
    <div className="waveform">
      <canvas ref={ref} />
      <span className="waveform-info">
        {s ? `${s.channels.length === 2 ? 'Stereo' : 'Mono'} · ${fmt.time(s.channels[0].length / s.sr)}` : 'Sample not loaded'}
      </span>
    </div>
  )
}

function SampleControls({
  layer,
  set,
  samples,
  onUpload,
}: {
  layer: SampleLayer
  set: (p: Partial<SampleLayer>) => void
  samples: SampleOption[]
  onUpload: (file: File) => void
}) {
  const missing = !samples.some((s) => s.id === layer.sampleId)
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
          <Toggle label="Loop" checked={layer.loop} onChange={(loop) => set({ loop })} />
        </div>
        <Waveform layer={layer} />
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
