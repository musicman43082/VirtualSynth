// Main-thread wrapper around the audio worklet.

import workletUrl from './processor.ts?worker&url'
import { noteName, processTake, RecordingError } from './recording'
import { applyEdit, type SampleEdit } from './sampleEdit'
import { makeBuiltins, type SampleData } from './samples'
import { deleteStoredSample, loadStoredSamples, storeSample } from './sampleStore'
import type { EngineMsg, Performance } from './types'

export const MAX_RECORD_SECONDS = 12

export interface SampleInfo {
  id: string
  name: string
  builtin: boolean
  /** Goes up each time the audio or root note changes, so views know to redraw. */
  rev: number
  canUndo: boolean
}

/** Undo history kept per sample, in bytes of audio. */
const UNDO_BYTES = 96 * 1024 * 1024

interface Recording {
  stream: MediaStream
  source: MediaStreamAudioSourceNode
  node: AudioWorkletNode
  sink: GainNode
  chunks: Float32Array[]
  length: number
  done: Promise<void>
}

export type EngineState = 'off' | 'starting' | 'on' | 'error'

export class SynthEngine {
  ctx: AudioContext | null = null
  analyserL: AnalyserNode | null = null
  analyserR: AnalyserNode | null = null
  samples = new Map<string, SampleData>()
  /** Snapshot of the sample list for the UI; replaced (never mutated) when samples change. */
  sampleList: SampleInfo[] = []
  state: EngineState = 'off'
  error = ''

  private node: AudioWorkletNode | null = null
  private starting: Promise<void> | null = null
  private perf: Performance | null = null
  private rec: Recording | null = null
  private tap: ChannelSplitterNode | null = null
  private revs = new Map<string, number>()
  private undo = new Map<string, Float32Array[][]>()
  private storeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private previewSrc: AudioBufferSourceNode | null = null
  /** Id of the sample being previewed, or null. */
  previewId: string | null = null
  private queue: EngineMsg[] = []
  private listeners = new Set<() => void>()

  constructor() {
    for (const s of makeBuiltins()) this.samples.set(s.id, s)
    this.refreshSamples()
    // The user's own samples come back from IndexedDB a moment after start-up.
    if (typeof indexedDB !== 'undefined') {
      loadStoredSamples().then(
        (list) => {
          for (const s of list) {
            if (this.samples.has(s.id)) continue
            this.samples.set(s.id, s)
            this.sendSample(s)
          }
          if (list.length) this.refreshSamples()
        },
        () => {
          // storage unavailable: samples just won't persist
        },
      )
    }
  }

  private refreshSamples() {
    this.sampleList = [...this.samples.values()].map((s) => ({
      id: s.id,
      name: s.name,
      builtin: s.builtin,
      rev: this.revs.get(s.id) ?? 0,
      canUndo: (this.undo.get(s.id)?.length ?? 0) > 0,
    }))
    this.listeners.forEach((fn) => fn())
  }

  private addSample(s: SampleData) {
    this.samples.set(s.id, s)
    this.sendSample(s)
    this.refreshSamples()
    storeSample(s).catch(() => {
      // storage full or unavailable: the sample still works until the page is reloaded
    })
  }

  /** Forget one of the user's samples. Layers that still point at it fall silent. */
  removeSample(id: string) {
    const s = this.samples.get(id)
    if (!s || s.builtin) return
    if (this.previewId === id) this.stopPreview()
    clearTimeout(this.storeTimers.get(id))
    this.storeTimers.delete(id)
    this.undo.delete(id)
    this.samples.delete(id)
    this.node?.port.postMessage({ type: 'sampleDrop', id })
    this.refreshSamples()
    deleteStoredSample(id).catch(() => {})
  }

  /** Save a changed sample shortly, so dragging a control doesn't rewrite the audio on every step. */
  private storeSoon(id: string) {
    clearTimeout(this.storeTimers.get(id))
    this.storeTimers.set(
      id,
      setTimeout(() => {
        this.storeTimers.delete(id)
        const s = this.samples.get(id)
        if (s && !s.builtin) storeSample(s).catch(() => {})
      }, 400),
    )
  }

  private bump(id: string) {
    this.revs.set(id, (this.revs.get(id) ?? 0) + 1)
  }

