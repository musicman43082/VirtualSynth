import { useEffect, useRef, useState } from 'react'
import { engine, MAX_RECORD_SECONDS } from '../engine/engine'
import type { SampleData } from '../engine/samples'

export interface Recorded {
  sample: SampleData
  seconds: number
  /** Name of the detected note, or null if the take had no clear pitch. */
  pitch: string | null
}

interface Props {
  label: string
  onRecorded: (r: Recorded) => void
  onError: (message: string) => void
}

/** Records the microphone into a new sample: click to start, click again (or wait for the limit) to stop. */
export function RecordButton({ label, onRecorded, onError }: Props) {
  const [phase, setPhase] = useState<'idle' | 'arming' | 'recording' | 'saving'>('idle')
  const [seconds, setSeconds] = useState(0)
  const meter = useRef<HTMLSpanElement>(null)
  const owns = useRef(false) // this button started the take that is running
  const mounted = useRef(true)
  const live = useRef({ onRecorded, onError })
  live.current = { onRecorded, onError }

  const fail = (e: unknown) => live.current.onError(e instanceof Error ? e.message : 'Recording failed.')

  const stop = async () => {
    if (!owns.current) return
    owns.current = false
    setPhase('saving')
    try {
      live.current.onRecorded(await engine.stopRecording())
    } catch (e) {
      fail(e)
    }
    if (mounted.current) setPhase('idle')
  }
  const stopRef = useRef(stop)
  stopRef.current = stop

  const start = async () => {
    setPhase('arming')
    setSeconds(0)
    try {
      await engine.startRecording((peak, s) => {
        if (meter.current) meter.current.style.width = `${Math.min(100, Math.sqrt(peak) * 100)}%`
        setSeconds(s)
        if (s >= MAX_RECORD_SECONDS) void stopRef.current()
      })
    } catch (e) {
      fail(e)
      if (mounted.current) setPhase('idle')
      return
    }
    if (!mounted.current) {
      engine.cancelRecording()
      return
    }
    owns.current = true
    setPhase('recording')
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (owns.current) engine.cancelRecording()
      owns.current = false
    }
  }, [])

  if (phase === 'recording') {
    return (
      <button type="button" className="record live" onClick={() => void stop()} aria-label={`Stop recording (${seconds.toFixed(1)} of ${MAX_RECORD_SECONDS} seconds)`}>
        <span aria-hidden="true">■</span> Stop · {seconds.toFixed(1)} s
        <span className="record-meter" aria-hidden="true">
          <span ref={meter} />
        </span>
      </button>
    )
  }
  return (
    <button type="button" className="record" disabled={phase !== 'idle'} onClick={() => void start()}>
      <span aria-hidden="true">●</span> {phase === 'arming' ? 'Waiting for microphone…' : phase === 'saving' ? 'Saving…' : label}
    </button>
  )
}
