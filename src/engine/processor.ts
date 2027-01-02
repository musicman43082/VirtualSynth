// VirtSyn DSP engine. Runs inside an AudioWorkletGlobalScope.
//
// Signal path (stereo throughout):
//   voice → [layer stack: analog | fm | sample] → per-layer amp env + pan
//         → part sum → chorus → delay → reverb → part level + balance
//         → sum of parts → master → soft clip → L/R
//
// A performance holds up to four parts. Each part is a complete patch with its own
// effects and keyboard zone; a note plays every enabled part whose zone contains it.

import { Arp } from './arp'
import { FM_ALGOS, FM_OPS } from './types'
import type { AnalogLayer, EngineMsg, EnvParams, FMLayer, Fx, Layer, Part, Performance, PlayParams, SampleLayer } from './types'

const SR = sampleRate
const TAU = Math.PI * 2
const QPI = Math.PI / 4
const MAX_VOICES = 24
const FM_INDEX = 10 // radians of phase modulation from a modulator at full level
const HEADROOM = 0.35

const noteHz = (n: number) => 440 * Math.pow(2, (n - 69) / 12)
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

// Scratch buffers a layer renders into before it is enveloped and panned.
let tL = new Float32Array(128)
let tR = new Float32Array(128)

interface Sample {
  l: Float32Array
  r: Float32Array
  sr: number
  root: number
}
const samples = new Map<string, Sample>()

// Performance controllers, shared by every voice.
let bend = 0 // pitch bend, semitones
let modWheel = 0 // 0..1, adds vibrato on top of each layer's own LFO depth
const MOD_VIBRATO_CENTS = 50

// ---------------------------------------------------------------- building blocks

class Env {
  stage = 0 // 0 idle, 1 attack, 2 decay/sustain, 3 release
  v = 0
  private aInc = 1
  private dCoef = 0
  private rCoef = 0
  private s = 1

  set(p: EnvParams) {
    this.aInc = 1 / Math.max(1, p.a * SR)
    this.dCoef = Math.exp(-4.6 / Math.max(1, p.d * SR))
    this.rCoef = Math.exp(-6.9 / Math.max(1, p.r * SR))
    this.s = p.s
  }
  on() {
    this.stage = 1
  }
  off() {
    if (this.stage) this.stage = 3
  }
  next(): number {
    switch (this.stage) {
      case 1:
        this.v += this.aInc
        if (this.v >= 1) {
          this.v = 1
          this.stage = 2
        }
        break
      case 2:
        this.v = this.s + (this.v - this.s) * this.dCoef
        break
      case 3:
        this.v *= this.rCoef
        if (this.v < 0.0005) {
          this.v = 0
          this.stage = 0
        }
        break
    }
    return this.v
  }
}

/** Trapezoidal state-variable filter (stable under fast cutoff modulation). */
class SVF {
  private ic1 = 0
  private ic2 = 0
  a1 = 0
  a2 = 0
  a3 = 0
  k = 2

  set(fc: number, res: number) {
    const g = Math.tan((Math.PI * clamp(fc, 20, SR * 0.45)) / SR)
    this.k = 2 - 1.96 * res
    this.a1 = 1 / (1 + g * (g + this.k))
    this.a2 = g * this.a1
    this.a3 = g * this.a2
  }
  copy(o: SVF) {
    this.a1 = o.a1
    this.a2 = o.a2
    this.a3 = o.a3
    this.k = o.k
  }
  /** type: 0 low-pass, 1 band-pass, 2 high-pass */
  tick(x: number, type: number): number {
    const v3 = x - this.ic2
    const v1 = this.a1 * this.ic1 + this.a2 * v3
    const v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3
    this.ic1 = 2 * v1 - this.ic1
    this.ic2 = 2 * v2 - this.ic2
    return type === 0 ? v2 : type === 1 ? v1 : x - this.k * v1 - v2
  }
}

/** Band-limiting correction for saw/pulse discontinuities. */
function blep(t: number, dt: number): number {
  if (t < dt) {
    t /= dt
    return t + t - t * t - 1
  }
  if (t > 1 - dt) {
    t = (t - 1) / dt
    return t * t + t + t + 1
  }
  return 0
}

// ---------------------------------------------------------------- layer voices

