// 2D-canvas port of the MetalForge "Thinking Orbs" renderer.
// Uses the "converge" loop (DRAWS index 6 from the original): all dots slide
// down their meridians into a dense equatorial ring, hold, and spread back.

const TAU = Math.PI * 2
const HP = Math.PI / 2

const cl = (u: number) => (u < 0 ? 0 : u > 1 ? 1 : u)
const bump = (u: number) => 0.5 - 0.5 * Math.cos(TAU * cl(u))

const h1 = (i: number) => (i * 0.61803398875) % 1

const rot = (
  p: number[],
  ay: number,
  ax: number,
): number[] => {
  const ca = Math.cos(ay), sa = Math.sin(ay)
  const X = p[0] * ca - p[2] * sa
  let Z = p[0] * sa + p[2] * ca
  const cb = Math.cos(ax), sb = Math.sin(ax)
  const Y = p[1] * cb - Z * sb
  Z = p[1] * sb + Z * cb
  return [X, Y, Z, p[3], p[4], p[5]]
}

const VIEW = (p: number[], K: OrbKnobs): number[] => {
  const ay = K.yw + Math.PI * 2 * K.sn * K.t, ca = Math.cos(ay), sa = Math.sin(ay)
  const X = p[0] * ca - p[2] * sa
  let Z = p[0] * sa + p[2] * ca
  const cb = Math.cos(K.pc), sb = Math.sin(K.pc)
  const Y = p[1] * cb - Z * sb
  Z = p[1] * sb + Z * cb
  return [X, Y, Z, p[3], p[4], p[5]]
}

const fib = (i: number, N: number): number[] => {
  const y = 1 - (i / (N - 1)) * 2
  const r = Math.sqrt(Math.max(0, 1 - y * y))
  const th = i * 2.399963
  return [Math.cos(th) * r, y, Math.sin(th) * r]
}

const sph = (p: number[]): [number, number] => [
  Math.acos(Math.max(-1, Math.min(1, p[1]))),
  Math.atan2(p[2], p[0]),
]

const NC = (c: number, n: number) => {
  const v = Math.round(c * n)
  return v < 1 ? 1 : v
}

type OrbKnobs = {
  n: number; sp: number; pv: number; dz: number; df: number
  yw: number; pc: number; sn: number; op: number; t: number
  ds: number
  dot: string
  acc: string
  d: (_c: unknown, x: number, y: number, r: number, a: number, col?: string) => void
}

type DotOut = { x: number; y: number; r: number; a: number; accent: boolean }

const P3 = (pts: number[][], c: unknown, S2: number, K: OrbKnobs, RF?: number) => {
  const cx = S2 / 2, cy = S2 / 2, R = (S2 * (RF || 0.3)) * K.sp, f = 3.5 * K.pv
  const out: (string | number)[][] = []
  for (const p0 of pts) {
    const p = VIEW(p0, K)
    const z = p[2], per = f / (f - z), d = cl((z + 1.1) / 2.2)
    out.push([
      cx + p[0] * R * per,
      cy + p[1] * R * per,
      K.ds * (0.4 + 1.6 * K.dz * d) * per * (p[3] === undefined ? 1 : p[3]),
      (0.07 + 0.93 * Math.pow(d, 1.55 * K.df)) * (p[4] === undefined ? 1 : p[4]),
      p[5] || K.dot,
      z,
    ])
  }
  out.sort((a, b) => (a[5] as number) - (b[5] as number))
  for (const o of out) K.d(c, o[0] as number, o[1] as number, o[2] as number, o[3] as number, o[4] as string)
}

// "converge": dots slide down their meridians into a single dense equatorial ring.
const drawConverge = (c: unknown, t: number, S2: number, K: OrbKnobs) => {
  const pts: number[][] = []
  const m = bump(t)
  for (let i = 0; i < NC(150, K.n); i++) {
    const p = fib(i, NC(150, K.n))
    const s = sph(p)
    const pp = s[0] + (HP - s[0]) * m
    const r = Math.sin(pp)
    pts.push(rot(
      [Math.cos(s[1]) * r, Math.cos(pp), Math.sin(s[1]) * r, 0.8 + 0.5 * m, 0.9],
      TAU * t,
      0.4,
    ))
  }
  P3(pts, c, S2, K, 0.3)
}

const NOP = {
  globalAlpha: 1,
  fillStyle: '',
  beginPath() {},
  arc() {},
  fill() {},
  fillRect() {},
}

export const DOT_COL_LIGHT = '#25242A'
export const ACC_COL = '#E8853C'

const FIT_CACHE = new Map<string, number>()

function fitFactor(S: number, q: OrbKnobs): number {
  const key = `${S}@${q.n}/${q.sp}/${q.pv}/${q.dz}/${q.df}/${q.yw}/${q.pc}/${q.sn}`
  const hit = FIT_CACHE.get(key)
  if (hit !== undefined) return hit
  const h = S / 2
  let ext = 0
  const probe: OrbKnobs = {
    ds: 1, dot: '#fff', acc: '#fff',
    n: q.n, sp: q.sp, pv: q.pv, dz: q.dz, df: q.df,
    yw: q.yw, pc: q.pc, sn: q.sn, op: 1, t: 0,
    d: (_c, x, y, r, a) => {
      if (a <= 0.05 || r <= 0.15) return
      ext = Math.max(ext, Math.abs(x - h) + r * 0.5, Math.abs(y - h) + r * 0.5)
    },
  }
  for (let k = 0; k < 20; k++) {
    probe.t = k / 20
    try {
      drawConverge(NOP, k / 20, S, probe)
    } catch { /* ignore */ }
  }
  const f = ext > 1 ? Math.max(0.55, Math.min(1.7, (S * 0.415) / ext)) : 1
  FIT_CACHE.set(key, f)
  return f
}

export function sizeDotScale(S: number): number {
  if (S <= 46) return 0.4
  if (S <= 190) return 0.4 + ((S - 46) / 144) * 0.6
  if (S <= 340) return 1 + ((S - 190) / 150) * 0.55
  return 1.55
}

export const ORB_PERIOD = 4.8
export const ORB_SPEED = 1.0

export function orbPhase(period: number, speed: number, seconds: number): number {
  const span = period / Math.max(0.0001, speed)
  let u = (Math.max(0, seconds) % span) / span
  return u < 0 ? u + 1 : u
}

export function orbDots(
  t01: number,
  S: number,
  dotScale: number,
  dotCol: string,
): DotOut[] {
  const out: DotOut[] = []
  const f = fitFactor(S, {
    n: 1, sp: 1, pv: 1, dz: 1, df: 1, yw: 0, pc: 0, sn: 0, op: 1, t: t01,
    ds: dotScale, dot: dotCol, acc: ACC_COL,
    d: () => {},
  })
  const h = S / 2
  const K: OrbKnobs = {
    ds: dotScale,
    dot: dotCol,
    acc: ACC_COL,
    n: 1, sp: 1, pv: 1, dz: 1, df: 1, yw: 0, pc: 0, sn: 0, op: 1,
    t: t01,
    d: (_c, x, y, r, a, col) => {
      const fx = h + (x - h) * f
      const fy = h + (y - h) * f
      const fr = r * (0.55 + 0.45 * f)
      if (fr <= 0.05 || a <= 0.004) return
      out.push({ x: fx, y: fy, r: fr, a: Math.min(1, a), accent: col === ACC_COL })
    },
  }
  drawConverge(NOP, t01, S, K)
  return out
}

export { h1 }