// Turns a raw microphone take into a playable sample: trims the silence around it,
// removes DC, normalises, and works out its pitch so it plays in tune across the keyboard.

const hzToNote = (f: number) => 69 + 12 * Math.log2(f / 440)
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']

export const noteName = (n: number) => `${NOTE_NAMES[((Math.round(n) % 12) + 12) % 12]}${Math.floor(Math.round(n) / 12) - 1}`

export interface Take {
  data: Float32Array
  /** MIDI note the take sounds at (fractional), or null if no clear pitch was found. */
  root: number | null
}

export class RecordingError extends Error {}

/**
 * Fundamental frequency by normalised autocorrelation (McLeod's NSDF): the first strong
 * peak after the zero-lag lobe. Returns null for noise, speech-like or silent material.
 */
export function detectPitch(x: Float32Array, sr: number): number | null {
  const minLag = Math.floor(sr / 1500)
  const maxLag = Math.min(Math.floor(sr / 55), Math.floor(x.length / 2))
  if (maxLag <= minLag + 2) return null
  const W = Math.min(x.length - maxLag, 4096)
  if (W < 256) return null

  const nsdf = new Float32Array(maxLag + 1)
  for (let lag = minLag - 1; lag <= maxLag; lag++) {
    let ac = 0
    let m = 0
    for (let i = 0; i < W; i++) {
      const a = x[i]
      const b = x[i + lag]
      ac += a * b
      m += a * a + b * b
    }
    nsdf[lag] = m > 0 ? (2 * ac) / m : 0
  }

  // Skip the zero-lag lobe, then collect the highest point of each positive lobe.
  let lag = minLag
  while (lag < maxLag && nsdf[lag] > 0) lag++
  const peaks: number[] = []
  let best = 0
  while (lag < maxLag) {
    while (lag < maxLag && nsdf[lag] <= 0) lag++
    let top = lag
    while (lag < maxLag && nsdf[lag] > 0) {
      if (nsdf[lag] > nsdf[top]) top = lag
      lag++
    }
    if (top > minLag && top < maxLag && nsdf[top] > 0) {
      peaks.push(top)
      best = Math.max(best, nsdf[top])
    }
  }
  if (best < 0.75) return null
  const pick = peaks.find((p) => nsdf[p] >= best * 0.9)
  if (pick === undefined) return null

  // Parabolic interpolation around the peak for sub-sample accuracy.
  const a = nsdf[pick - 1]
  const b = nsdf[pick]
  const c = nsdf[pick + 1]
  const denom = a - 2 * b + c
  const shift = denom < 0 ? (0.5 * (a - c)) / denom : 0
  return sr / (pick + shift)
}

/** Clean up a mono take. Throws RecordingError if there is nothing usable in it. */
export function processTake(raw: Float32Array, sr: number): Take {
  let mean = 0
  for (let i = 0; i < raw.length; i++) mean += raw[i]
  mean /= raw.length || 1
  let peak = 0
  for (let i = 0; i < raw.length; i++) peak = Math.max(peak, Math.abs(raw[i] - mean))
  if (peak < 0.004) throw new RecordingError('The recording was silent. Check the microphone and its input level.')

  // Trim to the part that rises above the noise floor, keeping a little air on both sides.
  const thr = Math.max(peak * 0.03, 0.002)
  let first = 0
  while (first < raw.length && Math.abs(raw[first] - mean) < thr) first++
  let last = raw.length - 1
  while (last > first && Math.abs(raw[last] - mean) < thr) last--
  first = Math.max(0, first - Math.floor(sr * 0.004))
  last = Math.min(raw.length - 1, last + Math.floor(sr * 0.08))
  const n = last - first + 1
  if (n < sr * 0.05) throw new RecordingError('The recording was too short to use.')

  const data = new Float32Array(n)
  const gain = 0.9 / peak
  for (let i = 0; i < n; i++) data[i] = (raw[first + i] - mean) * gain
  const fadeIn = Math.min(n >> 1, Math.floor(sr * 0.002))
  const fadeOut = Math.min(n >> 1, Math.floor(sr * 0.015))
  for (let i = 0; i < fadeIn; i++) data[i] *= i / fadeIn
  for (let i = 0; i < fadeOut; i++) data[n - 1 - i] *= i / fadeOut

  // Read the pitch a little after the loudest point, past the attack transient.
  let at = 0
  for (let i = 0; i < n; i++) if (Math.abs(data[i]) > Math.abs(data[at])) at = i
  const win = Math.floor(sr * 0.14)
  const start = Math.max(0, Math.min(at + Math.floor(sr * 0.03), n - win))
  const hz = detectPitch(data.subarray(start, start + win), sr)
  return { data, root: hz ? hzToNote(hz) : null }
}