abstract class LayerVoice<P extends Layer = Layer> {
  env = new Env()
  private lfoPh = 0
  private gL = 0
  private gR = 0
  private fresh = true

  constructor(
    public p: P,
    public note: number,
    public vel: number,
  ) {
    this.env.on()
  }

  /** Render one block, adding into oL/oR. Returns false once the layer is silent. */
  abstract render(oL: Float32Array, oR: Float32Array, n: number): boolean

  release() {
    this.env.off()
  }

  /** Start the envelopes again from wherever they are, for a new note on a mono voice. */
  retrigger(vel: number) {
    this.vel = vel
    this.env.on()
  }

  protected lfo(n: number): number {
    const v = Math.sin(this.lfoPh)
    this.lfoPh += (TAU * this.p.lfo.rate * n) / SR
    if (this.lfoPh > TAU) this.lfoPh -= TAU
    return v
  }

  protected pitch(lfo: number): number {
    const p = this.p
    return this.note + bend + p.transpose + p.fine / 100 + (lfo * (p.lfo.pitch + modWheel * MOD_VIBRATO_CENTS)) / 100
  }

  /** Apply amp envelope, level, velocity and equal-power pan to tL/tR. */
  protected mix(oL: Float32Array, oR: Float32Array, n: number, lfo: number): boolean {
    const p = this.p
    const env = this.env
    env.set(p.amp)
    const a = (clamp(p.pan + lfo * p.lfo.pan, -1, 1) + 1) * QPI
    const g = p.level * p.level * (1 - p.velSens + p.velSens * this.vel)
    const targetL = Math.cos(a) * g
    const targetR = Math.sin(a) * g
    if (this.fresh) {
      this.gL = targetL
      this.gR = targetR
      this.fresh = false
    }
    const dL = (targetL - this.gL) / n
    const dR = (targetR - this.gR) / n
    for (let i = 0; i < n; i++) {
      const e = env.next()
      this.gL += dL
      this.gR += dR
      oL[i] += tL[i] * e * this.gL
      oR[i] += tR[i] * e * this.gR
    }
    return env.stage !== 0
  }
}

class AnalogVoice extends LayerVoice<AnalogLayer> {
  private ph = new Float64Array(7)
  private subPh = 0
  private fenv = new Env()
  private fL = new SVF()
  private fR = new SVF()

  constructor(p: AnalogLayer, note: number, vel: number) {
    super(p, note, vel)
    // Free-running phases keep unison voices decorrelated (wider stereo image).
    for (let i = 1; i < 7; i++) this.ph[i] = Math.random()
    this.fenv.on()
  }

  release() {
    super.release()
    this.fenv.off()
  }

  retrigger(vel: number) {
    super.retrigger(vel)
    this.fenv.on()
  }

