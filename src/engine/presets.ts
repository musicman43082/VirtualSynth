// Factory patch bank. Patches are written with terse builders so each one stays readable:
//   A(...)            analog layer          F(algorithm, ops, ...)  six-operator FM layer
//   S(sampleId, ...)  sample layer          O(ratio, level, a, d, s, r)  one FM operator
//   E(a, d, s, r)     envelope              L(rate, pitch¢, filter, pan)  LFO
//   X([chorus], [delay], [reverb])  effects: [mix, rate, depth], [mix, time, feedback], [mix, size, damp]
//   M(glide, time, legato)  monophonic, with portamento or glissando

import { analogLayer, defaultArp, defaultPlay, FM_OPS, fmLayer, newPart, sampleLayer, type AnalogLayer, type FMLayer, type FMOp, type Fx, type Glide, type Layer, type Part, type Patch, type Performance, type PlayParams, type SampleLayer } from './types'

const SAW = 0, PUL = 1, TRI = 2, SIN = 3
const BP = 1
const LOOPED = new Set(['choir', 'glass', '8bit'])

const E = (a: number, d: number, s: number, r: number) => ({ a, d, s, r })
const L = (rate: number, pitch = 0, filter = 0, pan = 0) => ({ rate, pitch, filter, pan })
const O = (ratio: number, level: number, a = 0.002, d = 0.3, s = 1, r = 0.3): FMOp => ({ ratio, level, env: E(a, d, s, r) })
const Z: FMOp = O(1, 0, 0.002, 0.3, 0, 0.3)

const A = (over: Partial<AnalogLayer> = {}) => analogLayer(over)
const F = (algorithm: number, ops: FMOp[], over: Partial<FMLayer> = {}) => {
  const all = Array.from({ length: FM_OPS }, (_, i) => structuredClone(ops[i] ?? Z))
  return fmLayer({ algorithm, ops: all, ...over })
}
const S = (sampleId: string, over: Partial<SampleLayer> = {}) => sampleLayer({ sampleId, loop: LOOPED.has(sampleId), ...over })
const X = (ch = [0, 0.6, 0.5], dl = [0, 0.36, 0.4], rv = [0.2, 0.6, 0.4], pingPong = true): Fx => ({
  chorus: { mix: ch[0], rate: ch[1], depth: ch[2] },
  delay: { mix: dl[0], time: dl[1], feedback: dl[2], pingPong },
  reverb: { mix: rv[0], size: rv[1], damp: rv[2] },
})
const P = (category: string, name: string, layers: Layer[], fx: Fx = X(), master = 0.8, play: PlayParams = defaultPlay()): Patch => ({ name, category, master, play, arp: defaultArp(), layers, fx })
const M = (glide: Glide, time: number, legato = true): PlayParams => ({ mono: true, legato, glide, time })

// Reusable FM operator sets
const EP = [O(1, 0.9, 0.002, 1.8, 0, 0.3), O(14, 0.4, 0.002, 0.1, 0, 0.2), O(1, 0.8, 0.002, 2.4, 0, 0.3), O(1, 0.5, 0.002, 1.2, 0, 0.3), O(1, 0.75, 0.002, 2.0, 0, 0.3), O(1, 0.45, 0.002, 0.8, 0, 0.3)]
const TINE = [O(1, 0.9, 0.002, 2.2, 0, 0.35), O(14, 0.5, 0.002, 0.07, 0, 0.1), O(1, 0.85, 0.002, 2.8, 0, 0.35), O(1, 0.35, 0.002, 1.5, 0, 0.3), O(1, 0.7, 0.002, 2.4, 0, 0.35), O(7, 0.3, 0.002, 0.15, 0, 0.15)]
const BRASS = [O(1, 0.9, 0.03, 0.3, 0.9, 0.2), O(1, 0.62, 0.07, 0.5, 0.6, 0.2), O(1, 0.85, 0.03, 0.3, 0.9, 0.2), O(1, 0.55, 0.08, 0.5, 0.55, 0.2), O(2, 0.35, 0.05, 0.3, 0.3, 0.2), O(1, 0.4, 0.05, 0.3, 0.5, 0.2)]
const GLOCK = [O(1, 0.85, 0.002, 1.2, 0, 1), O(7, 0.45, 0.002, 0.3, 0, 0.3), O(2.76, 0.5, 0.002, 0.5, 0, 0.5), O(5.4, 0.3, 0.002, 0.2, 0, 0.2)]
// Late-80s wavetable-hybrid keys: three two-operator stacks (algorithm 4).
// DPNO is the piano body with a hard digital hammer; DBELL is the inharmonic bell that sits on top of it.
const DPNO = [O(1, 0.9, 0.002, 3.2, 0, 0.3), O(1, 0.5, 0.002, 0.9, 0, 0.25), O(1, 0.8, 0.002, 2.6, 0, 0.3), O(3, 0.42, 0.002, 0.35, 0, 0.2), O(2, 0.45, 0.002, 1.4, 0, 0.3), O(9, 0.35, 0.002, 0.06, 0, 0.1)]
const DBELL = [O(1, 0.8, 0.002, 2.8, 0, 1.6), O(3.5, 0.5, 0.002, 1.2, 0, 1), O(4, 0.5, 0.002, 1.8, 0, 1.4), O(7.07, 0.4, 0.002, 0.5, 0, 0.5), O(1, 0.6, 0.002, 2.2, 0, 1.4), O(11, 0.3, 0.002, 0.09, 0, 0.1)]
const organ = (levels: number[], ratios = [0.5, 1, 1.5, 2, 3, 4], a = 0.005, r = 0.06) => ratios.map((ratio, i) => O(ratio, levels[i] ?? 0, a, 0.1, 1, r))

