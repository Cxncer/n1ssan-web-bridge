import { useEffect, useRef } from 'react'
import { ACC_COL, DOT_COL_LIGHT, orbDots, orbPhase, ORB_PERIOD, ORB_SPEED, sizeDotScale } from './orb'

// Pill layout mirrors the original: #ball is a 64px square canvas, label sits
// beside it in mono at ~19.5px, pill padding 9.74px 30.61px 9.74px 11.13px.
const BALL = 64
const MAX_DPR = 2

export function ThinkingOrb({
  label = 'Initiating...',
  dotColor = DOT_COL_LIGHT,
}: {
  label?: string
  dotColor?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    const t0 = performance.now()

    const frame = () => {
      raf = requestAnimationFrame(frame)
      const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1)
      const dw = Math.max(1, Math.round(BALL * dpr))
      const dh = Math.max(1, Math.round(BALL * dpr))
      if (canvas.width !== dw || canvas.height !== dh) {
        canvas.width = dw
        canvas.height = dh
      }
      const box = BALL
      const t = orbPhase(ORB_PERIOD, ORB_SPEED, (performance.now() - t0) / 1000)
      const dots = orbDots(t, box, sizeDotScale(box), dotColor)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, box, box)
      for (const d of dots) {
        ctx.globalAlpha = d.a
        ctx.fillStyle = d.accent ? ACC_COL : dotColor
        ctx.beginPath()
        ctx.arc(d.x, d.y, d.r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [dotColor])

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 12.52,
        padding: '9.74px 30.61px 9.74px 11.13px',
        borderRadius: 999,
        background: '#ECECEF',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ display: 'block', width: BALL, height: BALL, background: 'transparent' }}
      />
      <span
        style={{
          font: "400 19.48px/1 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          color: '#25242A',
          opacity: 0.74,
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
    </div>
  )
}