  render(oL: Float32Array, oR: Float32Array, n: number): boolean {
    const p = this.p
    const lfo = this.lfo(n)
    const f0 = noteHz(this.pitch(lfo))
    const U = clamp(p.unison | 0, 1, 7)
    const norm = ((p.osc ?? 1) * Math.SQRT2) / Math.sqrt(U)
    const wave = p.wave
    const pw = clamp(p.pw, 0.05, 0.95)
    tL.fill(0, 0, n)
    tR.fill(0, 0, n)

    for (let u = 0; u < U; u++) {
      // d runs -1..1 across the unison set: flat voices sit left, sharp voices right.
      const d = U === 1 ? 0 : -1 + (2 * u) / (U - 1)
      const dt = Math.min((f0 * Math.pow(2, (d * p.detune) / 1200)) / SR, 0.45)
      const a = (d * p.spread + 1) * QPI
      const gl = Math.cos(a) * norm
      const gr = Math.sin(a) * norm
      let t = this.ph[u]
      for (let i = 0; i < n; i++) {
        let x: number
        if (wave === 0) x = 2 * t - 1 - blep(t, dt)
        else if (wave === 1) {
          let t2 = t + 1 - pw
          if (t2 >= 1) t2 -= 1
          // Subtract the pulse's DC offset (2·pw − 1) so narrow pulses stay centred.
          x = (t < pw ? 1 : -1) + blep(t, dt) - blep(t2, dt) - (2 * pw - 1)
        } else if (wave === 2) x = 1 - 4 * Math.abs(t - 0.5)
        else x = Math.sin(TAU * t)
        tL[i] += x * gl
        tR[i] += x * gr
        t += dt
        if (t >= 1) t -= 1
      }
      this.ph[u] = t
    }

    if (p.sub > 0) {
      const dt = Math.min(f0 / 2 / SR, 0.45)
      let t = this.subPh
      for (let i = 0; i < n; i++) {
        let t2 = t + 0.5
        if (t2 >= 1) t2 -= 1
        const x = ((t < 0.5 ? 1 : -1) + blep(t, dt) - blep(t2, dt)) * p.sub
        tL[i] += x
        tR[i] += x
        t += dt
        if (t >= 1) t -= 1
      }
      this.subPh = t
    }

    if (p.noise > 0) {
      for (let i = 0; i < n; i++) {
        const x = (Math.random() * 2 - 1) * p.noise
        tL[i] += x
        tR[i] += x
      }
    }

    // Filter, with cutoff recomputed at control rate (every 16 samples).
    const fenv = this.fenv
    fenv.set(p.fenv)
    const offset = (p.keyTrack * (this.note - 60)) / 12 + lfo * p.lfo.filter * 4
    const type = p.filterType
    let fe = fenv.v
    for (let i = 0; i < n; i++) {
      if ((i & 15) === 0) {
        this.fL.set(p.cutoff * Math.pow(2, p.envAmt * 7 * fe + offset), p.res)
        this.fR.copy(this.fL)
      }
      fe = fenv.next()
      tL[i] = this.fL.tick(tL[i], type)
      tR[i] = this.fR.tick(tR[i], type)
    }

    return this.mix(oL, oR, n, lfo)
  }
}

class FMVoice extends LayerVoice<FMLayer> {
  // Two complete 6-operator stacks (left / right) share envelopes.
  private ph = new Float64Array(FM_OPS * 2)
  private inc = new Float64Array(FM_OPS * 2)
  private out = new Float64Array(FM_OPS)
  private lvl = new Float64Array(FM_OPS)
  private ea = new Float64Array(FM_OPS)
  private fb1 = new Float64Array(2)
  private fb2 = new Float64Array(2)
  private envs: Env[] = []

  constructor(p: FMLayer, note: number, vel: number) {
    super(p, note, vel)
    for (let i = 0; i < FM_OPS; i++) {
      const e = new Env()
      e.on()
      this.envs.push(e)
    }
  }

  release() {
    super.release()
    for (const e of this.envs) e.off()
  }

  retrigger(vel: number) {
    super.retrigger(vel)
    for (const e of this.envs) e.on()
  }

  render(oL: Float32Array, oR: Float32Array, n: number): boolean {
    const p = this.p
    const lfo = this.lfo(n)
    const f0 = noteHz(this.pitch(lfo))
    const alg = FM_ALGOS[p.algorithm] ?? FM_ALGOS[0]
    const stacks = p.detune > 0 ? 2 : 1
    const { ph, inc, out, lvl, ea, fb1, fb2, envs } = this

    for (let i = 0; i < FM_OPS; i++) {
      const op = p.ops[i]
      if (!op) {
        lvl[i] = 0
        continue
      }
      lvl[i] = op.level * op.level
      envs[i].set(op.env)
      for (let s = 0; s < stacks; s++) {
        const det = stacks === 2 ? Math.pow(2, ((s ? 1 : -1) * p.detune) / 2400) : 1
        inc[s * FM_OPS + i] = Math.min((f0 * op.ratio * det) / SR, 0.49)
      }
    }

    const cg = 1 / Math.sqrt(alg.carriers.length)
    const a = (1 - p.spread) * QPI // stack 0 pan angle; stack 1 mirrors it
    const g0L = stacks === 2 ? Math.cos(a) : 1
    const g0R = stacks === 2 ? Math.sin(a) : 1
    const fb = p.feedback * 1.5
    const fbOp = alg.fb
    const mods = alg.mods
    const carriers = alg.carriers

    for (let i = 0; i < n; i++) {
      for (let k = 0; k < FM_OPS; k++) ea[k] = envs[k].next() * lvl[k]
      let l = 0
      let r = 0
      for (let s = 0; s < stacks; s++) {
        const b = s * FM_OPS
        for (let k = FM_OPS - 1; k >= 0; k--) {
          let m = 0
          const mk = mods[k]
          for (let j = 0; j < mk.length; j++) m += out[mk[j]]
          m *= FM_INDEX
          if (k === fbOp) m += fb * (fb1[s] + fb2[s])
          const o = Math.sin(TAU * ph[b + k] + m) * ea[k]
          out[k] = o
          if (k === fbOp) {
            fb2[s] = fb1[s]
            fb1[s] = o
          }
          let t = ph[b + k] + inc[b + k]
          if (t >= 1) t -= 1
          ph[b + k] = t
        }
        let c = 0
        for (let j = 0; j < carriers.length; j++) c += out[carriers[j]]
        c *= cg
        if (s === 0) {
          l += c * g0L
          r += c * g0R
        } else {
          l += c * g0R
          r += c * g0L
        }
      }
      tL[i] = l
      tR[i] = r
    }

    return this.mix(oL, oR, n, lfo)
  }
}

