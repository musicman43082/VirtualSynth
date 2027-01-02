// The arpeggiator's sequencer: which notes to play and when. Runs in the audio worklet, one per
// part. It only decides; the processor supplies play and stop.

import { ARP_BEATS, type ArpMode, type ArpParams } from './types'

interface ArpKey {
  key: number
  vel: number
  down: boolean // false: kept going by latch or the sustain pedal
}

/** Outside in: lowest, highest, second lowest, second highest … */
const converge = (i: number, n: number) => (i % 2 === 0 ? i / 2 : n - 1 - (i - 1) / 2)

/** There and back over n steps. Without `repeat` the end notes play once per pass, not twice. */
function bounce(t: number, n: number, repeat: boolean): number {
  const period = repeat ? 2 * n : Math.max(1, 2 * n - 2)
  const x = t % period
  return x < n ? x : (repeat ? period - 1 : period) - x
}

export class Arp {
  private keys: ArpKey[] = [] // in the order they were pressed
  private sounding: number[] = []
  private order: number[] = [] // the current shuffle
  private step = 0
  private pos = 0 // where the random walk is
  private wait = 0 // samples to the next step
  private gate = 0 // samples until the current notes end
  private running = false

  press(key: number, vel: number, latch: boolean) {
    // With latch, the first key after letting go of everything starts a new pattern.
    if (latch && !this.keys.some((k) => k.down)) {
      this.keys = []
      this.running = false
    }
    const k = this.keys.find((x) => x.key === key)
    if (k) {
      k.vel = vel
      k.down = true
    } else this.keys.push({ key, vel, down: true })
  }

  release(key: number) {
    for (const k of this.keys) if (k.key === key) k.down = false
  }

  clear() {
    this.keys = []
    this.silence()
  }

  /** Forget what is sounding (the caller has stopped it) and start from the top next time. */
  silence() {
    this.sounding = []
    this.running = false
  }

  /** Move on by one block of n samples. `hold` keeps released keys in the pattern. */
  advance(n: number, p: ArpParams, hold: boolean, sr: number, play: (key: number, vel: number) => void, stop: (key: number) => void) {
    if (!p.on || !hold) this.keys = this.keys.filter((k) => k.down)
    if (!p.on) return
    if (!this.keys.length) {
      for (const k of this.sounding) stop(k)
      this.silence()
      return
    }
    if (!this.running) {
      this.running = true
      this.step = 0
      this.pos = 0
      this.wait = 0
    }
    if (p.gate < 1 && this.sounding.length && this.gate < n / 2) {
      for (const k of this.sounding) stop(k)
      this.sounding = []
    }
    // Steps land on the nearest block; the remainder carries over, so the tempo never drifts.
    if (this.wait < n / 2) {
      const pair = this.step % 2 === 0 ? p.swing : 1 - p.swing
      const length = (60 / p.bpm) * ARP_BEATS[p.rate] * 2 * pair * sr
      const next = this.pick(p)
      // At full gate the old notes end just after the new ones start, so a legato patch ties them.
      const again = (k: number) => next.some((x) => x.key === k)
      const before = this.sounding
      for (const k of before) if (again(k)) stop(k)
      for (const x of next) play(x.key, x.vel)
      for (const k of before) if (!again(k)) stop(k)
      this.sounding = next.map((x) => x.key)
      this.wait += length
      this.gate = this.wait - length * (1 - p.gate)
      this.step++
    }
    this.wait -= n
    this.gate -= n
  }

  private pick(p: ArpParams): { key: number; vel: number }[] {
    const keys = p.mode === 'played' ? this.keys : [...this.keys].sort((a, b) => a.key - b.key)
    const at = (i: number, octave: number) => {
      let key = keys[i].key + 12 * octave
      while (key > 127) key -= 12
      return { key, vel: keys[i].vel }
    }
    if (p.mode === 'chord') {
      const list = keys.map((_, i) => at(i, this.step % p.octaves))
      return list.filter((x, i) => list.findIndex((y) => y.key === x.key) === i)
    }
    const i = this.index(p.mode, this.step, keys.length * p.octaves)
    return [at(i % keys.length, Math.floor(i / keys.length))]
  }

  /** Which of the n notes (the held keys, repeated up the octaves) step t plays. */
  private index(mode: ArpMode, t: number, n: number): number {
    if (n === 1) return 0
    switch (mode) {
      case 'down':
        return n - 1 - (t % n)
      case 'upDown':
        return bounce(t, n, false)
      case 'downUp':
        return n - 1 - bounce(t, n, false)
      case 'upDownRepeat':
        return bounce(t, n, true)
      case 'downUpRepeat':
        return n - 1 - bounce(t, n, true)
      case 'converge':
        return converge(t % n, n)
      case 'diverge':
        return converge(n - 1 - (t % n), n)
      case 'conDiverge':
        return converge(bounce(t, n, false), n)
      case 'pinkyUp':
        return t % 2 === 0 ? (t / 2) % (n - 1) : n - 1
      case 'thumbUp':
        return t % 2 === 0 ? 0 : 1 + (((t - 1) / 2) % (n - 1))
      case 'random':
        return Math.floor(Math.random() * n)
      case 'shuffle':
        if (t % n === 0 || this.order.length !== n) {
          this.order = Array.from({ length: n }, (_, i) => i)
          for (let i = n - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1))
            ;[this.order[i], this.order[j]] = [this.order[j], this.order[i]]
          }
        }
        return this.order[t % n]
      case 'walk':
        if (t > 0) this.pos += Math.random() < 0.5 ? -1 : 1
        if (this.pos < 0) this.pos = 1
        if (this.pos >= n) this.pos = n - 2
        return this.pos
      default: // up, played
        return t % n
    }
  }
}