  /** An editable copy of any sample (the built-in ones can't be changed directly). */
  copySample(id: string): SampleData | null {
    const s = this.samples.get(id)
    if (!s) return null
    const names = new Set([...this.samples.values()].map((x) => x.name))
    let name = `${s.name} copy`
    for (let i = 2; names.has(name); i++) name = `${s.name} copy ${i}`
    const copy: SampleData = { ...s, id: `user-${Date.now().toString(36)}`, name, channels: s.channels.map((c) => c.slice()), builtin: false }
    this.addSample(copy)
    return copy
  }

  /** Apply an edit to one of the user's samples. Throws SampleEditError if it can't be done. */
  editSample(id: string, edit: SampleEdit) {
    const s = this.samples.get(id)
    if (!s || s.builtin) return
    const next = applyEdit(s.channels, edit)
    const size = s.channels.length * s.channels[0].byteLength
    const stack = this.undo.get(id) ?? []
    stack.push(s.channels)
    while (stack.length && stack.length * size > UNDO_BYTES) stack.shift()
    this.undo.set(id, stack)
    this.replaceAudio(s, next)
  }

  undoSample(id: string) {
    const s = this.samples.get(id)
    const prev = this.undo.get(id)?.pop()
    if (s && prev) this.replaceAudio(s, prev)
  }

  private replaceAudio(s: SampleData, channels: Float32Array[]) {
    if (this.previewId === s.id) this.stopPreview()
    s.channels = channels
    this.bump(s.id)
    this.sendSample(s)
    this.refreshSamples()
    this.storeSoon(s.id)
  }

  renameSample(id: string, name: string) {
    const s = this.samples.get(id)
    if (!s || s.builtin) return
    s.name = name
    this.refreshSamples()
    this.storeSoon(id)
  }

  /** Set the note the sample sounds at when played at its own rate. */
  setSampleRoot(id: string, root: number) {
    const s = this.samples.get(id)
    if (!s || s.builtin) return
    s.root = root
    this.bump(id)
    this.node?.port.postMessage({ type: 'sampleRoot', id, root })
    this.refreshSamples()
    this.storeSoon(id)
  }

  /** Play a sample on its own, dry, at its original pitch. from/to are fractions of its length. */
  async preview(id: string, from = 0, to = 1) {
    this.stopPreview()
    const s = this.samples.get(id)
    if (!s) return
    this.previewId = id
    this.listeners.forEach((fn) => fn())
    await this.start()
    const ctx = this.ctx
    // Stopped or replaced while audio was starting.
    if (!ctx || this.previewId !== id || this.previewSrc) return
    const len = s.channels[0].length
    const a = Math.max(0, Math.min(len - 1, Math.floor(Math.min(from, to) * len)))
    const b = Math.max(a + 1, Math.min(len, Math.ceil(Math.max(from, to) * len)))
    let src: AudioBufferSourceNode
    try {
      const buf = ctx.createBuffer(s.channels.length, b - a, s.sr)
      s.channels.forEach((c, i) => buf.getChannelData(i).set(c.subarray(a, b)))
      src = ctx.createBufferSource()
      src.buffer = buf
    } catch {
      this.previewId = null
      this.listeners.forEach((fn) => fn())
      return
    }
    const gain = ctx.createGain()
    gain.gain.value = 0.8
    src.connect(gain)
    gain.connect(ctx.destination)
    if (this.tap) gain.connect(this.tap)
    // A single-cycle wave is over in a few milliseconds: loop it so there is something to hear.
    const short = (b - a) / s.sr < 0.25
    src.loop = short
    src.onended = () => {
      gain.disconnect()
      if (this.previewSrc === src) {
        this.previewSrc = null
        this.previewId = null
        this.listeners.forEach((fn) => fn())
      }
    }
    this.previewSrc = src
    src.start()
    if (short) src.stop(ctx.currentTime + 1)
  }