class SampleVoice extends LayerVoice<SampleLayer> {
  private pos = -1
  private fL = new SVF()
  private fR = new SVF()

  retrigger(vel: number) {
    super.retrigger(vel)
    this.pos = -1
  }

  render(oL: Float32Array, oR: Float32Array, n: number): boolean {
    const p = this.p
    const smp = samples.get(p.sampleId)
    if (!smp) return false
    const lfo = this.lfo(n)
    const L = smp.l
    const R = smp.r
    const len = L.length
    if (len < 4) return false
    if (this.pos < 0) this.pos = p.start * (len - 2)

    const rate = (Math.pow(2, (this.pitch(lfo) - smp.root) / 12) * smp.sr) / SR
    let ls = Math.floor(p.loopStart * len)
    let le = Math.floor(p.loopEnd * len)
    if (le - ls < 2) {
      ls = 0
      le = len
    }
    const looping = p.loop
    const end = looping ? le : len - 1
    const useFilter = p.cutoff < 19000
    if (useFilter) {
      this.fL.set(p.cutoff * Math.pow(2, lfo * p.lfo.filter * 4), p.res)
      this.fR.copy(this.fL)
    }
    const width = p.width
    let pos = this.pos
    let done = false

    for (let i = 0; i < n; i++) {
      if (pos >= end) {
        if (looping) pos = ls + ((pos - ls) % (le - ls))
        else {
          tL.fill(0, i, n)
          tR.fill(0, i, n)
          done = true
          break
        }
      }
      const i0 = pos | 0
      let i1 = i0 + 1
      if (looping && i1 >= le) i1 = ls
      const fr = pos - i0
      let l = L[i0] + (L[i1] - L[i0]) * fr
      let r = R[i0] + (R[i1] - R[i0]) * fr
      if (width !== 1) {
        const m = (l + r) * 0.5
        const s = (l - r) * 0.5 * width
        l = m + s
        r = m - s
      }
      if (useFilter) {
        l = this.fL.tick(l, 0)
        r = this.fR.tick(r, 0)
      }
      tL[i] = l
      tR[i] = r
      pos += rate
    }
    this.pos = pos

    return this.mix(oL, oR, n, lfo) && !done
  }
}

function makeLayerVoice(p: Layer, note: number, vel: number): LayerVoice {
  switch (p.type) {
    case 'analog':
      return new AnalogVoice(p, note, vel)
    case 'fm':
      return new FMVoice(p, note, vel)
    case 'sample':
      return new SampleVoice(p, note, vel)
  }
}

class Voice {
  key = 0 // the key that was pressed (the sounding note also includes the part's transpose)
  part: PartState | null = null
  active = false
  held = false // key is down
  sustained = false // key is up but the sustain pedal holds it
  arp = false // played by the arpeggiator, so the keys and pedal don't end it
  age = 0
  layers: LayerVoice[] = []
  pitch = 60 // where the glide is now, as a note number
  private from = 60
  private to = 60
  private travel = 1 // 0..1 along the glide

  release() {
    this.held = false
    this.sustained = false
    for (const lv of this.layers) lv.release()
  }

  /** Head for a note, starting from another pitch (the same one for no glide). */
  moveTo(note: number, from: number) {
    this.from = from
    this.to = note
    this.pitch = from
    this.travel = from === note ? 1 : 0
  }

