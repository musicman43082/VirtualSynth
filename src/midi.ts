// Web MIDI input: notes, sustain pedal, pitch bend, mod wheel, program change.

import { useCallback, useEffect, useRef, useState } from 'react'

export type MidiStatus = 'unsupported' | 'pending' | 'denied' | 'ready'

export interface MidiHandlers {
  noteOn(note: number, vel: number): void
  noteOff(note: number): void
  sustain(on: boolean): void
  /** -1..1 */
  bend(value: number): void
  /** 0..1 */
  mod(value: number): void
  program(n: number): void
  panic(): void
}

export interface MidiInputInfo {
  id: string
  name: string
}

export function useMidi(handlers: MidiHandlers) {
  const supported = typeof navigator !== 'undefined' && !!navigator.requestMIDIAccess
  const [status, setStatus] = useState<MidiStatus>(supported ? 'pending' : 'unsupported')
  const [inputs, setInputs] = useState<MidiInputInfo[]>([])
  const [inputId, setInputId] = useState('all')
  const [channel, setChannel] = useState(0) // 0 = omni, 1..16
  const ledRef = useRef<HTMLSpanElement>(null)

  // Latest handlers and filter, read from the MIDI callback without re-binding ports.
  const live = useRef({ handlers, inputId, channel })
  live.current = { handlers, inputId, channel }
  const access = useRef<MIDIAccess | null>(null)
  const ledTimer = useRef(0)

  const onMessage = useCallback((e: MIDIMessageEvent) => {
    const d = e.data
    if (!d || d.length < 2) return
    const { handlers: h, inputId: want, channel: ch } = live.current
    const port = e.target as MIDIInput | null
    if (want !== 'all' && port?.id !== want) return
    if (d[0] >= 0xf0) return // clock, active sensing, sysex
    if (ch !== 0 && (d[0] & 0x0f) !== ch - 1) return

    const led = ledRef.current
    if (led) {
      led.classList.add('lit')
      clearTimeout(ledTimer.current)
      ledTimer.current = window.setTimeout(() => led.classList.remove('lit'), 120)
    }

    const cmd = d[0] & 0xf0
    const a = d[1]
    const b = d[2] ?? 0
    if (cmd === 0x90 && b > 0) h.noteOn(a, b / 127)
    else if (cmd === 0x80 || cmd === 0x90) h.noteOff(a)
    else if (cmd === 0xe0) h.bend(Math.max(-1, ((b << 7) | a) / 8192 - 1))
    else if (cmd === 0xc0) h.program(a)
    else if (cmd === 0xb0) {
      if (a === 1) h.mod(b / 127)
      else if (a === 64) h.sustain(b >= 64)
      else if (a === 120 || a === 123) h.panic()
    }
  }, [])

  const refresh = useCallback(() => {
    const a = access.current
    if (!a) return
    const list: MidiInputInfo[] = []
    a.inputs.forEach((input) => {
      input.onmidimessage = input.state === 'connected' ? onMessage : null
      if (input.state === 'connected') list.push({ id: input.id, name: input.name || 'MIDI input' })
    })
    setInputs(list)
    // If the chosen keyboard was unplugged, fall back to listening to everything.
    setInputId((id) => (id === 'all' || list.some((i) => i.id === id) ? id : 'all'))
  }, [onMessage])

  const connect = useCallback(() => {
    if (!supported) return
    setStatus('pending')
    navigator.requestMIDIAccess().then(
      (a) => {
        access.current = a
        a.onstatechange = refresh
        refresh()
        setStatus('ready')
      },
      () => setStatus('denied'),
    )
  }, [supported, refresh])

  useEffect(() => {
    connect()
    return () => {
      const a = access.current
      if (a) {
        a.onstatechange = null
        a.inputs.forEach((input) => (input.onmidimessage = null))
      }
      clearTimeout(ledTimer.current)
    }
  }, [connect])

  return { status, inputs, inputId, setInputId, channel, setChannel, connect, ledRef }
}
