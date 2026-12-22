// Night fireflies for the Home scene.
//
// Little warm light bugs fly around the Home page at night. Most of them stay
// low in the grass and over the moss rock; only a few drift up in the sky.
// Every bug gets its own home point, flight speeds, loop shape and flicker
// rhythm, so no two paths match. The layer fades in only when the theme is
// night; day mode shows none of them.
import { useEffect, useMemo, useRef, useState } from 'react'

type BugStyle = {
  size: string
  tone: string
  glow: string
  glowFar: string
  halo: string
  delay: string
}

type Bug = BugStyle & {
  cx: number
  cy: number
  ax: number
  ay: number
  bx: number
  by: number
  wx: number
  wy: number
  w2x: number
  w2y: number
  px: number
  py: number
  px2: number
  py2: number
  fl: number
  fp: number
  base: number
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const COUNT = 22
const COUNT_SMALL = 12
/* only a few bugs live in the sky; the rest stay near the grass and rock */
const SKY_COUNT = 4
const SKY_COUNT_SMALL = 2

/* warm palette only: amber, golden cream and soft orange */
const TONES = [
  { tone: '#ffd36b', glow: 'rgba(255, 198, 88, 0.92)', far: 'rgba(255, 168, 62, 0.36)', halo: 'rgba(255, 190, 86, 0.46)' },
  { tone: '#ffe3a6', glow: 'rgba(255, 212, 136, 0.92)', far: 'rgba(255, 188, 104, 0.34)', halo: 'rgba(255, 210, 146, 0.42)' },
  { tone: '#ffb566', glow: 'rgba(255, 160, 86, 0.92)', far: 'rgba(255, 130, 58, 0.36)', halo: 'rgba(255, 150, 74, 0.46)' },
]

const rand = (a: number, b: number) => a + Math.random() * (b - a)

function makeBugs(): Bug[] {
  const small = window.innerWidth < 720
  const count = small ? COUNT_SMALL : COUNT
  const skyCount = small ? SKY_COUNT_SMALL : SKY_COUNT
  const bugs: Bug[] = []

  for (let i = 0; i < count; i++) {
    const el = document.createElement('span')
    el.className = 'firefly'
    const pick = Math.random()
    const tone = TONES[pick < 0.5 ? 0 : pick < 0.85 ? 1 : 2]
    const size = small ? rand(3.2, 6.2) : rand(3.8, 7.4)
    el.style.setProperty('--s', size.toFixed(2) + 'px')
    el.style.setProperty('--tone', tone.tone)
    el.style.setProperty('--glow', tone.glow)
    el.style.setProperty('--glow-far', tone.far)
    el.style.setProperty('--halo', tone.halo)
    el.style.setProperty('--delay', (-Math.random() * 6).toFixed(2) + 's')

    const inSky = i < skyCount
    const band = inSky
      ? { cx: rand(0.1, 0.9), cy: rand(0.12, 0.46), ax: rand(0.06, 0.15), ay: rand(0.025, 0.07), bx: rand(0.02, 0.05), by: rand(0.015, 0.04), wx: rand(0.18, 0.42), wy: rand(0.16, 0.36), w2x: rand(0.4, 0.8), w2y: rand(0.38, 0.74), base: rand(0.5, 0.86), minX: 0.03, maxX: 0.97, minY: 0.08, maxY: 0.55 }
      : { cx: rand(0.06, 0.94), cy: rand(0.68, 0.93), ax: rand(0.07, 0.17), ay: rand(0.028, 0.062), bx: rand(0.025, 0.06), by: rand(0.015, 0.04), wx: rand(0.4, 0.95), wy: rand(0.32, 0.78), w2x: rand(0.9, 1.8), w2y: rand(0.8, 1.6), base: rand(0.6, 0.98), minX: 0.03, maxX: 0.97, minY: 0.56, maxY: 0.985 }

    bugs.push({
      ...band,
      size: size.toFixed(2) + 'px',
      tone: tone.tone,
      glow: tone.glow,
      glowFar: tone.far,
      halo: tone.halo,
      delay: (-Math.random() * 6).toFixed(2) + 's',
      px: rand(0, 6.283),
      py: rand(0, 6.283),
      px2: rand(0, 6.283),
      py2: rand(0, 6.283),
      fl: rand(inSky ? 0.5 : 0.6, inSky ? 1.4 : 1.6),
      fp: rand(0, 6.283),
    })
  }
  return bugs
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

export function Fireflies({ active }: { active: boolean }) {
  const [night, setNight] = useState(() => document.documentElement.getAttribute('data-theme') === 'night')
  const layerRef = useRef<HTMLDivElement>(null)
  const bugs = useMemo(makeBugs, [])

  useEffect(() => {
    const sync = () => setNight(document.documentElement.getAttribute('data-theme') === 'night')
    const onTheme = () => sync()
    window.addEventListener('n1ssan:theme', onTheme)
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    sync()
    return () => {
      window.removeEventListener('n1ssan:theme', onTheme)
      observer.disconnect()
    }
  }, [])

  useEffect(() => {
    const layer = layerRef.current
    if (!layer) return
    const els = Array.from(layer.children) as HTMLElement[]
    if (els.length !== bugs.length) return

    let w = window.innerWidth
    let h = window.innerHeight
    const onResize = () => {
      w = window.innerWidth
      h = window.innerHeight
    }
    window.addEventListener('resize', onResize)

    let raf = 0
    const start = performance.now()
    const frame = (now: number) => {
      const t = (now - start) / 1000
      for (let k = 0; k < bugs.length; k++) {
        const bug = bugs[k]
        const el = els[k]
        const nx = bug.cx + bug.ax * Math.sin(bug.wx * t + bug.px) + bug.bx * Math.sin(bug.w2x * t + bug.px2)
        const ny = bug.cy + bug.ay * Math.cos(bug.wy * t + bug.py) + bug.by * Math.sin(bug.w2y * t + bug.py2)
        const x = clamp(nx, bug.minX, bug.maxX) * w
        const y = clamp(ny, bug.minY, bug.maxY) * h
        el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
        const glow = 0.5 + 0.5 * Math.sin(bug.fl * t + bug.fp)
        const o = 0.12 + 0.88 * Math.pow(glow, 1.7)
        el.style.opacity = (o * bug.base).toFixed(3)
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', onResize)
    }
  }, [bugs])

  return (
    <div ref={layerRef} id="fireflies" className={`fireflies${active && night ? ' is-on' : ''}`} aria-hidden="true">
      {bugs.map((bug, index) => (
        <span
          key={index}
          className="firefly"
          style={{
            '--s': bug.size,
            '--tone': bug.tone,
            '--glow': bug.glow,
            '--glow-far': bug.glowFar,
            '--halo': bug.halo,
            '--delay': bug.delay,
          } as React.CSSProperties}
        />
      ))}
    </div>
  )
}

export default Fireflies