  /** Set the layers' note for the next n samples. */
  glide(n: number, p: PlayParams) {
    if (p.glide === 'off') this.travel = 1
    this.pitch = this.from + (this.to - this.from) * this.travel
    const note = p.glide === 'glissando' ? Math.round(this.pitch) : this.pitch
    for (const lv of this.layers) lv.note = note
    if (this.travel < 1) this.travel = Math.min(1, this.travel + n / (Math.max(0.001, p.time) * SR))
  }
}

// ---------------------------------------------------------------- stereo effects

class Chorus {
  private bL = new Float32Array(8192)
  private bR = new Float32Array(8192)
  private w = 0
  private ph = 0

  process(L: Float32Array, R: Float32Array, n: number, p: Fx['chorus']) {
    if (p.mix <= 0) return
    const { bL, bR } = this
    const base = 0.014 * SR
    const depth = p.depth * 0.006 * SR
    const inc = (TAU * p.rate) / SR
    const dry = 1 - p.mix * 0.5
    for (let i = 0; i < n; i++) {
      bL[this.w] = L[i]
      bR[this.w] = R[i]
      // Quadrature LFOs: left and right delay times move 90° apart.
      const dl = base + depth * Math.sin(this.ph)
      const dr = base + depth * Math.cos(this.ph)
      let rp = this.w - dl + 8192
      let i0 = rp | 0
      let fr = rp - i0
      const wl = bL[i0 & 8191] * (1 - fr) + bL[(i0 + 1) & 8191] * fr
      rp = this.w - dr + 8192
      i0 = rp | 0
      fr = rp - i0
      const wr = bR[i0 & 8191] * (1 - fr) + bR[(i0 + 1) & 8191] * fr
      L[i] = L[i] * dry + wl * p.mix
      R[i] = R[i] * dry + wr * p.mix
      this.w = (this.w + 1) & 8191
      this.ph += inc
      if (this.ph > TAU) this.ph -= TAU
    }
  }
}

class Delay {
  private size = Math.ceil(SR * 2.1)
  private bL = new Float32Array(this.size)
  private bR = new Float32Array(this.size)
  private w = 0
  private d = 0.3 * SR // smoothed delay length, samples
  private lpL = 0
  private lpR = 0

  process(L: Float32Array, R: Float32Array, n: number, p: Fx['delay']) {
    if (p.mix <= 0) return
    const { bL, bR, size } = this
    const target = clamp(p.time, 0.01, 2) * SR
    const fb = Math.min(p.feedback, 0.95)
    for (let i = 0; i < n; i++) {
      this.d += (target - this.d) * 0.0005
      let rp = this.w - this.d
      if (rp < 0) rp += size
      const i0 = rp | 0
      const i1 = i0 + 1 >= size ? 0 : i0 + 1
      const fr = rp - i0
      const dl = bL[i0] + (bL[i1] - bL[i0]) * fr
      const dr = bR[i0] + (bR[i1] - bR[i0]) * fr
      // Darken the repeats a little.
      this.lpL += (dl - this.lpL) * 0.6
      this.lpR += (dr - this.lpR) * 0.6
      if (p.pingPong) {
        // Mono in → left line → right line → left line …
        bL[this.w] = (L[i] + R[i]) * 0.5 + this.lpR * fb
        bR[this.w] = this.lpL
      } else {
        bL[this.w] = L[i] + this.lpL * fb
        bR[this.w] = R[i] + this.lpR * fb
      }
      L[i] += dl * p.mix
      R[i] += dr * p.mix
      if (++this.w >= size) this.w = 0
    }
  }
}

class Comb {
  private buf: Float32Array
  private i = 0
  private store = 0
  constructor(len: number) {
    this.buf = new Float32Array(len)
  }
  tick(x: number, fb: number, damp: number): number {
    const o = this.buf[this.i]
    this.store = o * (1 - damp) + this.store * damp
    this.buf[this.i] = x + this.store * fb
    if (++this.i >= this.buf.length) this.i = 0
    return o
  }
}

class Allpass {
  private buf: Float32Array
  private i = 0
  constructor(len: number) {
    this.buf = new Float32Array(len)
  }
  tick(x: number): number {
    const b = this.buf[this.i]
    this.buf[this.i] = x + b * 0.5
    if (++this.i >= this.buf.length) this.i = 0
    return b - x
  }
}

