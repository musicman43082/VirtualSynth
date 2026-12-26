// Main-thread wrapper around the audio worklet.

import workletUrl from './processor.ts?worker&url'
import { makeBuiltins, type SampleData } from './samples'
import type { EngineMsg, Patch } from './types'

export type EngineState = 'off' | 'starting' | 'on' | 'error'

export class SynthEngine {
  ctx: AudioContext | null = null
  analyserL: AnalyserNode | null = null
  analyserR: AnalyserNode | null = null
  samples = new Map<string, SampleData>()
  state: EngineState = 'off'
  error = ''

  private node: AudioWorkletNode | null = null
  private starting: Promise<void> | null = null
  private patch: Patch | null = null
  private queue: EngineMsg[] = []
  private listeners = new Set<() => void>()

  constructor() {
    for (const s of makeBuiltins()) this.samples.set(s.id, s)
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  private setState(s: EngineState, error = '') {
    this.state = s
    this.error = error
    this.listeners.forEach((fn) => fn())
  }

  /**
   * Start (or resume) audio. Browsers only let sound begin from a click or key press,
   * so a call made from anywhere else (a MIDI note, say) sets everything up but stays
   * silent until the next call that does come from a user gesture.
   */
  start(): Promise<void> {
    if (this.ctx && this.ctx.state !== 'running') void this.ctx.resume()
    if (!this.starting) {
      this.setState('starting')
      this.starting = this.init().catch((e) => {
        this.starting = null
        this.setState('error', e instanceof Error ? e.message : String(e))
      })
    }
    return this.starting
  }

  private async init() {
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    await ctx.audioWorklet.addModule(workletUrl)
    const node = new AudioWorkletNode(ctx, 'virtsyn', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    })
    node.connect(ctx.destination)

    // Tap left and right separately for the meters and vectorscope.
    const splitter = ctx.createChannelSplitter(2)
    this.analyserL = ctx.createAnalyser()
    this.analyserR = ctx.createAnalyser()
    this.analyserL.fftSize = this.analyserR.fftSize = 1024
    node.connect(splitter)
    splitter.connect(this.analyserL, 0)
    splitter.connect(this.analyserR, 1)

    this.ctx = ctx
    this.node = node
    for (const s of this.samples.values()) this.sendSample(s)
    if (this.patch) node.port.postMessage({ type: 'patch', patch: this.patch })
    for (const m of this.queue) node.port.postMessage(m)
    this.queue = []
    ctx.onstatechange = () => this.setState(ctx.state === 'running' ? 'on' : 'off')
    void ctx.resume()
    this.setState(ctx.state === 'running' ? 'on' : 'off')
  }

  private post(m: EngineMsg) {
    if (this.node) this.node.port.postMessage(m)
    else if (this.queue.length < 64) this.queue.push(m)
  }

  private sendSample(s: SampleData) {
    this.node?.port.postMessage({ type: 'sample', id: s.id, channels: s.channels, sr: s.sr, root: s.root })
  }

  setPatch(patch: Patch) {
    this.patch = patch
    this.node?.port.postMessage({ type: 'patch', patch })
  }

  noteOn(note: number, vel = 0.8) {
    this.post({ type: 'noteOn', note, vel })
  }
  noteOff(note: number) {
    this.post({ type: 'noteOff', note })
  }
  sustain(on: boolean) {
    this.post({ type: 'sustain', on })
  }
  /** Pitch bend in semitones. */
  bend(semis: number) {
    this.post({ type: 'bend', semis })
  }
  /** Mod wheel, 0..1. */
  mod(value: number) {
    this.post({ type: 'mod', value })
  }
  panic() {
    this.queue = []
    this.post({ type: 'panic' })
  }

  /** Decode an audio file (kept in stereo if it has two or more channels). */
  async loadFile(file: File): Promise<SampleData> {
    await this.start()
    if (!this.ctx) throw new Error(this.error || 'Audio is not running')
    const buf = await this.ctx.decodeAudioData(await file.arrayBuffer())
    const channels: Float32Array[] = []
    for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) channels.push(buf.getChannelData(c).slice())
    const sample: SampleData = {
      id: `user-${Date.now().toString(36)}`,
      name: file.name.replace(/\.[^.]+$/, ''),
      channels,
      sr: buf.sampleRate,
      root: 60,
      loop: false,
      builtin: false,
    }
    this.samples.set(sample.id, sample)
    this.sendSample(sample)
    return sample
  }
}

export const engine = new SynthEngine()
