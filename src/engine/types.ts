// Patch model shared by the UI (main thread) and the DSP engine (audio worklet).

export interface EnvParams {
  a: number // attack, seconds
  d: number // decay, seconds
  s: number // sustain, 0..1
  r: number // release, seconds
}

export interface LfoParams {
  rate: number // Hz
  pitch: number // vibrato depth, cents
  filter: number // 0..1 (±4 octaves at 1)
  pan: number // auto-pan depth, 0..1
}

interface LayerBase {
  id: string
  enabled: boolean
  level: number // 0..1
  pan: number // -1 (left) .. 1 (right)
  transpose: number // semitones
  fine: number // cents
  velSens: number // 0..1
  amp: EnvParams
  lfo: LfoParams
}

export interface AnalogLayer extends LayerBase {
  type: 'analog'
  wave: number // 0 saw, 1 pulse, 2 triangle, 3 sine
  pw: number // pulse width 0.05..0.95
  osc: number // main oscillator level (0 leaves only sub/noise)
  unison: number // 1..7 oscillators
  detune: number // unison detune, cents
  spread: number // unison stereo spread 0..1
  sub: number // sub oscillator level
  noise: number // noise level
  filterType: number // 0 low-pass, 1 band-pass, 2 high-pass
  cutoff: number // Hz
  res: number // 0..1
  envAmt: number // -1..1 (±7 octaves)
  keyTrack: number // 0..1
  fenv: EnvParams
}

export interface FMOp {
  ratio: number
  level: number
  env: EnvParams
}

export interface FMLayer extends LayerBase {
  type: 'fm'
  algorithm: number // index into FM_ALGOS
  feedback: number // self-feedback of the algorithm's feedback operator, 0..1
  detune: number // cents between the left and right operator stacks (0 = mono)
  spread: number // stereo spread of the two stacks 0..1
  ops: FMOp[] // always FM_OPS (6)
}

export interface SampleLayer extends LayerBase {
  type: 'sample'
  sampleId: string
  loop: boolean
  loopStart: number // 0..1 of sample length
  loopEnd: number // 0..1 of sample length
  start: number // 0..1 of sample length
  width: number // stereo width, 0 mono .. 1 as recorded .. 2 extra wide
  cutoff: number // Hz, low-pass
  res: number
}

export type Layer = AnalogLayer | FMLayer | SampleLayer
export type LayerType = Layer['type']

export interface Fx {
  chorus: { mix: number; rate: number; depth: number }
  delay: { mix: number; time: number; feedback: number; pingPong: boolean }
  reverb: { mix: number; size: number; damp: number }
}

export type Glide = 'off' | 'portamento' | 'glissando'

/** How a patch responds to the keys. */
export interface PlayParams {
  mono: boolean // one note at a time, last key pressed wins
  legato: boolean // mono only: overlapping notes don't restart the envelopes, and only they glide
  glide: Glide // portamento slides smoothly, glissando steps through the semitones
  time: number // seconds to travel between two notes, whatever the distance
}

export const ARP_MODES = [
  ['up', 'Up'],
  ['down', 'Down'],
  ['upDown', 'Up-down'],
  ['downUp', 'Down-up'],
  ['upDownRepeat', 'Up-down, repeat ends'],
  ['downUpRepeat', 'Down-up, repeat ends'],
  ['converge', 'Outside in'],
  ['diverge', 'Inside out'],
  ['conDiverge', 'Outside in and back'],
  ['pinkyUp', 'Pinky (top note between)'],
  ['thumbUp', 'Thumb (low note between)'],
  ['played', 'As played'],
  ['chord', 'Chord'],
  ['random', 'Random'],
  ['shuffle', 'Random, each note once'],
  ['walk', 'Random walk'],
] as const
export type ArpMode = (typeof ARP_MODES)[number][0]

/** Length of a step in quarter notes (T = triplet). */
export const ARP_BEATS = { '1/2': 2, '1/4': 1, '1/4T': 2 / 3, '1/8': 1 / 2, '1/8T': 1 / 3, '1/16': 1 / 4, '1/16T': 1 / 6, '1/32': 1 / 8 } as const
export type ArpRate = keyof typeof ARP_BEATS

export interface ArpParams {
  on: boolean
  mode: ArpMode
  rate: ArpRate
  octaves: number // 1..4
  bpm: number // 40..240; the Audio Unit follows its host's tempo instead
  gate: number // 0.05..1, how much of each step sounds
  swing: number // 0.5 (straight) .. 0.75, the first step's share of each pair
  latch: boolean // keep playing after the keys are released
}