/** Freeverb-style stereo reverb: the right channel uses slightly longer lines. */
class Reverb {
  private cL: Comb[]
  private cR: Comb[]
  private aL: Allpass[]
  private aR: Allpass[]

  constructor() {
    const k = SR / 44100
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
    const aps = [556, 441, 341, 225]
    this.cL = combs.map((c) => new Comb(Math.round(c * k)))
    this.cR = combs.map((c) => new Comb(Math.round((c + 23) * k)))
    this.aL = aps.map((c) => new Allpass(Math.round(c * k)))
    this.aR = aps.map((c) => new Allpass(Math.round((c + 23) * k)))
  }

  process(L: Float32Array, R: Float32Array, n: number, p: Fx['reverb']) {
    if (p.mix <= 0) return
    const fb = 0.7 + 0.28 * p.size
    const damp = p.damp * 0.4
    const wet = p.mix * 3
    const dry = 1 - p.mix * 0.5
    const { cL, cR, aL, aR } = this
    for (let i = 0; i < n; i++) {
      const x = (L[i] + R[i]) * 0.015
      let l = 0
      let r = 0
      for (let c = 0; c < 8; c++) {
        l += cL[c].tick(x, fb, damp)
        r += cR[c].tick(x, fb, damp)
      }
      for (let c = 0; c < 4; c++) {
        l = aL[c].tick(l)
        r = aR[c].tick(r)
      }
      L[i] = L[i] * dry + l * wet
      R[i] = R[i] * dry + r * wet
    }
  }
}

// ---------------------------------------------------------------- processor

const SILENCE = 1e-5
const SLEEP_AFTER = SR * 2.5

/** Engine-side state of one part: its own effects chain and mix bus. */
class PartState {
  shape = ''
  bL = new Float32Array(128)
  bR = new Float32Array(128)
  chorus = new Chorus()
  delay = new Delay()
  reverb = new Reverb()
  asleep = true // no voices and the effect tails have died away
  quiet = 0 // samples of continuous silence
  keys: number[] = [] // mono only: keys that are down, in the order they were pressed
  last = -1 // the last note played, where the next glide starts (-1: none yet)
  arp = new Arp()
  arpOn = false

  constructor(public part: Part) {}
}

class VirtSynProcessor extends AudioWorkletProcessor {
  private perf: Performance | null = null
  private parts: PartState[] = []
  private voices: Voice[] = []
  private clock = 0
  private sustain = false
  private mL = new Float32Array(128)
  private mR = new Float32Array(128)

  constructor() {
    super()
    for (let i = 0; i < MAX_VOICES; i++) this.voices.push(new Voice())
    this.port.onmessage = (e: MessageEvent<EngineMsg>) => this.handle(e.data)
  }

  private handle(m: EngineMsg) {
    switch (m.type) {
      case 'perf':
        this.setPerf(m.perf)
        break
      case 'noteOn':
        this.noteOn(m.note, m.vel)
        break
      case 'noteOff':
        for (const ps of this.parts) {
          ps.arp.release(m.note)
          if (!ps.arpOn) ps.keys = ps.keys.filter((k) => k !== m.note)
        }
        for (const v of this.voices) {
          if (v.active && v.held && !v.arp && v.key === m.note) {
            if (this.sustain) {
              v.held = false
              v.sustained = true
            } else if (!this.fallBack(v)) v.release()
          }
        }
        break
      case 'sustain':
        this.sustain = m.on
        if (!m.on) for (const v of this.voices) if (v.active && v.sustained && !this.fallBack(v)) v.release()
        break
      case 'bend':
        bend = m.semis
        break
      case 'mod':
        modWheel = m.value
        break
      case 'panic':
        for (const v of this.voices) v.active = false
        for (const ps of this.parts) {
          ps.keys = []
          ps.last = -1
          ps.arp.clear()
        }
        break
      case 'sample':
        samples.set(m.id, { l: m.channels[0], r: m.channels[1] ?? m.channels[0], sr: m.sr, root: m.root })
        break
      case 'sampleRoot': {
        const smp = samples.get(m.id)
        if (smp) smp.root = m.root
        break
      }
      case 'sampleDrop':
        samples.delete(m.id)
        break
    }
  }

