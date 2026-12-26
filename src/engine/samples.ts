// Built-in "digital" samples, synthesised at load so the app ships no audio files.
// All are stereo except the 8-bit wave.

export interface SampleData {
  id: string
  name: string
  channels: Float32Array[] // 1 (mono) or 2 (stereo)
  sr: number
  root: number // MIDI note the sample sounds at when played at its own rate (may be fractional)
  loop: boolean // sensible default for the layer's loop switch
  builtin: boolean
}

const TAU = Math.PI * 2
const hzToNote = (f: number) => 69 + 12 * Math.log2(f / 440)

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normalize(chs: Float32Array[], peak = 0.9) {
  let max = 0
  for (const c of chs) for (let i = 0; i < c.length; i++) max = Math.max(max, Math.abs(c[i]))
  if (max > 0) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= peak / max
}

function fadeOut(chs: Float32Array[], samples: number) {
  for (const c of chs) {
    const n = c.length
    for (let i = 0; i < samples; i++) c[n - 1 - i] *= i / samples
  }
}

/**
 * Seamlessly looping pad: every partial sits on an exact FFT bin of the buffer,
 * smeared over neighbouring bins with random phases. Left and right get
 * independent phases, which gives a wide, slowly shifting stereo image.
 */
function pad(id: string, name: string, seed: number, amp: (h: number, f: number) => number): SampleData {
  const N = 32768
  const sr = 44100
  const k0 = 82 // fundamental bin → ~110.4 Hz
  const f0 = (k0 * sr) / N
  const rand = rng(seed)
  const smear = [0.25, 0.6, 1, 0.6, 0.25]
  const channels = [new Float32Array(N), new Float32Array(N)]
  for (const buf of channels) {
    for (let h = 1; h * f0 < 10000; h++) {
      const a = amp(h, h * f0)
      if (a < 0.002) continue
      for (let dk = -2; dk <= 2; dk++) {
        const w = (TAU * (k0 * h + dk)) / N
        const cw = Math.cos(w)
        const sw = Math.sin(w)
        const ph = rand() * TAU
        let c = Math.cos(ph) * a * smear[dk + 2]
        let s = Math.sin(ph) * a * smear[dk + 2]
        for (let i = 0; i < N; i++) {
          buf[i] += s
          const nc = c * cw - s * sw
          s = s * cw + c * sw
          c = nc
        }
      }
    }
  }
  normalize(channels)
  return { id, name, channels, sr, root: hzToNote(f0), loop: true, builtin: true }
}

function choir(): SampleData {
  const formants = [
    [600, 90, 1],
    [1040, 110, 0.45],
    [2250, 160, 0.35],
    [2750, 200, 0.2],
  ]
  return pad('choir', 'Choir Pad', 11, (h, f) => {
    let g = 0.01
    for (const [fc, bw, gain] of formants) g += gain * Math.exp(-(((f - fc) / bw) ** 2))
    return g / Math.sqrt(h)
  })
}

function glass(): SampleData {
  return pad('glass', 'Glass Pad', 29, (h, f) => {
    const odd = h % 2 === 1 ? 1 : 0.2
    return (odd / Math.pow(h, 1.1)) * (1 + 2.5 * Math.exp(-(((f - 3200) / 1300) ** 2)))
  })
}

function bell(): SampleData {
  const sr = 44100
  const n = Math.floor(sr * 3.2)
  const f0 = 440
  const ratios = [0.5, 1, 1.183, 1.506, 2, 2.514, 2.662, 3.011, 4.166, 5.433, 6.796]
  const rand = rng(7)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  ratios.forEach((ratio, idx) => {
    const w = (TAU * f0 * ratio) / sr
    const decay = Math.exp(-1 / ((2.6 / Math.pow(ratio, 0.9)) * sr * 0.3))
    const a = 1 / Math.pow(idx + 1, 0.6)
    const pan = idx < 2 ? 0 : rand() * 1.6 - 0.8
    const gl = Math.cos(((pan + 1) * Math.PI) / 4)
    const gr = Math.sin(((pan + 1) * Math.PI) / 4)
    const ph = rand() * TAU
    let e = a
    for (let i = 0; i < n; i++) {
      const x = Math.sin(w * i + ph) * e * Math.min(1, i / 40)
      L[i] += x * gl
      R[i] += x * gr
      e *= decay
    }
  })
  const channels = [L, R]
  normalize(channels)
  fadeOut(channels, 2000)
  return { id: 'bell', name: 'Digital Bell', channels, sr, root: 69, loop: false, builtin: true }
}

function pluck(): SampleData {
  // Karplus-Strong string, one independently excited string per channel.
  const sr = 44100
  const n = Math.floor(sr * 2.5)
  const period = 200
  const channels = [3, 5].map((seed) => {
    const rand = rng(seed)
    const line = new Float32Array(period)
    let lp = 0
    for (let i = 0; i < period; i++) {
      lp += (rand() * 2 - 1 - lp) * 0.5
      line[i] = lp
    }
    const out = new Float32Array(n)
    let idx = 0
    for (let i = 0; i < n; i++) {
      const next = idx + 1 === period ? 0 : idx + 1
      const y = line[idx]
      line[idx] = (y + line[next]) * 0.5 * 0.997
      out[i] = y
      idx = next
    }
    return out
  })
  normalize(channels)
  fadeOut(channels, 2000)
  return { id: 'pluck', name: 'Plucked String', channels, sr, root: hzToNote(sr / (period + 0.5)), loop: false, builtin: true }
}

function eightBit(): SampleData {
  // One 256-sample cycle quantised to 16 levels; sr is declared so it sounds at middle C.
  const N = 256
  const buf = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const t = i / N
    const x = (2 * t - 1) * 0.55 + (t < 0.25 ? 0.45 : -0.45)
    buf[i] = (Math.round(x * 7.5) / 7.5) * 0.8
  }
  return { id: '8bit', name: '8-Bit Wave', channels: [buf], sr: 261.6256 * N, root: 60, loop: true, builtin: true }
}

export function makeBuiltins(): SampleData[] {
  return [choir(), glass(), bell(), pluck(), eightBit()]
}