export interface Patch {
  name: string
  category?: string
  master: number
  play: PlayParams
  arp: ArpParams
  layers: Layer[]
  fx: Fx
}

/** One patch inside a performance, with its own mix position and keyboard zone. */
export interface Part {
  id: string
  enabled: boolean
  level: number // 0..1
  pan: number // -1 (left) .. 1 (right), a stereo balance applied after the patch's effects
  transpose: number // semitones
  lo: number // lowest MIDI note that plays this part
  hi: number // highest MIDI note that plays this part
  patch: Patch
}

/** A group of patches played together: layered where their zones overlap, split where they don't. */
export interface Performance {
  name: string
  category?: string
  master: number
  parts: Part[]
}

export const MAX_PARTS = 4

export const FM_OPS = 6

/**
 * FM algorithms. Operators are indexed 0..5 (shown as 1..6 in the UI).
 * mods[i] lists the operators that phase-modulate operator i; a modulator
 * always has a higher index than its target, so the engine evaluates 5 → 0.
 * fb is the operator with the self-feedback loop.
 * pos is the [column, row] of each operator in the diagram (row 0 = carriers).
 */
export interface FMAlgo {
  mods: number[][]
  carriers: number[]
  fb: number
  pos: [number, number][]
}

export const FM_ALGOS: FMAlgo[] = [
  // 1: one six-operator chain
  { mods: [[1], [2], [3], [4], [5], []], carriers: [0], fb: 5, pos: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5]] },
  // 2: 2>1, 6>5>4>3
  { mods: [[1], [], [3], [4], [5], []], carriers: [0, 2], fb: 5, pos: [[0, 0], [0, 1], [1, 0], [1, 1], [1, 2], [1, 3]] },
  // 3: 3>2>1, 6>5>4
  { mods: [[1], [2], [], [4], [5], []], carriers: [0, 3], fb: 5, pos: [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2]] },
  // 4: three two-operator stacks
  { mods: [[1], [], [3], [], [5], []], carriers: [0, 2, 4], fb: 5, pos: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [2, 1]] },
  // 5: 2>1, (4 + 6>5)>3
  { mods: [[1], [], [3, 4], [], [5], []], carriers: [0, 2], fb: 5, pos: [[0, 0], [0, 1], [1.5, 0], [1, 1], [2, 1], [2, 2]] },
  // 6: 2>1, (5+6)>4>3
  { mods: [[1], [], [3], [4, 5], [], []], carriers: [0, 2], fb: 5, pos: [[0, 0], [0, 1], [1.5, 0], [1.5, 1], [1, 2], [2, 2]] },
  // 7: (2 + 4>3 + 6>5)>1
  { mods: [[1, 2, 4], [], [3], [], [5], []], carriers: [0], fb: 5, pos: [[1, 0], [0, 1], [1, 1], [1, 2], [2, 1], [2, 2]] },
  // 8: (2 + 3 + 6>5>4)>1
  { mods: [[1, 2, 3], [], [], [4], [5], []], carriers: [0], fb: 5, pos: [[1, 0], [0, 1], [1, 1], [2, 1], [2, 2], [2, 3]] },
  // 9: 3>2>1, 6>(4,5)
  { mods: [[1], [2], [], [5], [5], []], carriers: [0, 3, 4], fb: 5, pos: [[0, 0], [0, 1], [0, 2], [1, 0], [2, 0], [1.5, 1]] },
  // 10: 2>1, 6>(3,4,5)
  { mods: [[1], [], [5], [5], [5], []], carriers: [0, 2, 3, 4], fb: 5, pos: [[0, 0], [0, 1], [1, 0], [2, 0], [3, 0], [2, 1]] },
  // 11: 1, 3>2, 6>(4,5)
  { mods: [[], [2], [], [5], [5], []], carriers: [0, 1, 3, 4], fb: 5, pos: [[0, 0], [1, 0], [1, 1], [2, 0], [3, 0], [2.5, 1]] },
  // 12: 2>1, 5>4>3, 6
  { mods: [[1], [], [3], [4], [], []], carriers: [0, 2, 5], fb: 4, pos: [[0, 0], [0, 1], [1, 0], [1, 1], [1, 2], [2, 0]] },
  // 13: 1, 2, 4>3, 6>5
  { mods: [[], [], [3], [], [5], []], carriers: [0, 1, 2, 4], fb: 5, pos: [[0, 0], [1, 0], [2, 0], [2, 1], [3, 0], [3, 1]] },
  // 14: 1, 2, 3, 4, 6>5
  { mods: [[], [], [], [], [5], []], carriers: [0, 1, 2, 3, 4], fb: 5, pos: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [4, 1]] },
  // 15: (2+3+4+5+6)>1
  { mods: [[1, 2, 3, 4, 5], [], [], [], [], []], carriers: [0], fb: 5, pos: [[2, 0], [0, 1], [1, 1], [2, 1], [3, 1], [4, 1]] },
  // 16: six carriers (additive)
  { mods: [[], [], [], [], [], []], carriers: [0, 1, 2, 3, 4, 5], fb: 5, pos: [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0]] },
]