  private setPerf(perf: Performance) {
    const old = new Map(this.parts.map((ps) => [ps.part.id, ps]))
    this.parts = perf.parts.map((part) => {
      const ps = old.get(part.id) ?? new PartState(part)
      old.delete(part.id)
      const shape = part.patch.layers.map((l) => l.id + l.type).join('|')
      if (shape !== ps.shape || !part.enabled) {
        // Layers were added, removed or changed type (or the part was switched off):
        // its sounding voices no longer match.
        for (const v of this.voices) if (v.part === ps) v.active = false
        ps.shape = shape
      } else {
        for (const v of this.voices) {
          if (v.active && v.part === ps) for (let i = 0; i < v.layers.length; i++) v.layers[i].p = part.patch.layers[i]
        }
      }
      ps.part = part
      if (ps.arpOn !== part.patch.arp.on) {
        // Hand over cleanly: keys that are down join the pattern, or fall silent when it is switched off.
        ps.arpOn = part.patch.arp.on
        for (const v of this.voices) if (v.active && v.part === ps) v.release()
        ps.keys = []
        ps.arp.silence()
      }
      return ps
    })
    // Parts that were removed take their voices with them.
    for (const v of this.voices) if (v.part && old.has(v.part.part.id)) v.active = false
    this.perf = perf
  }

  /** When a mono voice's key comes up, go back to the latest key still down. False if there is none. */
  private fallBack(v: Voice): boolean {
    const ps = v.part
    if (!ps || !ps.part.patch.play.mono || !ps.keys.length) return false
    v.key = ps.keys[ps.keys.length - 1]
    v.held = true
    v.sustained = false
    const note = clamp(v.key + ps.part.transpose, 0, 127)
    v.moveTo(note, ps.part.patch.play.glide === 'off' ? note : v.pitch)
    ps.last = note
    return true
  }

  /** Play a note on a mono part's sounding voice. False if it has none, so a new voice is needed. */
  private monoNote(ps: PartState, key: number, note: number, vel: number): boolean {
    let v: Voice | undefined
    for (const o of this.voices) if (o.active && o.part === ps && (!v || o.age > v.age)) v = o
    if (!v) return false
    // Only matters if the part was just switched from poly with notes sounding.
    for (const o of this.voices) if (o !== v && o.active && o.part === ps) o.release()
    const play = ps.part.patch.play
    const tied = play.legato && (v.held || v.sustained)
    if (!tied) for (const lv of v.layers) lv.retrigger(vel)
    v.moveTo(note, play.glide === 'off' || (play.legato && !tied) ? note : v.pitch)
    v.key = key
    v.arp = ps.arpOn
    v.held = true
    v.sustained = false
    v.age = this.clock++
    return true
  }

  private noteOn(key: number, vel: number) {
    for (const ps of this.parts) {
      const part = ps.part
      if (!part.enabled || key < part.lo || key > part.hi) continue
      ps.arp.press(key, vel, ps.arpOn && part.patch.arp.latch)
      if (!ps.arpOn) this.playNote(ps, key, vel)
    }
  }

  /** End a note the arpeggiator started. */
  private stopArpNote(ps: PartState, key: number) {
    ps.keys = ps.keys.filter((k) => k !== key)
    for (const v of this.voices) if (v.active && v.arp && v.held && v.part === ps && v.key === key && !this.fallBack(v)) v.release()
  }

  private playNote(ps: PartState, key: number, vel: number) {
    const part = ps.part
    const note = clamp(key + part.transpose, 0, 127)
    const play = part.patch.play
    const from = play.glide === 'off' || ps.last < 0 || (play.mono && play.legato) ? note : ps.last
    ps.last = note
    if (play.mono) {
      ps.keys = [...ps.keys.filter((k) => k !== key), key]
      if (this.monoNote(ps, key, note, vel)) return
    }
    let v: Voice | undefined
    // Retrigger: let any voice of this part already playing the key fade out.
    for (const o of this.voices) if (o.active && o.part === ps && o.key === key && (o.held || o.sustained)) o.release()
    v = this.voices.find((o) => !o.active)
    if (!v) {
      // Steal the oldest released voice, or failing that the oldest voice.
      for (const o of this.voices) {
        const better = !v || (!o.held && v.held) || (o.held === v.held && o.age < v.age)
        if (better) v = o
      }
    }
    if (!v) return
    v.key = key
    v.part = ps
    v.active = true
    v.arp = ps.arpOn
    v.held = true
    v.sustained = false
    v.age = this.clock++
    v.layers = part.patch.layers.map((l) => makeLayerVoice(l, note, vel))
    v.moveTo(note, from)
    ps.asleep = false
    ps.quiet = 0
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]
    const oL = out[0]
    const oR = out[1] ?? out[0]
    const n = oL.length
    if (this.mL.length < n) {
      this.mL = new Float32Array(n)
      this.mR = new Float32Array(n)
      tL = new Float32Array(n)
      tR = new Float32Array(n)
    }
    const mL = this.mL
    const mR = this.mR
    mL.fill(0, 0, n)
    mR.fill(0, 0, n)

