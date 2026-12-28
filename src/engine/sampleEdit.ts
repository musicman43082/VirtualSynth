// Destructive sample edits. Each returns new channel arrays and leaves the input untouched,
// so the caller can keep the old ones for undo.

import { detectPitch } from './recording'

export type SampleEditOp = 'trim' | 'cut' | 'fadeIn' | 'fadeOut' | 'reverse' | 'silence' | 'normalize'

export interface SampleEdit {
  op: SampleEditOp
  /** Selection as fractions of the sample length. */
  from: number
  to: number
}

/** Shortest sample the engine will play. */
const MIN_LENGTH = 16

export class SampleEditError extends Error {}

export function applyEdit(channels: Float32Array[], edit: SampleEdit): Float32Array[] {
  const len = channels[0].length
  const a = Math.max(0, Math.min(len, Math.round(Math.min(edit.from, edit.to) * len)))
  const b = Math.max(a, Math.min(len, Math.round(Math.max(edit.from, edit.to) * len)))
  const n = b - a

  switch (edit.op) {
    case 'trim':
      if (n < MIN_LENGTH) throw new SampleEditError('The selection is too short to keep.')
      return channels.map((c) => c.slice(a, b))
    case 'cut': {
      if (len - n < MIN_LENGTH) throw new SampleEditError('That would remove the whole sample. Select a smaller part.')
      // A short crossfade over the join avoids a click.
      const x = Math.min(64, a, len - b)
      return channels.map((c) => {
        const out = new Float32Array(len - n)
        out.set(c.subarray(0, a))
        out.set(c.subarray(b), a)
        for (let i = 0; i < x; i++) {
          const t = (i + 1) / (x + 1)
          out[a - x + i] = c[a - x + i] * (1 - t) + c[b - x + i] * t
        }
        return out
      })
    }
    case 'normalize': {
      let peak = 0
      for (const c of channels) for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(c[i]))
      if (peak < 1e-6) throw new SampleEditError('The sample is silent, so there is nothing to normalise.')
      const g = 0.9 / peak
      return channels.map((c) => c.map((v) => v * g))
    }
  }

  if (n < 1) throw new SampleEditError('Nothing is selected.')
  return channels.map((src) => {
    const c = src.slice()
    switch (edit.op) {
      case 'fadeIn':
        for (let i = 0; i < n; i++) c[a + i] *= i / n
        break
      case 'fadeOut':
        for (let i = 0; i < n; i++) c[a + i] *= 1 - (i + 1) / n
        break
      case 'reverse':
        c.subarray(a, b).reverse()
        break
      case 'silence':
        c.fill(0, a, b)
        break
    }
    return c
  })
}

/** MIDI note (fractional) the sample sounds at, or null if it has no clear pitch. */
export function detectRoot(channels: Float32Array[], sr: number): number | null {
  const len = channels[0].length
  const mono = new Float32Array(len)
  for (const c of channels) for (let i = 0; i < len; i++) mono[i] += c[i] / channels.length
  // Read a little after the loudest point, past the attack transient.
  let at = 0
  for (let i = 0; i < len; i++) if (Math.abs(mono[i]) > Math.abs(mono[at])) at = i
  const win = Math.min(len, Math.floor(sr * 0.14))
  const start = Math.max(0, Math.min(at + Math.floor(sr * 0.03), len - win))
  const hz = detectPitch(mono.subarray(start, start + win), sr)
  return hz ? 69 + 12 * Math.log2(hz / 440) : null
}