export const MAX_LAYERS = 8

let uid = 0
export const newId = () => `L${Date.now().toString(36)}${uid++}`

const env = (a: number, d: number, s: number, r: number): EnvParams => ({ a, d, s, r })

const base = () => ({
  id: newId(),
  enabled: true,
  level: 0.75,
  pan: 0,
  transpose: 0,
  fine: 0,
  velSens: 0.5,
  amp: env(0.005, 0.3, 0.8, 0.3),
  lfo: { rate: 5, pitch: 0, filter: 0, pan: 0 },
})

export function analogLayer(over: Partial<AnalogLayer> = {}): AnalogLayer {
  return {
    ...base(),
    type: 'analog',
    wave: 0,
    pw: 0.5,
    osc: 1,
    unison: 3,
    detune: 16,
    spread: 0.8,
    sub: 0,
    noise: 0,
    filterType: 0,
    cutoff: 2400,
    res: 0.2,
    envAmt: 0.35,
    keyTrack: 0.5,
    fenv: env(0.005, 0.4, 0.3, 0.4),
    ...over,
  }
}

export function fmLayer(over: Partial<FMLayer> = {}): FMLayer {
  return {
    ...base(),
    type: 'fm',
    algorithm: 3,
    feedback: 0.15,
    detune: 5,
    spread: 0.7,
    amp: env(0.002, 0.3, 1, 0.35),
    ops: [
      { ratio: 1, level: 0.9, env: env(0.002, 1.8, 0, 0.3) },
      { ratio: 14, level: 0.4, env: env(0.002, 0.1, 0, 0.2) },
      { ratio: 1, level: 0.8, env: env(0.002, 2.4, 0, 0.3) },
      { ratio: 1, level: 0.5, env: env(0.002, 1.2, 0, 0.3) },
      { ratio: 1, level: 0.75, env: env(0.002, 2.0, 0, 0.3) },
      { ratio: 1, level: 0.45, env: env(0.002, 0.8, 0, 0.3) },
    ],
    ...over,
  }
}

export function sampleLayer(over: Partial<SampleLayer> = {}): SampleLayer {
  return {
    ...base(),
    type: 'sample',
    sampleId: 'choir',
    loop: true,
    loopStart: 0,
    loopEnd: 1,
    start: 0,
    width: 1,
    cutoff: 20000,
    res: 0,
    amp: env(0.08, 0.3, 1, 0.6),
    ...over,
  }
}

export function newPart(patch: Patch, over: Partial<Omit<Part, 'patch'>> = {}): Part {
  return { id: newId(), enabled: true, level: 0.8, pan: 0, transpose: 0, lo: 0, hi: 127, ...over, patch }
}

export const defaultFx = (): Fx => ({
  chorus: { mix: 0, rate: 0.6, depth: 0.5 },
  delay: { mix: 0, time: 0.36, feedback: 0.4, pingPong: true },
  reverb: { mix: 0.2, size: 0.6, damp: 0.4 },
})

export const defaultPlay = (): PlayParams => ({ mono: false, legato: false, glide: 'off', time: 0.1 })

export const defaultArp = (): ArpParams => ({ on: false, mode: 'up', rate: '1/16', octaves: 1, bpm: 120, gate: 0.6, swing: 0.5, latch: false })

// Messages posted to the worklet.
export type EngineMsg =
  | { type: 'perf'; perf: Performance }
  | { type: 'noteOn'; note: number; vel: number }
  | { type: 'noteOff'; note: number }
  | { type: 'sustain'; on: boolean }
  | { type: 'bend'; semis: number }
  | { type: 'mod'; value: number }
  | { type: 'panic' }
  | { type: 'sample'; id: string; channels: Float32Array[]; sr: number; root: number }
  | { type: 'sampleRoot'; id: string; root: number }
  | { type: 'sampleDrop'; id: string }
