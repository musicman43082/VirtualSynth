import { useEffect, useRef } from 'react'
import { engine } from '../engine/engine'

const SIZE = 72
const METER_W = 26

/** Stereo vectorscope (mid is vertical, side is horizontal) with L/R peak meters. */
export function Scope() {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current!
    const dpr = window.devicePixelRatio || 1
    const W = SIZE + METER_W
    canvas.width = W * dpr
    canvas.height = SIZE * dpr
    const g = canvas.getContext('2d')!
    g.scale(dpr, dpr)
    const css = getComputedStyle(canvas)
    const trace = css.getPropertyValue('--scope')
    const grid = css.getPropertyValue('--line')
    const hot = css.getPropertyValue('--hot')
    const bufL = new Float32Array(1024)
    const bufR = new Float32Array(1024)
    let peakL = 0
    let peakR = 0
    let raf = 0

    const draw = () => {
      raf = requestAnimationFrame(draw)
      g.clearRect(0, 0, W, SIZE)
      const c = SIZE / 2
      g.strokeStyle = grid
      g.lineWidth = 1
      g.beginPath()
      g.moveTo(c, 4)
      g.lineTo(c, SIZE - 4)
      g.moveTo(4, c)
      g.lineTo(SIZE - 4, c)
      g.stroke()

      let pl = 0
      let pr = 0
      if (engine.analyserL && engine.analyserR) {
        engine.analyserL.getFloatTimeDomainData(bufL)
        engine.analyserR.getFloatTimeDomainData(bufR)
        g.strokeStyle = trace
        g.globalAlpha = 0.75
        g.beginPath()
        for (let i = 0; i < 1024; i++) {
          const l = bufL[i]
          const r = bufR[i]
          pl = Math.max(pl, Math.abs(l))
          pr = Math.max(pr, Math.abs(r))
          const x = c + (r - l) * 0.707 * c
          const y = c - (l + r) * 0.707 * c
          if (i) g.lineTo(x, y)
          else g.moveTo(x, y)
        }
        g.stroke()
        g.globalAlpha = 1
      }
      peakL = Math.max(pl, peakL * 0.92)
      peakR = Math.max(pr, peakR * 0.92)
      ;[peakL, peakR].forEach((p, i) => {
        const x = SIZE + 6 + i * 10
        const h = Math.min(1, p) * (SIZE - 8)
        g.fillStyle = grid
        g.fillRect(x, 4, 7, SIZE - 8)
        g.fillStyle = p > 0.95 ? hot : trace
        g.fillRect(x, SIZE - 4 - h, 7, h)
      })
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <canvas
      ref={ref}
      className="scope"
      style={{ width: SIZE + METER_W, height: SIZE }}
      role="img"
      aria-label="Stereo vectorscope and left/right level meters"
    />
  )
}