export const FACTORY: Patch[] = [
  // ------------------------------------------------------------ stacks
  P('Stacks', 'Tri-Stack Keys', [
    A({ level: 0.6, pan: -0.25, unison: 5, detune: 14, cutoff: 900, envAmt: 0.3, amp: E(0.25, 0.6, 0.8, 0.9), fenv: E(0.4, 1.2, 0.5, 0.8) }),
    F(3, EP, { level: 0.8 }),
    S('bell', { level: 0.5, pan: 0.25, transpose: 12, amp: E(0.002, 0.3, 1, 1.2) }),
  ], X([0.3, 0.5, 0.5], [0.18, 0.38, 0.35], [0.25, 0.65, 0.4])),
  P('Stacks', 'Wide Supersaw', [
    A({ unison: 7, detune: 30, spread: 1, cutoff: 3200, res: 0.15, envAmt: 0.4, amp: E(0.01, 0.4, 0.85, 0.4), fenv: E(0.01, 0.7, 0.4, 0.5) }),
    A({ wave: PUL, unison: 1, transpose: -12, level: 0.55, sub: 0.5, cutoff: 700, envAmt: 0.25, spread: 0 }),
  ], X([0.2, 0.4, 0.6], [0.15, 0.3, 0.3], [0.3, 0.7, 0.3])),
  P('Stacks', 'Glass Choir', [
    S('choir', { level: 0.75, pan: -0.15, amp: E(0.5, 0.5, 1, 1.4), width: 1.3 }),
    S('glass', { level: 0.55, pan: 0.15, transpose: 12, amp: E(0.9, 0.5, 1, 1.8), cutoff: 6000, lfo: L(0.25, 0, 0.2, 0.5) }),
    F(3, [O(1, 0.8, 0.002, 2.5, 0, 1.5), O(3.5, 0.5, 0.002, 0.8, 0, 0.8), O(4, 0.4, 0.002, 1.2, 0, 1), O(7.1, 0.4, 0.002, 0.3, 0, 0.3)], { level: 0.45, detune: 8, spread: 1, feedback: 0, amp: E(0.002, 0.3, 1, 1.5) }),
  ], X([0.25, 0.3, 0.7], [0.2, 0.5, 0.45], [0.45, 0.85, 0.35])),
  P('Stacks', 'Chip Bass', [
    F(1, [Z, Z, O(1, 0.95, 0.002, 0.6, 0.6, 0.12), O(1, 0.55, 0.002, 0.25, 0.2, 0.12), O(2, 0.35, 0.002, 0.12, 0, 0.1), O(1, 0.3, 0.002, 0.08, 0, 0.1)], { level: 0.85, transpose: -12, detune: 0, feedback: 0.3, amp: E(0.002, 0.3, 1, 0.12) }),
    S('8bit', { level: 0.5, amp: E(0.002, 0.2, 0.5, 0.1), cutoff: 5000, lfo: L(6, 0, 0, 0.8) }),
    S('pluck', { level: 0.6, transpose: 12, amp: E(0.002, 0.3, 1, 0.5), width: 1.5 }),
  ], X([0, 0.6, 0.5], [0.15, 0.24, 0.3], [0.12, 0.4, 0.5])),
  P('Stacks', 'Init', [A({ unison: 1, cutoff: 8000, envAmt: 0, spread: 0 })], X([0, 0.6, 0.5], [0, 0.36, 0.4], [0, 0.6, 0.4])),

  // ------------------------------------------------------------ bass
  P('Bass', 'Sub Bass', [A({ wave: SIN, unison: 1, spread: 0, cutoff: 2000, res: 0, envAmt: 0, level: 0.9, amp: E(0.005, 0.2, 0.9, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0, 0.5, 0.4])),
  P('Bass', 'Acid Line', [A({ unison: 1, spread: 0, cutoff: 260, res: 0.78, envAmt: 0.55, keyTrack: 0.3, fenv: E(0.002, 0.2, 0.05, 0.12), amp: E(0.002, 0.3, 0.7, 0.08) })], X([0, 0.6, 0.5], [0.15, 0.25, 0.35], [0.08, 0.4, 0.5])),
  P('Bass', 'Reese', [
    A({ unison: 2, detune: 34, spread: 0.5, cutoff: 520, res: 0.25, envAmt: 0.1, amp: E(0.01, 0.3, 0.9, 0.15) }),
    A({ wave: SIN, unison: 1, spread: 0, cutoff: 1000, envAmt: 0, level: 0.6, amp: E(0.01, 0.3, 0.9, 0.15) }),
  ], X([0.2, 0.3, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5])),
  P('Bass', 'Mini Bass', [A({ wave: PUL, pw: 0.4, unison: 1, spread: 0, sub: 0.5, cutoff: 240, res: 0.35, envAmt: 0.5, fenv: E(0.002, 0.3, 0.1, 0.15), amp: E(0.002, 0.4, 0.75, 0.1) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5])),
  P('Bass', 'FM Slap', [F(1, [O(1, 0.95, 0.002, 0.6, 0.5, 0.1), O(1, 0.6, 0.002, 0.18, 0.15, 0.1), O(1, 0.8, 0.002, 0.4, 0.3, 0.1), O(3, 0.55, 0.002, 0.1, 0, 0.1), O(1, 0.4, 0.002, 0.08, 0, 0.1), O(5, 0.3, 0.002, 0.05, 0, 0.05)], { detune: 0, feedback: 0.3, level: 0.85, amp: E(0.002, 0.3, 1, 0.1) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.06, 0.4, 0.5])),
  P('Bass', 'FM Solid', [F(2, [O(1, 0.95, 0.002, 0.8, 0.7, 0.12), O(1, 0.55, 0.002, 0.3, 0.3, 0.12), O(0.5, 0.4, 0.002, 0.5, 0.3, 0.12), O(0.5, 0.85, 0.002, 0.6, 0.8, 0.12), O(1, 0.4, 0.002, 0.3, 0.2, 0.12)], { detune: 0, feedback: 0, level: 0.85, amp: E(0.002, 0.3, 1, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5])),
  P('Bass', 'Wobble', [A({ unison: 2, detune: 20, spread: 0.4, sub: 0.4, cutoff: 420, res: 0.5, envAmt: 0, lfo: L(3, 0, 0.55, 0), amp: E(0.005, 0.3, 0.9, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.06, 0.4, 0.5])),
  P('Bass', 'Pluck Bass', [
    S('pluck', { width: 0.6, level: 0.85, amp: E(0.002, 0.3, 1, 0.25) }),
    A({ wave: SIN, unison: 1, spread: 0, cutoff: 1500, envAmt: 0, level: 0.6, amp: E(0.002, 0.5, 0.3, 0.15) }),
  ], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.08, 0.4, 0.5])),
  P('Bass', 'Square Sub', [
    S('8bit', { cutoff: 2200, level: 0.7, amp: E(0.002, 0.25, 0.6, 0.08) }),
    A({ wave: SIN, unison: 1, spread: 0, transpose: -12, envAmt: 0, cutoff: 1500, level: 0.7, amp: E(0.002, 0.2, 0.9, 0.08) }),
  ], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5])),
  P('Bass', 'Rubber', [A({ wave: TRI, unison: 1, spread: 0, sub: 0.3, cutoff: 300, res: 0.55, envAmt: 0.45, fenv: E(0.03, 0.25, 0.1, 0.15), amp: E(0.004, 0.3, 0.8, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5])),
  P('Bass', 'Growl', [F(0, [O(1, 0.95, 0.002, 0.5, 0.8, 0.12), O(1, 0.6, 0.002, 0.4, 0.5, 0.12), O(2, 0.45, 0.01, 0.5, 0.4, 0.12), O(1, 0.35, 0.002, 0.3, 0.3, 0.1), O(1, 0.3, 0.002, 0.3, 0.3, 0.1), O(1, 0.5, 0.002, 0.3, 0.6, 0.1)], { detune: 6, spread: 0.4, feedback: 0.7, amp: E(0.002, 0.3, 1, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.06, 0.4, 0.5])),
  P('Bass', 'Organ Bass', [F(15, [O(0.5, 1, 0.002, 0.3, 0.9, 0.08), O(1, 0.9, 0.002, 0.3, 0.8, 0.08), O(1.5, 0.6, 0.002, 0.15, 0.2, 0.08), O(2, 0.5, 0.002, 0.1, 0, 0.08)], { detune: 0, feedback: 0, level: 1, amp: E(0.002, 0.3, 1, 0.08) })], X([0.15, 0.5, 0.4], [0, 0.3, 0.3], [0.08, 0.4, 0.5])),
  P('Bass', 'Synthwave Bass', [
    A({ unison: 2, detune: 12, spread: 0.3, cutoff: 700, res: 0.3, envAmt: 0.4, fenv: E(0.002, 0.25, 0.2, 0.15), amp: E(0.002, 0.3, 0.8, 0.12) }),
    A({ wave: PUL, unison: 1, spread: 0, transpose: -12, cutoff: 500, envAmt: 0.2, level: 0.6, amp: E(0.002, 0.3, 0.8, 0.12) }),
  ], X([0.25, 0.5, 0.5], [0, 0.3, 0.3], [0.08, 0.4, 0.5])),

  // ------------------------------------------------------------ lead
  P('Lead', 'Saw Lead', [A({ unison: 2, detune: 10, spread: 0.4, cutoff: 3200, res: 0.25, envAmt: 0.3, amp: E(0.004, 0.2, 0.85, 0.15), lfo: L(5.5, 8) })], X([0, 0.6, 0.5], [0.22, 0.33, 0.4], [0.15, 0.5, 0.4])),
  P('Lead', 'Square Lead', [A({ wave: PUL, unison: 1, spread: 0, cutoff: 3000, res: 0.2, envAmt: 0.2, lfo: L(5.5, 7), amp: E(0.004, 0.2, 0.9, 0.12) })], X([0.15, 0.5, 0.4], [0.2, 0.3, 0.35], [0.15, 0.5, 0.4])),
  P('Lead', 'Hyper Lead', [
    A({ unison: 7, detune: 24, spread: 1, cutoff: 5200, envAmt: 0.2, amp: E(0.004, 0.3, 0.85, 0.2) }),
    A({ unison: 3, detune: 10, transpose: 12, level: 0.45, cutoff: 6000, envAmt: 0, amp: E(0.004, 0.3, 0.85, 0.2) }),
  ], X([0, 0.6, 0.5], [0.22, 0.3, 0.4], [0.25, 0.6, 0.35])),
  P('Lead', 'FM Edge', [F(1, [O(1, 0.9, 0.002, 0.3, 0.9, 0.15), O(2, 0.6, 0.002, 0.4, 0.6, 0.15), O(1, 0.8, 0.002, 0.3, 0.9, 0.15), O(1, 0.6, 0.002, 0.5, 0.5, 0.15), O(3, 0.45, 0.002, 0.3, 0.4, 0.15), O(1, 0.5, 0.002, 0.3, 0.6, 0.15)], { feedback: 0.45, detune: 6, lfo: L(5.5, 8), amp: E(0.002, 0.3, 1, 0.15) })], X([0, 0.6, 0.5], [0.2, 0.3, 0.35], [0.15, 0.5, 0.4])),
  P('Lead', 'Whistle', [A({ wave: SIN, unison: 1, spread: 0, noise: 0.06, cutoff: 5000, envAmt: 0, amp: E(0.06, 0.2, 0.9, 0.2), lfo: L(5.2, 14) })], X([0, 0.6, 0.5], [0.15, 0.4, 0.3], [0.35, 0.7, 0.3])),
  P('Lead', 'Chip Lead', [
    S('8bit', { transpose: 12, level: 0.7, amp: E(0.002, 0.1, 0.8, 0.06), lfo: L(6, 10) }),
    S('8bit', { transpose: 12, fine: 9, pan: 0.5, level: 0.4, amp: E(0.002, 0.1, 0.8, 0.06) }),
  ], X([0, 0.6, 0.5], [0.2, 0.2, 0.4], [0.08, 0.4, 0.5])),
  P('Lead', 'Soft Sine', [
    A({ wave: SIN, unison: 2, detune: 6, spread: 0.5, cutoff: 4000, envAmt: 0, amp: E(0.02, 0.3, 0.9, 0.3), lfo: L(5, 6) }),
    A({ wave: TRI, unison: 1, spread: 0, transpose: 12, level: 0.3, envAmt: 0, cutoff: 4000, amp: E(0.02, 0.3, 0.9, 0.3) }),
  ], X([0.2, 0.4, 0.5], [0.2, 0.4, 0.35], [0.3, 0.6, 0.4])),
  P('Lead', 'Brass Lead', [A({ unison: 2, detune: 8, spread: 0.3, cutoff: 900, res: 0.15, envAmt: 0.45, fenv: E(0.05, 0.3, 0.6, 0.2), amp: E(0.02, 0.2, 0.9, 0.15), lfo: L(5, 5) })], X([0, 0.6, 0.5], [0.15, 0.3, 0.3], [0.2, 0.5, 0.4])),
  P('Lead', 'Screamer', [A({ unison: 1, spread: 0, cutoff: 1400, res: 0.85, envAmt: 0.4, keyTrack: 1, fenv: E(0.002, 0.5, 0.4, 0.3), amp: E(0.004, 0.3, 0.85, 0.2) })], X([0, 0.6, 0.5], [0.25, 0.3, 0.45], [0.15, 0.5, 0.4]), 0.7),
  P('Lead', 'Glass Lead', [
    S('glass', { transpose: 12, level: 0.7, amp: E(0.01, 0.3, 0.9, 0.3), cutoff: 8000 }),
    A({ unison: 2, detune: 9, level: 0.5, cutoff: 2600, amp: E(0.01, 0.3, 0.8, 0.25) }),
  ], X([0, 0.6, 0.5], [0.2, 0.35, 0.35], [0.2, 0.6, 0.4])),
  P('Lead', 'Hollow Lead', [A({ wave: PUL, pw: 0.25, unison: 2, detune: 8, filterType: BP, cutoff: 1200, res: 0.4, envAmt: 0.2, keyTrack: 0.8, amp: E(0.01, 0.2, 0.9, 0.2), lfo: L(5, 6) })], X([0.2, 0.5, 0.5], [0.2, 0.3, 0.35], [0.2, 0.5, 0.4])),
  P('Lead', 'Vintage Mono', [A({ unison: 1, spread: 0, sub: 0.45, cutoff: 1500, res: 0.4, envAmt: 0.45, fenv: E(0.002, 0.35, 0.3, 0.2), amp: E(0.003, 0.3, 0.8, 0.15) })], X([0, 0.6, 0.5], [0.15, 0.3, 0.3], [0.1, 0.5, 0.4])),
  P('Lead', 'Laser', [F(1, [O(1, 0.9, 0.002, 0.3, 0.9, 0.15), O(4, 0.75, 0.002, 0.35, 0.1, 0.15)], { detune: 8, spread: 0.8, feedback: 0, amp: E(0.002, 0.3, 1, 0.15) })], X([0, 0.6, 0.5], [0.3, 0.2, 0.5], [0.15, 0.5, 0.4])),

  // ------------------------------------------------------------ pad
  P('Pad', 'Warm Pad', [A({ unison: 5, detune: 18, cutoff: 700, res: 0.15, envAmt: 0.25, amp: E(0.6, 0.8, 0.85, 1.4), fenv: E(0.9, 1.5, 0.6, 1.2) })], X([0.35, 0.4, 0.6], [0, 0.4, 0.3], [0.4, 0.75, 0.4])),
  P('Pad', 'Dark Pad', [
    A({ unison: 5, detune: 22, transpose: -12, cutoff: 320, res: 0.3, envAmt: 0.2, amp: E(1, 1, 0.9, 2), fenv: E(1.5, 2, 0.5, 2), lfo: L(0.15, 0, 0.25, 0.3) }),
    A({ wave: TRI, unison: 3, cutoff: 900, level: 0.5, amp: E(1.2, 1, 0.9, 2) }),
  ], X([0.3, 0.3, 0.6], [0.15, 0.5, 0.4], [0.45, 0.85, 0.5])),
  P('Pad', 'Bright Sweep', [A({ unison: 7, detune: 26, spread: 1, cutoff: 300, res: 0.4, envAmt: 0.7, fenv: E(2.5, 3, 0.5, 2), amp: E(0.3, 1, 0.9, 1.8) })], X([0.25, 0.4, 0.6], [0.2, 0.45, 0.4], [0.4, 0.8, 0.3])),
  P('Pad', 'Choir Heaven', [
    S('choir', { level: 0.8, width: 1.4, amp: E(0.5, 0.5, 1, 1.6) }),
    S('choir', { transpose: 12, level: 0.45, pan: 0.3, amp: E(0.9, 0.5, 1, 2), lfo: L(0.2, 0, 0, 0.4) }),
  ], X([0.2, 0.3, 0.5], [0, 0.4, 0.3], [0.5, 0.9, 0.35])),
  P('Pad', 'Glass Cathedral', [
    S('glass', { level: 0.75, width: 1.5, amp: E(0.8, 0.5, 1, 2.5), cutoff: 7000 }),
    F(3, [O(1, 0.8, 0.002, 3, 0, 2), O(3.5, 0.45, 0.002, 1.5, 0, 1.5), O(2, 0.5, 0.002, 2, 0, 2), O(7, 0.3, 0.002, 0.6, 0, 0.6)], { level: 0.35, detune: 8, spread: 1, feedback: 0, amp: E(0.002, 0.3, 1, 2.5) }),
  ], X([0.2, 0.3, 0.6], [0.2, 0.55, 0.45], [0.55, 0.9, 0.3])),
  P('Pad', 'PWM Strings', [
    A({ wave: PUL, pw: 0.3, unison: 5, detune: 16, cutoff: 2200, envAmt: 0.1, amp: E(0.35, 0.5, 0.9, 0.9) }),
    A({ wave: PUL, pw: 0.7, unison: 3, detune: 11, transpose: 12, level: 0.4, cutoff: 3000, envAmt: 0, amp: E(0.5, 0.5, 0.9, 1) }),
  ], X([0.4, 0.5, 0.6], [0, 0.4, 0.3], [0.35, 0.7, 0.4])),
  P('Pad', 'Space Pad', [
    A({ unison: 5, detune: 20, cutoff: 1100, res: 0.3, envAmt: 0.2, amp: E(1, 1, 0.9, 2.5), lfo: L(0.12, 0, 0.3, 0.7) }),
    S('glass', { transpose: 12, level: 0.45, amp: E(1.5, 1, 1, 3), lfo: L(0.09, 0, 0, 0.8) }),
  ], X([0.3, 0.3, 0.7], [0.3, 0.6, 0.5], [0.5, 0.9, 0.35])),
  P('Pad', 'Hollow Pad', [A({ wave: PUL, unison: 5, detune: 14, filterType: BP, cutoff: 800, res: 0.35, envAmt: 0.25, fenv: E(2, 2, 0.5, 2), amp: E(0.8, 1, 0.9, 1.8) })], X([0.35, 0.4, 0.6], [0.15, 0.5, 0.4], [0.45, 0.8, 0.4])),
  P('Pad', 'Analog Strings', [
    A({ unison: 7, detune: 15, spread: 0.9, cutoff: 2600, res: 0.1, envAmt: 0.1, amp: E(0.25, 0.4, 0.9, 0.7) }),
    A({ unison: 5, detune: 12, transpose: 12, level: 0.45, cutoff: 3600, envAmt: 0, amp: E(0.3, 0.4, 0.9, 0.8) }),
  ], X([0.4, 0.5, 0.6], [0, 0.4, 0.3], [0.35, 0.7, 0.4])),
  P('Pad', 'FM Crystal Pad', [F(3, [O(1, 0.8, 0.6, 2, 0.8, 2), O(2, 0.4, 1.2, 2, 0.5, 2), O(1, 0.75, 0.8, 2, 0.8, 2), O(3, 0.35, 1.5, 2, 0.4, 2), O(2, 0.5, 0.9, 2, 0.7, 2), O(5, 0.3, 0.4, 1.5, 0.2, 1.5)], { detune: 10, spread: 1, feedback: 0.1, amp: E(0.5, 1, 1, 2.2) })], X([0.3, 0.3, 0.6], [0.2, 0.5, 0.4], [0.5, 0.85, 0.3])),
  P('Pad', 'Vox Humana', [
    S('choir', { level: 0.7, amp: E(0.3, 0.5, 1, 1), lfo: L(5, 10) }),
    A({ wave: PUL, pw: 0.35, unison: 3, detune: 12, cutoff: 1200, level: 0.5, envAmt: 0.1, amp: E(0.3, 0.5, 0.9, 1), lfo: L(5.3, 8) }),
  ], X([0.35, 0.5, 0.5], [0, 0.4, 0.3], [0.4, 0.75, 0.4])),
  P('Pad', 'Noise Wash', [
    A({ osc: 0, unison: 1, noise: 0.8, level: 0.6, filterType: BP, cutoff: 900, res: 0.6, envAmt: 0.3, fenv: E(3, 3, 0.5, 3), amp: E(1.5, 1, 0.9, 3), lfo: L(0.1, 0, 0.5, 0.6) }),
    A({ unison: 5, detune: 20, cutoff: 500, level: 0.6, amp: E(1.5, 1, 0.9, 3) }),
  ], X([0.3, 0.3, 0.6], [0.2, 0.6, 0.5], [0.5, 0.9, 0.4])),
  P('Pad', 'Slow Motion', [
    A({ wave: TRI, unison: 5, detune: 14, cutoff: 1800, envAmt: 0.2, amp: E(2.5, 1, 0.9, 4), fenv: E(3, 2, 0.6, 4) }),
    S('choir', { level: 0.5, amp: E(3, 1, 1, 4) }),
  ], X([0.3, 0.2, 0.7], [0.2, 0.7, 0.5], [0.55, 0.95, 0.4])),
  P('Pad', 'Aurora', [
    S('glass', { level: 0.6, amp: E(1.2, 1, 1, 3), lfo: L(0.2, 0, 0.3, 0.5), cutoff: 5000 }),
    S('choir', { transpose: 12, level: 0.4, amp: E(1.8, 1, 1, 3), lfo: L(0.13, 0, 0, 0.7) }),
    F(3, [O(2, 0.6, 1.5, 2, 0.7, 3), O(7, 0.3, 2, 2, 0.3, 3), O(3, 0.5, 2, 2, 0.6, 3), O(9, 0.25, 2.5, 2, 0.2, 3)], { level: 0.3, detune: 12, spread: 1, feedback: 0, amp: E(1.5, 1, 1, 3) }),
  ], X([0.25, 0.3, 0.6], [0.25, 0.6, 0.5], [0.55, 0.9, 0.3])),
  P('Pad', 'Ocean', [
    A({ unison: 7, detune: 30, cutoff: 400, res: 0.35, envAmt: 0, lfo: L(0.08, 0, 0.6, 0.4), amp: E(2, 1, 0.9, 3) }),
    A({ osc: 0, unison: 1, noise: 0.5, cutoff: 600, level: 0.45, envAmt: 0, lfo: L(0.11, 0, 0.7, 0.7), amp: E(2, 1, 0.9, 3) }),
  ], X([0.3, 0.2, 0.7], [0.2, 0.7, 0.5], [0.5, 0.9, 0.5])),
  P('Pad', 'Night Drive', [
    A({ unison: 5, detune: 16, cutoff: 1300, res: 0.2, envAmt: 0.3, fenv: E(0.02, 1.2, 0.4, 1), amp: E(0.05, 0.8, 0.8, 1) }),
    A({ wave: PUL, pw: 0.4, unison: 3, transpose: -12, level: 0.5, cutoff: 700, amp: E(0.05, 0.8, 0.8, 1) }),
  ], X([0.4, 0.5, 0.6], [0.2, 0.37, 0.4], [0.3, 0.7, 0.4])),
  P('Pad', 'Shimmer', [
    A({ unison: 5, detune: 18, cutoff: 1600, amp: E(0.7, 1, 0.9, 2) }),
    S('glass', { transpose: 24, level: 0.3, amp: E(1.5, 1, 1, 3), lfo: L(0.3, 0, 0, 0.8) }),
    S('bell', { transpose: 12, level: 0.3, amp: E(0.002, 0.3, 1, 2) }),
  ], X([0.3, 0.4, 0.6], [0.25, 0.5, 0.5], [0.5, 0.9, 0.25])),
  P('Pad', 'Halo', [
    S('choir', { transpose: 12, level: 0.6, width: 1.6, amp: E(1, 1, 1, 2.5) }),
    F(15, [O(1, 0.7, 1, 1, 0.9, 2), O(2, 0.5, 1.4, 1, 0.8, 2), O(3, 0.3, 1.8, 1, 0.7, 2), O(4, 0.25, 2.2, 1, 0.6, 2)], { level: 0.5, detune: 8, spread: 1, feedback: 0, amp: E(1, 1, 1, 2.5) }),
  ], X([0.3, 0.3, 0.6], [0.15, 0.6, 0.4], [0.55, 0.9, 0.3])),

  // ------------------------------------------------------------ keys
  P('Keys', 'DX E-Piano', [F(3, EP, { level: 0.85, velSens: 0.7 })], X([0.25, 0.5, 0.5], [0, 0.4, 0.3], [0.2, 0.6, 0.4])),
  P('Keys', 'Tine Piano', [F(3, TINE, { feedback: 0.1, detune: 4, velSens: 0.8, level: 0.85 })], X([0.2, 0.5, 0.4], [0, 0.4, 0.3], [0.2, 0.6, 0.4])),
  P('Keys', 'Wurly', [F(3, [O(1, 0.9, 0.002, 1.4, 0.1, 0.25), O(1, 0.62, 0.002, 0.5, 0.1, 0.2), O(1, 0.8, 0.002, 1.6, 0.1, 0.25), O(2, 0.45, 0.002, 0.4, 0, 0.2)], { feedback: 0, detune: 3, lfo: L(5.5, 0, 0, 0.35), level: 0.85, velSens: 0.7 })], X([0.1, 0.5, 0.4], [0, 0.4, 0.3], [0.15, 0.5, 0.4])),
  P('Keys', 'FM Clav', [F(2, [O(1, 0.95, 0.002, 0.6, 0, 0.1), O(3, 0.7, 0.002, 0.35, 0, 0.1), O(1, 0.5, 0.002, 0.15, 0, 0.1), O(1, 0.8, 0.002, 0.5, 0, 0.1), O(5, 0.6, 0.002, 0.2, 0, 0.1), O(2, 0.4, 0.002, 0.1, 0, 0.1)], { feedback: 0.4, detune: 0, amp: E(0.002, 0.3, 1, 0.1) })], X([0.15, 0.6, 0.4], [0, 0.4, 0.3], [0.1, 0.4, 0.5])),
  P('Keys', 'Drawbar Organ', [F(15, organ([0.8, 0.9, 0.6, 0.7, 0.45, 0.35]), { detune: 3, spread: 0.5, feedback: 0, velSens: 0, amp: E(0.005, 0.1, 1, 0.06) })], X([0.45, 3, 0.4], [0, 0.4, 0.3], [0.2, 0.6, 0.4])),
  P('Keys', 'Perc Organ', [F(15, [O(0.5, 0.8, 0.005, 0.1, 1, 0.06), O(1, 0.85, 0.005, 0.1, 1, 0.06), O(2, 0.55, 0.005, 0.1, 1, 0.06), O(1.5, 0.4, 0.005, 0.1, 1, 0.06), O(3, 0.8, 0.002, 0.22, 0, 0.1), O(4, 0.6, 0.002, 0.15, 0, 0.1)], { detune: 3, spread: 0.5, feedback: 0, velSens: 0, amp: E(0.005, 0.1, 1, 0.06) })], X([0.4, 3, 0.4], [0, 0.4, 0.3], [0.2, 0.6, 0.4])),
  P('Keys', 'Rock Organ', [F(13, [O(0.5, 0.85, 0.005, 0.1, 1, 0.06), O(1, 0.9, 0.005, 0.1, 1, 0.06), O(2, 0.7, 0.005, 0.1, 1, 0.06), O(3, 0.6, 0.005, 0.1, 1, 0.06), O(1, 0.8, 0.005, 0.1, 1, 0.06), O(1, 0.6, 0.005, 0.1, 1, 0.06)], { detune: 4, spread: 0.6, feedback: 0.6, velSens: 0, amp: E(0.005, 0.1, 1, 0.06) })], X([0.5, 5, 0.4], [0, 0.4, 0.3], [0.2, 0.6, 0.4])),
  P('Keys', 'Harpsichord', [
    A({ wave: PUL, pw: 0.18, unison: 1, spread: 0, cutoff: 5000, res: 0.2, envAmt: 0.2, keyTrack: 0.8, fenv: E(0.002, 0.4, 0.2, 0.2), amp: E(0.002, 1.8, 0, 0.2) }),
    S('pluck', { transpose: 12, level: 0.5, amp: E(0.002, 0.3, 1, 0.25) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.2, 0.6, 0.3])),
  P('Keys', 'Digital Piano', [
    F(3, TINE, { feedback: 0.05, detune: 3, velSens: 0.8, level: 0.8 }),
    S('pluck', { level: 0.5, width: 0.8, cutoff: 5000, amp: E(0.002, 0.3, 1, 0.4) }),
  ], X([0.15, 0.5, 0.4], [0, 0.4, 0.3], [0.25, 0.65, 0.4])),
  P('Keys', 'Dream Keys', [
    F(3, EP, { level: 0.8, velSens: 0.7 }),
    A({ unison: 5, detune: 16, cutoff: 800, level: 0.45, envAmt: 0.2, amp: E(0.8, 1, 0.8, 1.5), fenv: E(1, 1.5, 0.5, 1.5) }),
  ], X([0.3, 0.4, 0.6], [0.2, 0.45, 0.4], [0.4, 0.8, 0.35])),
  P('Keys', 'Toy Piano', [F(3, [O(1, 0.9, 0.002, 0.8, 0, 0.3), O(5.4, 0.55, 0.002, 0.25, 0, 0.2), O(2, 0.6, 0.002, 0.5, 0, 0.3), O(7.1, 0.4, 0.002, 0.1, 0, 0.1)], { transpose: 12, detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.4) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.2, 0.5, 0.4])),
  P('Keys', 'Pipe Organ', [F(15, organ([0.75, 0.85, 0.7, 0.4, 0.5, 0.3], [0.5, 1, 2, 3, 4, 8], 0.05, 0.25), { detune: 4, spread: 0.8, feedback: 0, velSens: 0, amp: E(0.05, 0.1, 1, 0.3) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.5, 0.9, 0.3])),
  P('Keys', 'Ballad EP', [
    F(3, [O(1, 0.9, 0.002, 2.4, 0, 0.4), O(14, 0.3, 0.002, 0.1, 0, 0.2), O(1, 0.8, 0.002, 3, 0, 0.4), O(1, 0.38, 0.002, 1.6, 0, 0.3), O(1, 0.75, 0.002, 2.6, 0, 0.4), O(1, 0.3, 0.002, 1, 0, 0.3)], { level: 0.8, detune: 6, feedback: 0.1, velSens: 0.7, amp: E(0.002, 0.3, 1, 0.4) }),
    S('choir', { level: 0.3, amp: E(0.8, 1, 1, 1.5) }),
  ], X([0.4, 0.4, 0.6], [0.12, 0.45, 0.35], [0.35, 0.75, 0.4])),
  P('Keys', 'Synth Clav', [A({ wave: PUL, pw: 0.2, unison: 1, spread: 0, cutoff: 900, res: 0.5, envAmt: 0.6, fenv: E(0.002, 0.2, 0, 0.15), amp: E(0.002, 0.9, 0, 0.12) })], X([0.2, 0.6, 0.4], [0, 0.4, 0.3], [0.1, 0.4, 0.5])),

  // ------------------------------------------------------------ bell
  P('Bell', 'Tubular Bell', [F(3, [O(1, 0.85, 0.002, 3.5, 0, 2.5), O(3.5, 0.6, 0.002, 2, 0, 2), O(1, 0.8, 0.002, 3, 0, 2.5), O(3.5, 0.55, 0.002, 2.5, 0, 2), O(2, 0.5, 0.002, 1.5, 0, 1.5), O(7.07, 0.5, 0.002, 0.6, 0, 0.6)], { detune: 5, spread: 0.9, feedback: 0, amp: E(0.002, 0.3, 1, 3) })], X([0, 0.6, 0.5], [0.1, 0.5, 0.3], [0.4, 0.85, 0.3])),
  P('Bell', 'Glockenspiel', [F(3, GLOCK, { transpose: 24, detune: 3, feedback: 0, amp: E(0.002, 0.3, 1, 1.2) })], X([0, 0.6, 0.5], [0.1, 0.4, 0.3], [0.3, 0.7, 0.3])),
  P('Bell', 'Marimba', [F(3, [O(1, 0.9, 0.002, 0.7, 0, 0.4), O(4, 0.5, 0.002, 0.08, 0, 0.1), O(1, 0.6, 0.002, 0.5, 0, 0.4), O(10, 0.3, 0.002, 0.04, 0, 0.05)], { detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.5) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.25, 0.6, 0.4])),
  P('Bell', 'Vibraphone', [F(3, [O(1, 0.9, 0.002, 3, 0, 1.2), O(4, 0.4, 0.002, 0.5, 0, 0.5), O(1, 0.7, 0.002, 3.5, 0, 1.2), O(10, 0.25, 0.002, 0.12, 0, 0.1)], { detune: 3, feedback: 0, lfo: L(5, 0, 0, 0.5), amp: E(0.002, 0.3, 1, 1.4) })], X([0.15, 0.5, 0.4], [0, 0.4, 0.3], [0.35, 0.75, 0.35])),
  P('Bell', 'Kalimba', [
    F(3, [O(1, 0.9, 0.002, 0.9, 0, 0.5), O(6.3, 0.45, 0.002, 0.07, 0, 0.1), O(3, 0.3, 0.002, 0.3, 0, 0.3)], { detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.6) }),
    S('pluck', { transpose: 12, level: 0.35, amp: E(0.002, 0.3, 1, 0.4) }),
  ], X([0, 0.6, 0.5], [0.15, 0.33, 0.35], [0.3, 0.65, 0.4])),
  P('Bell', 'Music Box', [
    S('bell', { transpose: 12, level: 0.6, amp: E(0.002, 0.3, 1, 1.5) }),
    F(3, GLOCK, { transpose: 12, level: 0.5, detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 1.2) }),
  ], X([0, 0.6, 0.5], [0.15, 0.4, 0.3], [0.35, 0.7, 0.3])),
  P('Bell', 'Crystal Bell', [
    S('bell', { level: 0.7, width: 1.5, amp: E(0.002, 0.3, 1, 2) }),
    S('glass', { transpose: 12, level: 0.35, amp: E(0.3, 1.5, 0, 1.5) }),
  ], X([0.2, 0.4, 0.5], [0.3, 0.4, 0.5], [0.4, 0.85, 0.25])),
  P('Bell', 'Gamelan', [F(3, [O(1, 0.85, 0.002, 2, 0, 1.5), O(2.4, 0.6, 0.002, 1, 0, 1), O(1.48, 0.7, 0.002, 1.6, 0, 1.5), O(3.9, 0.5, 0.002, 0.7, 0, 0.7), O(2.07, 0.5, 0.002, 1.2, 0, 1.2), O(5.9, 0.4, 0.002, 0.4, 0, 0.4)], { detune: 9, spread: 1, feedback: 0, amp: E(0.002, 0.3, 1, 2) })], X([0, 0.6, 0.5], [0.15, 0.45, 0.4], [0.4, 0.8, 0.3])),
  P('Bell', 'Steel Drum', [F(1, [O(1, 0.9, 0.002, 0.9, 0, 0.4), O(2, 0.55, 0.002, 0.4, 0, 0.3), O(2, 0.6, 0.002, 0.6, 0, 0.4), O(4.02, 0.4, 0.002, 0.3, 0, 0.3)], { detune: 4, feedback: 0, amp: E(0.002, 0.3, 1, 0.6) })], X([0.15, 0.5, 0.4], [0, 0.4, 0.3], [0.3, 0.65, 0.4])),
  P('Bell', 'Celesta', [F(3, [O(1, 0.9, 0.002, 1.5, 0, 0.8), O(4, 0.35, 0.002, 0.3, 0, 0.3), O(2, 0.5, 0.002, 0.9, 0, 0.6), O(8, 0.25, 0.002, 0.15, 0, 0.15)], { transpose: 12, detune: 2, feedback: 0, amp: E(0.002, 0.3, 1, 1) })], X([0, 0.6, 0.5], [0.1, 0.4, 0.3], [0.35, 0.7, 0.3])),

  // ------------------------------------------------------------ 80s digital
  // Wavetable-hybrid pianos and piano/bell stacks: a gritty digital wave through an analog
  // low-pass that closes as the note decays, a hard FM hammer, and a bell an octave up.
  P('80s Digital', 'Wavetable Grand', [
    A({ wave: PUL, pw: 0.28, unison: 2, detune: 7, spread: 0.5, level: 0.6, cutoff: 420, res: 0.12, envAmt: 0.5, keyTrack: 0.7, velSens: 0.7, fenv: E(0.002, 1.1, 0.12, 0.3), amp: E(0.002, 3.5, 0, 0.3) }),
    F(3, DPNO, { level: 0.75, detune: 4, feedback: 0.05, velSens: 0.8, amp: E(0.002, 0.3, 1, 0.3) }),
    S('8bit', { level: 0.35, cutoff: 2600, velSens: 0.6, amp: E(0.002, 1.2, 0, 0.25) }),
  ], X([0.2, 0.5, 0.4], [0, 0.4, 0.3], [0.22, 0.6, 0.4])),
  P('80s Digital', 'Piano Bell', [
    F(3, DPNO, { level: 0.8, detune: 4, feedback: 0.05, velSens: 0.8, amp: E(0.002, 0.3, 1, 0.3) }),
    A({ unison: 2, detune: 8, spread: 0.6, level: 0.5, cutoff: 380, res: 0.1, envAmt: 0.45, keyTrack: 0.7, velSens: 0.6, fenv: E(0.002, 0.9, 0.1, 0.3), amp: E(0.002, 3, 0, 0.3) }),
    F(3, DBELL, { transpose: 12, level: 0.5, detune: 6, spread: 1, feedback: 0, velSens: 0.7, amp: E(0.002, 0.3, 1, 1.4) }),
    S('bell', { transpose: 12, level: 0.3, width: 1.4, velSens: 0.7, amp: E(0.002, 0.3, 1, 1.2) }),
  ], X([0.25, 0.5, 0.5], [0.08, 0.4, 0.3], [0.3, 0.7, 0.35])),
  P('80s Digital', 'Crystal Grand', [
    F(3, DPNO, { level: 0.75, detune: 5, feedback: 0.12, velSens: 0.8, amp: E(0.002, 0.3, 1, 0.35) }),
    F(3, DBELL, { transpose: 12, level: 0.6, detune: 8, spread: 1, feedback: 0, velSens: 0.8, amp: E(0.002, 0.3, 1, 1.6) }),
    S('glass', { transpose: 12, level: 0.3, cutoff: 7000, width: 1.5, velSens: 0.4, amp: E(0.002, 1.6, 0, 0.8) }),
    S('pluck', { transpose: 12, level: 0.35, width: 1.2, cutoff: 6000, velSens: 0.7, amp: E(0.002, 0.3, 1, 0.4) }),
  ], X([0.3, 0.45, 0.5], [0.1, 0.38, 0.3], [0.32, 0.75, 0.3])),
  P('80s Digital', 'Lo-Fi Wave Piano', [
    S('8bit', { level: 0.72, pan: -0.35, fine: -5, cutoff: 3200, res: 0.15, velSens: 0.7, amp: E(0.002, 2.2, 0, 0.25) }),
    S('8bit', { level: 0.72, pan: 0.35, fine: 5, cutoff: 3200, res: 0.15, velSens: 0.7, amp: E(0.002, 2.2, 0, 0.25) }),
    A({ wave: TRI, unison: 1, spread: 0, level: 0.75, cutoff: 900, res: 0, envAmt: 0.25, keyTrack: 0.6, velSens: 0.6, fenv: E(0.002, 0.8, 0, 0.3), amp: E(0.002, 3.2, 0, 0.3) }),
    F(1, [O(1, 0.7, 0.002, 0.5, 0, 0.2), O(9, 0.45, 0.002, 0.05, 0, 0.1)], { level: 0.65, detune: 0, feedback: 0, velSens: 0.9, amp: E(0.002, 0.3, 1, 0.2) }),
  ], X([0.25, 0.6, 0.45], [0, 0.4, 0.3], [0.2, 0.55, 0.45])),
  P('80s Digital', 'Bell Tine', [
    F(3, TINE, { level: 0.8, detune: 4, feedback: 0.08, velSens: 0.8 }),
    F(3, DBELL, { transpose: 12, level: 0.45, detune: 7, spread: 1, feedback: 0, velSens: 0.8, amp: E(0.002, 0.3, 1, 1.4) }),
    A({ wave: PUL, pw: 0.35, unison: 2, detune: 9, spread: 0.7, level: 0.4, cutoff: 500, res: 0.15, envAmt: 0.35, keyTrack: 0.6, fenv: E(0.002, 0.7, 0.1, 0.3), amp: E(0.002, 2.4, 0, 0.3) }),
  ], X([0.35, 0.5, 0.55], [0.1, 0.4, 0.3], [0.28, 0.7, 0.35])),
  P('80s Digital', 'Ballad Bell Keys', [
    F(3, DPNO, { level: 0.75, detune: 5, feedback: 0.05, velSens: 0.8, amp: E(0.002, 0.3, 1, 0.4) }),
    F(3, DBELL, { transpose: 12, level: 0.45, detune: 7, spread: 1, feedback: 0, velSens: 0.7, amp: E(0.002, 0.3, 1, 1.6) }),
    A({ unison: 5, detune: 15, level: 0.4, cutoff: 700, res: 0.1, envAmt: 0.2, amp: E(0.7, 1, 0.8, 1.4), fenv: E(1, 1.5, 0.5, 1.4) }),
    S('choir', { level: 0.25, width: 1.3, amp: E(0.9, 1, 1, 1.6) }),
  ], X([0.35, 0.4, 0.6], [0.12, 0.45, 0.35], [0.38, 0.8, 0.35])),
  P('80s Digital', 'Glass Hammer', [
    F(3, DBELL, { level: 0.88, detune: 6, spread: 0.9, feedback: 0, velSens: 0.8, amp: E(0.002, 0.3, 1, 1.2) }),
    S('bell', { level: 0.52, width: 1.5, velSens: 0.7, amp: E(0.002, 0.3, 1, 1.2) }),
    A({ wave: PUL, pw: 0.22, unison: 1, spread: 0, level: 0.52, cutoff: 600, res: 0.3, envAmt: 0.5, keyTrack: 0.8, velSens: 0.7, fenv: E(0.002, 0.3, 0, 0.2), amp: E(0.002, 1.2, 0, 0.25) }),
  ], X([0.2, 0.5, 0.5], [0.25, 0.36, 0.4], [0.35, 0.8, 0.3])),
  P('80s Digital', 'Pedal Shimmer', [
    F(3, DPNO, { level: 0.7, detune: 5, feedback: 0.05, velSens: 0.8, amp: E(0.002, 0.3, 1, 1.2) }),
    S('bell', { transpose: 12, level: 0.4, width: 1.5, velSens: 0.7, amp: E(0.002, 0.3, 1, 2) }),
    S('glass', { transpose: 12, level: 0.35, cutoff: 6000, width: 1.5, velSens: 0.3, amp: E(1.2, 1, 0.8, 2.5), lfo: L(0.25, 0, 0.15, 0.5) }),
    F(3, DBELL, { transpose: 12, level: 0.4, detune: 9, spread: 1, feedback: 0, velSens: 0.7, amp: E(0.002, 0.3, 1, 2) }),
  ], X([0.3, 0.35, 0.6], [0.2, 0.5, 0.45], [0.48, 0.9, 0.3])),

  // ------------------------------------------------------------ pluck
  P('Pluck', 'Trance Pluck', [A({ unison: 7, detune: 22, spread: 1, cutoff: 500, res: 0.3, envAmt: 0.6, fenv: E(0.002, 0.25, 0, 0.25), amp: E(0.002, 0.4, 0, 0.3) })], X([0, 0.6, 0.5], [0.3, 0.3, 0.45], [0.3, 0.7, 0.35])),
  P('Pluck', 'Koto', [
    S('pluck', { level: 0.8, amp: E(0.002, 0.3, 1, 0.6), lfo: L(5, 6) }),
    F(1, [O(1, 0.7, 0.002, 0.5, 0, 0.3), O(3, 0.6, 0.002, 0.1, 0, 0.1)], { level: 0.5, detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.4) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.3, 0.65, 0.4])),
  P('Pluck', 'Harp', [
    S('pluck', { level: 0.8, width: 1.4, cutoff: 4000, amp: E(0.002, 0.3, 1, 1.2) }),
    A({ wave: TRI, unison: 1, spread: 0, level: 0.4, cutoff: 1500, envAmt: 0.2, amp: E(0.002, 1.5, 0, 1.2) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.35])),
  P('Pluck', 'Nylon Guitar', [
    S('pluck', { cutoff: 3000, width: 0.5, level: 0.85, amp: E(0.002, 0.3, 1, 0.4) }),
    F(1, [O(1, 0.7, 0.002, 1, 0, 0.3), O(1, 0.4, 0.002, 0.3, 0, 0.2)], { level: 0.45, detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.4) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.2, 0.55, 0.4])),
  P('Pluck', 'Muted Guitar', [
    S('pluck', { cutoff: 1400, res: 0.2, width: 0.4, amp: E(0.002, 0.18, 0, 0.08) }),
    A({ wave: PUL, pw: 0.3, unison: 1, spread: 0, cutoff: 600, envAmt: 0.4, level: 0.5, fenv: E(0.002, 0.1, 0, 0.08), amp: E(0.002, 0.15, 0, 0.08) }),
  ], X([0, 0.6, 0.5], [0.15, 0.25, 0.3], [0.12, 0.4, 0.5])),
  P('Pluck', 'Pizzicato', [
    A({ unison: 3, detune: 10, cutoff: 900, envAmt: 0.4, fenv: E(0.002, 0.15, 0, 0.15), amp: E(0.004, 0.22, 0, 0.2) }),
    S('pluck', { level: 0.5, cutoff: 2500, amp: E(0.002, 0.3, 0, 0.2) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.7, 0.4])),
  P('Pluck', 'Synth Pluck', [A({ wave: PUL, pw: 0.4, unison: 3, detune: 12, cutoff: 700, res: 0.35, envAmt: 0.55, fenv: E(0.002, 0.3, 0.05, 0.3), amp: E(0.002, 0.5, 0.1, 0.35) })], X([0.2, 0.5, 0.5], [0.25, 0.33, 0.4], [0.25, 0.6, 0.4])),
  P('Pluck', 'Bright Pluck', [F(3, [O(1, 0.9, 0.002, 0.6, 0, 0.3), O(2, 0.6, 0.002, 0.2, 0, 0.2), O(2, 0.6, 0.002, 0.4, 0, 0.3), O(3, 0.5, 0.002, 0.12, 0, 0.1), O(4, 0.4, 0.002, 0.3, 0, 0.2), O(1, 0.4, 0.002, 0.1, 0, 0.1)], { detune: 6, feedback: 0.2, amp: E(0.002, 0.3, 1, 0.4) })], X([0, 0.6, 0.5], [0.25, 0.3, 0.45], [0.25, 0.6, 0.35])),
  P('Pluck', 'Sitar', [
    S('pluck', { level: 0.7, lfo: L(5, 5), amp: E(0.002, 0.3, 1, 0.5) }),
    A({ unison: 1, spread: 0, filterType: BP, cutoff: 1500, res: 0.7, envAmt: -0.3, level: 0.5, fenv: E(0.002, 0.8, 0, 0.5), amp: E(0.002, 1.2, 0, 0.4) }),
  ], X([0, 0.6, 0.5], [0.12, 0.35, 0.3], [0.3, 0.65, 0.4])),
  P('Pluck', 'Dulcimer', [
    S('pluck', { transpose: 12, level: 0.6, pan: -0.3, amp: E(0.002, 0.3, 1, 0.8) }),
    S('pluck', { transpose: 12, fine: 8, level: 0.6, pan: 0.3, amp: E(0.002, 0.3, 1, 0.8) }),
    S('bell', { transpose: 12, level: 0.25, amp: E(0.002, 0.3, 1, 0.8) }),
  ], X([0, 0.6, 0.5], [0.15, 0.3, 0.35], [0.3, 0.7, 0.35])),

  // ------------------------------------------------------------ orchestral
  P('Orchestral', 'Synth Brass', [
    A({ unison: 3, detune: 10, cutoff: 600, res: 0.15, envAmt: 0.5, fenv: E(0.06, 0.4, 0.6, 0.25), amp: E(0.03, 0.3, 0.9, 0.2) }),
    A({ unison: 2, detune: 7, transpose: -12, level: 0.5, cutoff: 500, envAmt: 0.45, fenv: E(0.08, 0.4, 0.6, 0.25), amp: E(0.03, 0.3, 0.9, 0.2) }),
  ], X([0.2, 0.5, 0.5], [0, 0.4, 0.3], [0.25, 0.65, 0.4])),
  P('Orchestral', 'Soft Horns', [A({ unison: 2, detune: 6, spread: 0.5, cutoff: 380, res: 0.1, envAmt: 0.3, fenv: E(0.12, 0.5, 0.5, 0.3), amp: E(0.08, 0.3, 0.9, 0.3) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.4, 0.8, 0.4])),
  P('Orchestral', 'FM Brass', [F(1, BRASS, { feedback: 0.35, detune: 7, amp: E(0.02, 0.3, 1, 0.2) })], X([0.15, 0.5, 0.4], [0, 0.4, 0.3], [0.25, 0.65, 0.4])),
  P('Orchestral', 'Solo Strings', [A({ unison: 2, detune: 7, spread: 0.3, cutoff: 2400, res: 0.2, envAmt: 0.1, amp: E(0.12, 0.3, 0.9, 0.35), lfo: L(5.6, 11) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.4])),
  P('Orchestral', 'String Ensemble', [
    A({ unison: 7, detune: 14, cutoff: 2800, envAmt: 0.1, amp: E(0.2, 0.4, 0.9, 0.6) }),
    A({ unison: 5, detune: 12, transpose: -12, level: 0.55, cutoff: 1800, envAmt: 0.1, amp: E(0.25, 0.4, 0.9, 0.6) }),
    S('choir', { level: 0.25, amp: E(0.4, 0.5, 1, 0.8) }),
  ], X([0.35, 0.5, 0.6], [0, 0.4, 0.3], [0.4, 0.8, 0.4])),
  P('Orchestral', 'Octave Strings', [
    A({ unison: 5, detune: 14, pan: -0.4, cutoff: 2400, envAmt: 0.1, amp: E(0.2, 0.4, 0.9, 0.6) }),
    A({ unison: 5, detune: 12, pan: 0.4, transpose: 12, level: 0.6, cutoff: 3400, envAmt: 0.1, amp: E(0.25, 0.4, 0.9, 0.7) }),
  ], X([0.3, 0.5, 0.6], [0, 0.4, 0.3], [0.4, 0.8, 0.4])),
  P('Orchestral', 'Brass Section', [
    A({ unison: 3, detune: 9, pan: -0.5, cutoff: 650, envAmt: 0.5, level: 0.65, fenv: E(0.05, 0.4, 0.6, 0.25), amp: E(0.03, 0.3, 0.9, 0.2) }),
    A({ unison: 3, detune: 13, pan: 0.5, cutoff: 560, envAmt: 0.5, level: 0.65, fenv: E(0.08, 0.5, 0.6, 0.25), amp: E(0.04, 0.3, 0.9, 0.2) }),
    F(1, BRASS, { level: 0.5, feedback: 0.3, detune: 5, amp: E(0.02, 0.3, 1, 0.2) }),
  ], X([0.15, 0.5, 0.4], [0, 0.4, 0.3], [0.3, 0.7, 0.4])),
  P('Orchestral', 'Flute', [
    A({ wave: SIN, unison: 1, spread: 0, noise: 0.08, cutoff: 3500, envAmt: 0, amp: E(0.07, 0.2, 0.9, 0.2), lfo: L(5, 9) }),
    A({ wave: TRI, unison: 1, spread: 0, transpose: 12, level: 0.25, envAmt: 0, cutoff: 4000, amp: E(0.1, 0.2, 0.8, 0.2) }),
  ], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.4])),
  P('Orchestral', 'Clarinet', [A({ wave: PUL, unison: 1, spread: 0, cutoff: 1300, res: 0.15, envAmt: 0.15, amp: E(0.05, 0.2, 0.9, 0.15), lfo: L(5, 5) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.4])),
  P('Orchestral', 'Oboe', [F(1, [O(1, 0.9, 0.04, 0.2, 0.9, 0.15), O(2, 0.6, 0.04, 0.3, 0.7, 0.15), O(3, 0.5, 0.04, 0.2, 0.8, 0.15), O(1, 0.5, 0.04, 0.3, 0.6, 0.15)], { detune: 0, feedback: 0, lfo: L(5.5, 7), amp: E(0.03, 0.3, 1, 0.15) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.4])),
  P('Orchestral', 'Cello', [A({ unison: 2, detune: 6, transpose: -12, spread: 0.3, cutoff: 1100, res: 0.25, envAmt: 0.15, amp: E(0.1, 0.3, 0.9, 0.3), lfo: L(5.2, 9) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.35, 0.75, 0.4])),
  P('Orchestral', 'Choir Aahs', [
    S('choir', { level: 0.8, amp: E(0.15, 0.3, 1, 0.6), lfo: L(5, 6) }),
    S('choir', { fine: 9, pan: 0.4, level: 0.5, amp: E(0.2, 0.3, 1, 0.7) }),
  ], X([0.2, 0.4, 0.5], [0, 0.4, 0.3], [0.45, 0.85, 0.35])),

  // ------------------------------------------------------------ fx
  P('FX', 'Wind', [A({ osc: 0, unison: 1, noise: 1, level: 0.7, filterType: BP, cutoff: 700, res: 0.7, envAmt: 0, keyTrack: 1, lfo: L(0.13, 0, 0.6, 0.7), amp: E(1.5, 1, 1, 2.5) })], X([0, 0.6, 0.5], [0.2, 0.6, 0.4], [0.5, 0.9, 0.4])),
  P('FX', 'Sci-Fi Drone', [
    F(0, [O(1, 0.9, 2, 1, 1, 4), O(1.01, 0.6, 2, 1, 1, 4), O(0.5, 0.6, 3, 1, 1, 4), O(3.01, 0.4, 3, 1, 1, 4), O(0.25, 0.5, 4, 1, 1, 4), O(7.03, 0.4, 4, 1, 1, 4)], { detune: 12, spread: 1, feedback: 0.5, lfo: L(0.1, 20, 0, 0.6), amp: E(2, 1, 1, 4) }),
    A({ unison: 5, detune: 30, transpose: -12, cutoff: 300, level: 0.5, envAmt: 0, amp: E(2, 1, 1, 4) }),
  ], X([0.3, 0.2, 0.7], [0.3, 0.7, 0.6], [0.5, 0.95, 0.4])),
  P('FX', 'Metallic Rain', [F(3, [O(1, 0.8, 0.002, 0.15, 0, 0.15), O(7.3, 0.7, 0.002, 0.1, 0, 0.1), O(2.9, 0.7, 0.002, 0.2, 0, 0.2), O(11.1, 0.6, 0.002, 0.08, 0, 0.08), O(5.3, 0.6, 0.002, 0.12, 0, 0.12), O(13.7, 0.6, 0.002, 0.05, 0, 0.05)], { transpose: 12, detune: 14, spread: 1, feedback: 0.3, amp: E(0.002, 0.3, 1, 0.2) })], X([0, 0.6, 0.5], [0.5, 0.22, 0.7], [0.4, 0.85, 0.3])),
  P('FX', 'Bit Storm', [
    S('8bit', { lfo: L(11, 60, 0, 1), level: 0.6, amp: E(0.002, 0.3, 0.8, 0.4) }),
    S('8bit', { transpose: 7, lfo: L(7, 40, 0.5, 1), cutoff: 3000, level: 0.5, amp: E(0.002, 0.3, 0.8, 0.4) }),
  ], X([0, 0.6, 0.5], [0.35, 0.18, 0.6], [0.2, 0.6, 0.4])),
  P('FX', 'Helicopter', [A({ osc: 0, unison: 1, noise: 1, cutoff: 500, res: 0.4, envAmt: 0, keyTrack: 0.5, lfo: L(11, 0, 0.9, 0.3), amp: E(0.5, 1, 1, 1) })], X([0, 0.6, 0.5], [0, 0.4, 0.3], [0.2, 0.6, 0.5])),
  P('FX', 'Alien Choir', [
    S('choir', { transpose: -12, lfo: L(3, 35, 0.4, 0.8), width: 2, cutoff: 6000, amp: E(0.6, 1, 1, 2) }),
    F(1, [O(1, 0.8, 0.5, 1, 0.9, 2), O(1.41, 0.6, 1, 2, 0.6, 2)], { detune: 15, spread: 1, level: 0.5, feedback: 0, amp: E(0.6, 1, 1, 2) }),
  ], X([0.3, 0.3, 0.7], [0.3, 0.5, 0.5], [0.5, 0.9, 0.3])),
  P('FX', 'Dark Matter', [
    A({ unison: 7, detune: 45, transpose: -24, cutoff: 200, res: 0.6, envAmt: 0.3, fenv: E(4, 4, 0.3, 4), amp: E(2, 1, 1, 5), lfo: L(0.07, 0, 0.5, 0.5) }),
    S('glass', { transpose: -12, level: 0.5, cutoff: 1500, lfo: L(0.11, 10, 0.5, 0.8), amp: E(3, 1, 1, 5) }),
  ], X([0.3, 0.2, 0.7], [0.3, 0.8, 0.6], [0.6, 0.95, 0.5])),
  P('FX', 'Ping Pong Drops', [
    A({ wave: SIN, unison: 1, spread: 0, transpose: 12, cutoff: 8000, envAmt: 0, amp: E(0.002, 0.12, 0, 0.1) }),
    F(1, [O(1, 0.7, 0.002, 0.1, 0, 0.1), O(3.5, 0.6, 0.002, 0.05, 0, 0.05)], { transpose: 12, level: 0.5, detune: 0, feedback: 0, amp: E(0.002, 0.3, 1, 0.1) }),
  ], X([0, 0.6, 0.5], [0.6, 0.19, 0.75], [0.3, 0.7, 0.35])),
  P('FX', 'Noise Sweep', [A({ osc: 0, unison: 1, noise: 1, cutoff: 200, res: 0.6, envAmt: 0.9, keyTrack: 0, fenv: E(3, 3, 0, 3), amp: E(0.05, 1, 1, 3), lfo: L(0.3, 0, 0, 0.8) })], X([0, 0.6, 0.5], [0.3, 0.4, 0.5], [0.4, 0.85, 0.4])),
  P('FX', 'Robot Talk', [
    A({ wave: PUL, pw: 0.3, unison: 1, spread: 0, filterType: BP, cutoff: 900, res: 0.85, envAmt: 0, lfo: L(4.3, 0, 0.5, 0), amp: E(0.01, 0.2, 0.9, 0.15) }),
    A({ unison: 1, spread: 0, filterType: BP, cutoff: 2300, res: 0.85, envAmt: 0, level: 0.5, lfo: L(2.9, 0, 0.3, 0), amp: E(0.01, 0.2, 0.9, 0.15) }),
  ], X([0, 0.6, 0.5], [0.15, 0.3, 0.3], [0.2, 0.6, 0.4])),

  // ------------------------------------------------------------ mono
  // Kept at the end: MIDI program changes and Audio Unit presets count positions in this list.
  P('Bass', 'Glide Bass', [A({ unison: 1, spread: 0, sub: 0.5, cutoff: 320, res: 0.3, envAmt: 0.45, fenv: E(0.002, 0.3, 0.2, 0.15), amp: E(0.003, 0.3, 0.85, 0.1) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.05, 0.4, 0.5]), 0.8, M('portamento', 0.09)),
  P('Bass', 'Acid Slide', [A({ unison: 1, spread: 0, cutoff: 240, res: 0.82, envAmt: 0.5, keyTrack: 0.3, fenv: E(0.002, 0.25, 0.08, 0.12), amp: E(0.002, 0.3, 0.75, 0.08) })], X([0, 0.6, 0.5], [0.18, 0.25, 0.35], [0.08, 0.4, 0.5]), 0.8, M('portamento', 0.06)),
  P('Bass', '808 Slide', [A({ wave: SIN, unison: 1, spread: 0, cutoff: 1800, res: 0, envAmt: 0.1, level: 0.95, fenv: E(0.002, 0.06, 0, 0.1), amp: E(0.002, 2.2, 0.15, 0.25) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0, 0.5, 0.4]), 0.85, M('portamento', 0.14)),
  P('Bass', 'Fretted Gliss Bass', [A({ wave: PUL, pw: 0.35, unison: 1, spread: 0, sub: 0.3, cutoff: 380, res: 0.25, envAmt: 0.45, fenv: E(0.002, 0.35, 0.15, 0.15), amp: E(0.002, 0.6, 0.7, 0.12) })], X([0, 0.6, 0.5], [0, 0.3, 0.3], [0.08, 0.4, 0.5]), 0.8, M('glissando', 0.22)),
  P('Lead', 'Porta Lead', [
    A({ unison: 2, detune: 9, spread: 0.2, cutoff: 1700, res: 0.35, envAmt: 0.4, fenv: E(0.003, 0.4, 0.35, 0.2), amp: E(0.003, 0.3, 0.85, 0.15), lfo: L(5.5, 5) }),
    A({ wave: PUL, unison: 1, spread: 0, transpose: -12, level: 0.5, cutoff: 1400, res: 0.2, envAmt: 0.3, amp: E(0.003, 0.3, 0.85, 0.15) }),
  ], X([0, 0.6, 0.5], [0.2, 0.33, 0.35], [0.12, 0.5, 0.4]), 0.8, M('portamento', 0.1, false)),
  P('Lead', 'West Coast Whine', [A({ unison: 1, spread: 0, transpose: 12, cutoff: 1500, res: 0.3, envAmt: 0, keyTrack: 0.8, amp: E(0.01, 0.2, 0.95, 0.15), lfo: L(5.2, 7) })], X([0.1, 0.5, 0.4], [0.15, 0.36, 0.3], [0.2, 0.55, 0.4]), 0.75, M('portamento', 0.16)),
  P('Lead', 'Theremin', [A({ wave: SIN, unison: 1, spread: 0, noise: 0.01, cutoff: 5000, res: 0, envAmt: 0, amp: E(0.12, 0.2, 1, 0.35), lfo: L(5.8, 22) })], X([0, 0.6, 0.5], [0.12, 0.4, 0.3], [0.4, 0.75, 0.35]), 0.8, M('portamento', 0.32, false)),
  P('Lead', 'Glissando Lead', [A({ wave: PUL, unison: 2, detune: 7, spread: 0.3, cutoff: 2800, res: 0.25, envAmt: 0.2, amp: E(0.003, 0.3, 0.9, 0.15) })], X([0.15, 0.5, 0.4], [0.2, 0.3, 0.35], [0.18, 0.5, 0.4]), 0.8, M('glissando', 0.3, false)),
  P('Lead', 'Arcade Run', [A({ wave: PUL, pw: 0.25, unison: 1, spread: 0, transpose: 12, cutoff: 9000, res: 0, envAmt: 0, amp: E(0.002, 0.1, 0.85, 0.06) })], X([0, 0.6, 0.5], [0.22, 0.18, 0.4], [0.06, 0.4, 0.5]), 0.7, M('glissando', 0.16, false)),
  P('FX', 'Slow Diver', [A({ unison: 5, detune: 22, spread: 0.9, cutoff: 1600, res: 0.35, envAmt: 0.2, amp: E(0.05, 0.5, 0.95, 1.2), lfo: L(0.3, 0, 0.15, 0) })], X([0.25, 0.3, 0.6], [0.3, 0.45, 0.5], [0.4, 0.85, 0.35]), 0.8, M('portamento', 0.9, false)),
]

export const CATEGORIES = [...new Set(FACTORY.map((p) => p.category ?? 'Other'))]

/** What a patch is made of. Mono patches get their own group whatever they are built from. */
const PATCH_TYPES = ['Analog', 'Mono', 'FM', 'Sample', 'Hybrid'] as const
function patchType(p: Patch): (typeof PATCH_TYPES)[number] {
  if (p.play.mono) return 'Mono'
  const types = new Set(p.layers.map((l) => l.type))
  if (types.size !== 1) return 'Hybrid'
  return types.has('analog') ? 'Analog' : types.has('fm') ? 'FM' : 'Sample'
}

/** The factory bank as the patch menu shows it: by type, then category. Items are indices into FACTORY. */
export const FACTORY_GROUPS: { label: string; items: number[] }[] = PATCH_TYPES.flatMap((type) =>
  CATEGORIES.map((cat) => ({
    label: `Factory · ${type} · ${cat}`,
    items: FACTORY.flatMap((p, i) => (p.category === cat && patchType(p) === type ? [i] : [])),
  })),
).filter((g) => g.items.length > 0)

/** The User set for the patch menu, by type. Items are indices into the list. */
export const userGroups = (list: Patch[]): { label: string; items: number[] }[] =>
  PATCH_TYPES.map((type) => ({ label: `User · ${type}`, items: list.flatMap((p, i) => (patchType(p) === type ? [i] : [])) })).filter((g) => g.items.length > 0)

// ---------------------------------------------------------------- performances
// A performance groups factory patches into parts. Parts whose key zones overlap are
// layered; a split is two parts whose zones meet at the split point.

const C4 = 60
const part = (name: string, over: Partial<Omit<Part, 'patch'>> = {}): Part => {
  const patch = FACTORY.find((p) => p.name === name)
  if (!patch) throw new Error(`no factory patch called ${name}`)
  return newPart(structuredClone(patch), over)
}
const PF = (name: string, parts: Part[]): Performance => ({ name, category: 'Factory', master: 1, parts })

export const FACTORY_PERFORMANCES: Performance[] = [
  PF('Piano & Strings', [part('Piano Bell', { level: 0.85 }), part('String Ensemble', { level: 0.55 })]),
  PF('Bass / Piano Split', [part('FM Solid', { hi: C4 - 1 }), part('Wavetable Grand', { lo: C4 })]),
  PF('Bass / Keys & Pad', [part('Mini Bass', { hi: C4 - 1, level: 0.85 }), part('DX E-Piano', { lo: C4 }), part('Warm Pad', { lo: C4, level: 0.5 })]),
  PF('Bell Choir Stack', [part('Crystal Grand', { pan: -0.25 }), part('Choir Heaven', { level: 0.55 }), part('Glockenspiel', { level: 0.45, pan: 0.25, transpose: -12 })]),
  PF('Strings / Lead Split', [part('Analog Strings', { hi: C4 + 4, level: 0.7 }), part('Saw Lead', { lo: C4 + 5 })]),
]