    const perf = this.perf
    if (!perf) return true

    for (const ps of this.parts) {
      const part = ps.part
      if (!part.enabled) continue
      const arp = part.patch.arp
      ps.arp.advance(n, arp, arp.latch || this.sustain, SR, (key, vel) => this.playNote(ps, key, vel), (key) => this.stopArpNote(ps, key))
      if (ps.asleep) continue
      if (ps.bL.length < n) {
        ps.bL = new Float32Array(n)
        ps.bR = new Float32Array(n)
      }
      const bL = ps.bL
      const bR = ps.bR
      bL.fill(0, 0, n)
      bR.fill(0, 0, n)

      let sounding = false
      for (const v of this.voices) {
        if (!v.active || v.part !== ps) continue
        v.glide(n, part.patch.play)
        let alive = false
        for (const lv of v.layers) {
          if (lv.p.enabled && lv.render(bL, bR, n)) alive = true
        }
        if (alive) sounding = true
        else v.active = false
      }

      const fx = part.patch.fx
      ps.chorus.process(bL, bR, n, fx.chorus)
      ps.delay.process(bL, bR, n, fx.delay)
      ps.reverb.process(bL, bR, n, fx.reverb)

      // Part level and stereo balance (unity gain on both sides at centre).
      const g = part.level * part.level * part.patch.master
      const a = (clamp(part.pan, -1, 1) + 1) * QPI
      const gl = Math.cos(a) * Math.SQRT2 * g
      const gr = Math.sin(a) * Math.SQRT2 * g
      let peak = 0
      for (let i = 0; i < n; i++) {
        const l = bL[i]
        const r = bR[i]
        const m = Math.abs(l) + Math.abs(r)
        if (m > peak) peak = m
        mL[i] += l * gl
        mR[i] += r * gr
      }
      // With no voices left and the effect tails gone, stop running the part until its next note.
      // The silence has to outlast the longest delay time, or a late echo would be cut off.
      if (sounding || peak >= SILENCE) ps.quiet = 0
      else if ((ps.quiet += n) > SLEEP_AFTER) ps.asleep = true
    }

    const g = perf.master * HEADROOM
    for (let i = 0; i < n; i++) {
      oL[i] = Math.tanh(mL[i] * g)
      if (oR !== oL) oR[i] = Math.tanh(mR[i] * g)
    }
    return true
  }
}

/** Captures the microphone: mixes its input to mono and posts it to the main thread in chunks. */
class RecorderProcessor extends AudioWorkletProcessor {
  private buf = new Float32Array(2048)
  private n = 0
  private on = true

  constructor() {
    super()
    this.port.onmessage = () => {
      this.on = false
      this.port.postMessage({ chunk: this.buf.slice(0, this.n), done: true })
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (!this.on) return false
    const chs = inputs[0]
    if (!chs || chs.length === 0) return true
    const len = chs[0].length
    for (let i = 0; i < len; i++) {
      let x = 0
      for (let c = 0; c < chs.length; c++) x += chs[c][i]
      this.buf[this.n++] = x / chs.length
      if (this.n === this.buf.length) {
        const chunk = this.buf
        this.port.postMessage({ chunk, done: false }, [chunk.buffer])
        this.buf = new Float32Array(2048)
        this.n = 0
      }
    }
    return true
  }
}

registerProcessor('virtsyn-rec', RecorderProcessor)
registerProcessor('virtsyn', VirtSynProcessor)