  stopPreview() {
    const src = this.previewSrc
    this.previewSrc = null
    if (src) {
      src.onended = null
      try {
        src.stop()
      } catch {
        // already stopped
      }
      src.disconnect()
    }
    if (this.previewId !== null) {
      this.previewId = null
      this.listeners.forEach((fn) => fn())
    }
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
    this.tap = splitter

    this.ctx = ctx
    this.node = node
    for (const s of this.samples.values()) this.sendSample(s)
    if (this.perf) node.port.postMessage({ type: 'perf', perf: this.perf })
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

  setPerformance(perf: Performance) {
    this.perf = perf
    this.node?.port.postMessage({ type: 'perf', perf })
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
    this.addSample(sample)
    return sample
  }

  get recording() {
    return this.rec !== null
  }

  /**
   * Start capturing the microphone. Resolves once audio is flowing; rejects if the
   * browser or the user refuses access. onLevel gets the peak of each chunk and the
   * seconds captured so far.
   */
  async startRecording(onLevel?: (peak: number, seconds: number) => void): Promise<void> {
    if (this.rec) throw new RecordingError('Already recording.')
    if (!navigator.mediaDevices?.getUserMedia) throw new RecordingError('This browser has no microphone access.')
    await this.start()
    const ctx = this.ctx
    if (!ctx) throw new RecordingError(this.error || 'Audio is not running.')
    let stream: MediaStream
    try {
      // The voice-call processing would gate, duck and filter an instrument or a sung note.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })
    } catch (e) {
      const name = e instanceof DOMException ? e.name : ''
      throw new RecordingError(
        name === 'NotAllowedError' ? 'Microphone access was blocked. Allow it for this page in the browser, then try again.'
        : name === 'NotFoundError' ? 'No microphone was found.'
        : `The microphone could not be opened${e instanceof Error ? ` (${e.message})` : ''}.`,
      )
    }
    if (this.rec) {
      stream.getTracks().forEach((t) => t.stop())
      throw new RecordingError('Already recording.')
    }
    const source = ctx.createMediaStreamSource(stream)
    const node = new AudioWorkletNode(ctx, 'virtsyn-rec', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' })
    // A silent path to the output keeps the recorder node running without monitoring the mic.
    const sink = ctx.createGain()
    sink.gain.value = 0
    source.connect(node)
    node.connect(sink)
    sink.connect(ctx.destination)

    let finish = () => {}
    const done = new Promise<void>((r) => (finish = r))
    const rec: Recording = { stream, source, node, sink, chunks: [], length: 0, done }
    node.port.onmessage = (e: MessageEvent<{ chunk: Float32Array; done: boolean }>) => {
      const { chunk } = e.data
      if (chunk.length) {
        rec.chunks.push(chunk)
        rec.length += chunk.length
        let peak = 0
        for (let i = 0; i < chunk.length; i++) peak = Math.max(peak, Math.abs(chunk[i]))
        onLevel?.(peak, rec.length / ctx.sampleRate)
      }
      if (e.data.done) finish()
    }
    this.rec = rec
  }

  private async endRecording(): Promise<{ data: Float32Array; sr: number } | null> {
    const rec = this.rec
    if (!rec || !this.ctx) return null
    this.rec = null
    rec.node.port.postMessage('stop')
    // The recorder answers with its last partial chunk; don't wait forever if audio has stalled.
    await Promise.race([rec.done, new Promise((r) => setTimeout(r, 500))])
    rec.stream.getTracks().forEach((t) => t.stop())
    rec.source.disconnect()
    rec.node.disconnect()
    rec.sink.disconnect()
    const data = new Float32Array(rec.length)
    let o = 0
    for (const c of rec.chunks) {
      data.set(c, o)
      o += c.length
    }
    return { data, sr: this.ctx.sampleRate }
  }

  /** Stop and throw the take away. */
  cancelRecording() {
    void this.endRecording()
  }

  /**
   * Stop recording and turn the take into a sample: silence trimmed, level normalised,
   * and its root note set from the detected pitch so it plays in tune.
   */
  async stopRecording(): Promise<{ sample: SampleData; seconds: number; pitch: string | null }> {
    const raw = await this.endRecording()
    if (!raw) throw new RecordingError('Nothing was being recorded.')
    const take = processTake(raw.data, raw.sr)
    const now = new Date()
    const sample: SampleData = {
      id: `mic-${Date.now().toString(36)}`,
      name: `Mic ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
      channels: [take.data],
      sr: raw.sr,
      root: take.root ?? 60,
      loop: false,
      builtin: false,
    }
    this.addSample(sample)
    return { sample, seconds: take.data.length / raw.sr, pitch: take.root === null ? null : noteName(take.root) }
  }
}

export const engine = new SynthEngine()
