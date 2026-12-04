// RadaPanel — the administrator observation section (Home → Armory → Rada)
//
// Rendered only for the Rada page of the Armory UI. It shows what the Bridge's
// /radar routes return, and nothing more: without an authenticated administrator
// session those routes answer 401, so this panel presents the login form rather
// than a hidden or empty radar. That is deliberate - the authorization lives on
// the Bridge (bridge/radar-auth.ts), and this file cannot grant it.
//
// The board is the CS2 Web Radar frame (Figma, frame "Frame 1"): one roster per
// side flanking a centred radar, warm player cards on a neutral stage, health in
// lime, weapon glyphs in white and the agent portrait on the card's right edge.
// radar-radar.ts does the projection, so a marker and the radar art share one
// coordinate space. Markers do not wait for the art: without a map name they are
// placed relative to each other, with the world coordinates listed under the
// board, so a live match always shows positions.
//
// Layout and card styling are Tailwind utilities (rada-tailwind.css); the page
// chrome - login, observation switch, diagnostics - keeps the Armory's own CSS.
// Nothing here talks to the native component directly: the Bridge does.

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  BOMB_BOARD_KEY,
  calibrationOf,
  radarPositionOf,
  relativePositionsOf,
  withinMap,
  type MapCalibration,
} from './rada-radar'
import './rada-tailwind.css'
import './RadaPanel.css'

// The Bridge port is fixed at 3210 unless N1SSAN_PORT says otherwise, and the
// UI clients assume that value (see DEVELOPMENT.md). Kept local rather than
// imported so this panel does not pull Armory's inventory client into it.
const BRIDGE = 'http://127.0.0.1:3210'

type SessionState = { authenticated: boolean; principal: { username: string } | null }

type FeedHealth = { state: 'OFF' | 'STARTING' | 'LIVE' | 'STALE' | 'FAILED'; message: string }
type Team = 'T' | 'CT' | 'none' | 'spectator'

type RadarWeapons = {
  active: string
  primary: string
  secondary: string
  melee?: string[]
  utilities?: string[]
}

type RadarPlayer = {
  entityIndex: number
  name: string
  team: Team
  health: number
  isDead: boolean
  armor: number
  money: number
  hasHelmet: boolean
  hasDefuser: boolean
  model?: string
  eyeYaw?: number | null
  position?: { x: number; y: number } | null
  carryingBomb?: boolean
  stats?: { kills: number; deaths: number; assists: number } | null
  weapons?: RadarWeapons
}

type RadarBomb = {
  planted: boolean
  ticking?: boolean
  defused?: boolean
  fuseSeconds?: number | null
  position?: { x: number; y: number } | null
}

type RadarDocument = { players?: RadarPlayer[]; map?: string; bomb?: RadarBomb | null }

type FeedSummary = { teamCounts: { T: number; CT: number }; bothTeamsObserved: boolean }

type RadarState = { data: RadarDocument | null; health: FeedHealth; summary?: FeedSummary | null }
type RadarHealth = { enabled: boolean; switchEnabled?: boolean }

type DiagnosticSource = { id: string; label: string; condition: string; code: string; message: string; action: string }
type RadarDiagnostics = { condition: string; generatedAt: string; sources: DiagnosticSource[] }

const TONE: Record<string, string> = { READY: 'online', DEGRADED: 'degraded', STALE: 'stale', FAILED: 'offline', UNKNOWN: 'pending' }

/** One fetch against the Bridge. Cookies ride along so a session survives. */
async function bridgeGet<T>(path: string): Promise<{ status: number; body: T } | null> {
  try {
    const response = await fetch(`${BRIDGE}${path}`, { credentials: 'include', cache: 'no-store' })
    return { status: response.status, body: (await response.json()) as T }
  } catch {
    return null
  }
}

async function bridgePost(path: string, payload: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    const response = await fetch(`${BRIDGE}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  } catch {
    return { status: 0, body: { error: 'The Bridge is not reachable. Start it before opening Rada.' } }
  }
}

/**
 * The map name as the asset directories spell it. The engine reports the map it
 * loaded, which can be a workshop path; only the last segment names the folder.
 */
function mapSlugOf(map: string | undefined): string {
  if (!map) return ''
  const base = map.replace(/\\/g, '/').split('/').pop() ?? ''
  return base.replace(/\.bsp$/i, '').trim().toLowerCase()
}

/** A weapon/utility glyph from /assets/icons, drawn white as the frame shows it. */
function Glyph({ name, active = false, small = false }: { name: string; active?: boolean; small?: boolean }) {
  if (!name) return null

  return <img
    className={[
      'block w-auto brightness-0 invert',
      small ? 'h-[12px]' : 'h-[13px]',
      active ? 'opacity-100' : 'opacity-75',
    ].join(' ')}
    src={`/assets/icons/${name}.svg`}
    alt=""
    title={name}
    onError={(event) => { event.currentTarget.style.display = 'none' }}
  />
}

/**
 * The card's agent portrait.
 *
 * The radar names the model the player spawned with, and several variants have
 * no image beside their family's files (tm_phoenix_variante, for one, was never
 * extracted). A variant with no picture then fell straight to a blank card even
 * though the same agent's family image exists, so the exact model is tried
 * first and the family name second; only a model with neither leaves the card
 * without a face. Remounted per model, so a player who changes agent in a later
 * round starts the fallback chain again.
 */
function AgentPortrait({ model }: { model: string }) {
  const exact = model.trim().toLowerCase()
  const family = exact.replace(/_variant[a-z0-9]+$/, '').replace(/_var[a-z0-9]+$/, '').replace(/_heavy$/, '')
  const candidates = family && family !== exact ? [exact, family] : [exact]
  const [attempt, setAttempt] = useState(0)

  if (attempt >= candidates.length) return null

  return <div className="pointer-events-none absolute bottom-0 right-0 h-full w-[70px]">
    <img
      className="h-full w-full object-bottom object-contain drop-shadow-[0_3px_7px_rgba(0,0,0,0.5)]"
      src={`/assets/characters/${candidates[attempt]}.png`}
      alt=""
      onError={() => { setAttempt((current) => current + 1) }}
    />
  </div>
}

/** One player card: health and armour, the scoreboard line, money, weapons, face. */
function PlayerCard({ player }: { player: RadarPlayer }) {
  const weapons = player.weapons
  const active = weapons?.active ?? ''
  const loadout = [
    weapons?.primary,
    weapons?.secondary,
    ...(weapons?.melee ?? []),
    ...(weapons?.utilities ?? []),
  ].filter((name): name is string => Boolean(name))

  const nameTone = player.team === 'T'
    ? 'text-[#d99a5c]'
    : player.team === 'CT'
      ? 'text-[#7cb2dd]'
      : 'text-[#ded3c4]'

  const label = 'font-sans text-[9px] font-medium uppercase not-italic tracking-[0.12em] text-[#c9bfb0]'

  return <li
    className={[
      'relative h-[86px] w-full overflow-hidden rounded-[10px] border border-white/10',
      'bg-[linear-gradient(180deg,#7b6653_0%,#6d5a49_100%)]',
      player.isDead ? 'opacity-45' : '',
    ].join(' ')}
  >
    <div className="absolute inset-y-0 left-0 right-[72px] flex flex-col justify-center gap-[9px] pl-3.5">
      {/* Scoreboard line: health, armour, then K / D / A. */}
      <div className="flex items-center gap-3.5 font-mono text-[13px] leading-none text-[#e6dccd]">
        <span className="flex items-center gap-1.5 text-[#9ee63a]">
          {player.health}
          <Glyph name="health" />
          <Glyph name={player.hasHelmet ? 'kevlar_helmet' : 'kevlar'} small />
        </span>
        <span className="flex items-center gap-1"><i className={label}>K</i>{player.stats ? player.stats.kills : '—'}</span>
        <span className="flex items-center gap-1"><i className={label}>D</i>{player.stats ? player.stats.deaths : '—'}</span>
        <span className="flex items-center gap-1"><i className={label}>A</i>{player.stats ? player.stats.assists : '—'}</span>
      </div>

      {/* Money, then everything the player carries. */}
      <div className="flex items-center gap-3">
        <span className="min-w-[46px] font-mono text-[12px] leading-none text-[#eee5d8]">${player.money}</span>
        <span className="flex flex-1 items-center gap-1.5">
          {loadout.map((name, index) => <Glyph key={`${name}-${index}`} name={name} active={name === active} />)}
          {player.hasDefuser && <Glyph name="defuser" active={active === 'defuser'} />}
          {player.carryingBomb && <Glyph name="c4" active={active === 'c4'} />}
        </span>
      </div>
    </div>

    <span className={`absolute right-[76px] top-[9px] max-w-[108px] truncate font-sans text-[13px] font-semibold ${nameTone}`}>
      {player.name || `#${player.entityIndex}`}
    </span>

    {player.model && <AgentPortrait key={player.model} model={player.model} />}
  </li>
}

type BoardPoint = { x: number; y: number }

/**
 * Eases the drawn positions toward the feed's, so a 10 Hz feed reads as motion
 * instead of dots stepping across the board. A new key snaps into place; a key
 * that leaves the board is dropped rather than drifting.
 */
function useEasedPoints(targets: Map<number, BoardPoint>): Map<number, BoardPoint> {
  const [shown, setShown] = useState<Map<number, BoardPoint>>(new Map())
  const shownRef = useRef<Map<number, BoardPoint>>(new Map())

  useEffect(() => {
    let frame = 0
    let last = performance.now()

    const step = (time: number) => {
      const delta = Math.min(80, time - last)
      last = time

      const next = new Map<number, BoardPoint>()
      let moving = false

      for (const [key, target] of targets) {
        const current = shownRef.current.get(key)

        if (!current) {
          next.set(key, target)
          moving = true
          continue
        }

        const dx = target.x - current.x
        const dy = target.y - current.y

        if (Math.abs(dx) < 0.0004 && Math.abs(dy) < 0.0004) {
          next.set(key, target)
          continue
        }

        // Frame-rate independent exponential ease: most of the gap closes in
        // about a tenth of a second, without overshooting the real position.
        const t = 1 - Math.exp(-delta / 45)
        next.set(key, { x: current.x + dx * t, y: current.y + dy * t })
        moving = true
      }

      shownRef.current = next
      setShown(next)

      if (moving) frame = requestAnimationFrame(step)
      else frame = 0
    }

    frame = requestAnimationFrame(step)
    return () => { if (frame) cancelAnimationFrame(frame) }
  }, [targets])

  return shown
}

/**
 * The stage: terrorists left, the radar in the middle, counter-terrorists right,
 * as the frame lays them out. Calibration and art are loaded per map and cached
 * by the browser; the marker transform is the prototype's (a leaf pointing where
 * the player looks, 315° of shape offset plus 270° of engine yaw), kept because
 * it is what already lined up against CS2's own radar art.
 */
function RadarStage({ players, map, bomb }: { players: RadarPlayer[]; map: string | undefined; bomb: RadarBomb | null }) {
  const slug = mapSlugOf(map)
  const [calibration, setCalibration] = useState<MapCalibration | null>(null)
  const [artAvailable, setArtAvailable] = useState(false)

  useEffect(() => {
    setCalibration(null)
    setArtAvailable(false)

    if (!slug) return

    let cancelled = false

    void fetch(`/data/${slug}/data.json`, { cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : null))
      .then((raw) => { if (!cancelled) setCalibration(calibrationOf(raw)) })
      .catch(() => { if (!cancelled) setCalibration(null) })

    // The probe decides whether the board is drawn at all: a broken image icon
    // behind a set of markers would read as a working radar.
    const probe = new Image()
    probe.onload = () => { if (!cancelled) setArtAvailable(true) }
    probe.onerror = () => { if (!cancelled) setArtAvailable(false) }
    probe.src = `/data/${slug}/radar.png`

    return () => { cancelled = true }
  }, [slug])

  const roster = useMemo(
    () => [...players].sort((left, right) => (left.name || '').localeCompare(right.name || '') || left.entityIndex - right.entityIndex),
    [players],
  )

  const terrorists = roster.filter((player) => player.team === 'T')
  const counterTerrorists = roster.filter((player) => player.team === 'CT')

  // The board never waits for the map name. With one, the markers are the
  // calibrated ones and they sit on the art; without one, they are placed
  // relative to each other on a plain board and the world coordinates are listed
  // underneath, so a live match always shows where the players are.
  const relative = useMemo(
    () => relativePositionsOf([
      ...roster.map((player) => ({ key: player.entityIndex, coords: player.position })),
      { key: BOMB_BOARD_KEY, coords: bomb?.position },
    ]),
    [roster, bomb],
  )

  // Where every player and the bomb belongs on the board. Keys let the easing
  // follow a player as the roster changes; the positions themselves are the
  // calibrated ones when a map is known, and the relative ones otherwise.
  const targets = useMemo(() => {
    const next = new Map<number, BoardPoint>()

    for (const player of roster) {
      let point: BoardPoint | null = null

      if (calibration) {
        const projected = radarPositionOf(calibration, player.position)
        point = withinMap(projected) ? projected : null
      } else {
        point = relative.get(player.entityIndex) ?? null
      }

      if (point) next.set(player.entityIndex, point)
    }

    let bombPoint: BoardPoint | null = null

    if (calibration) {
      const projected = radarPositionOf(calibration, bomb?.position ?? null)
      bombPoint = withinMap(projected) ? projected : null
    } else {
      bombPoint = relative.get(BOMB_BOARD_KEY) ?? null
    }

    if (bombPoint) next.set(BOMB_BOARD_KEY, bombPoint)

    return next
  }, [roster, calibration, relative, bomb])

  const eased = useEasedPoints(targets)

  const markers = roster.map((player) => {
    const point = eased.get(player.entityIndex) ?? targets.get(player.entityIndex)
    if (!point) return null

    const yaw = typeof player.eyeYaw === 'number' ? player.eyeYaw : 0
    const side = player.team === 'T' || player.team === 'CT' ? player.team.toLowerCase() : 'other'
    // The leaf's heading comes from the radar art, so the plain board draws a
    // plain dot: a rotated shape there would claim a facing that was not read.
    const rotation = calibration ? ` rotate(${585 - yaw}deg)` : ''
    const coordinate = player.position &&
      Number.isFinite(player.position.x) && Number.isFinite(player.position.y)
      ? `${Math.round(player.position.x)}, ${Math.round(player.position.y)}`
      : null
    const label = player.name || `#${player.entityIndex}`

    return <span
      key={`marker-${player.entityIndex}`}
      className="rada-marker-wrap"
      style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
      title={!calibration && coordinate ? `${label} · ${coordinate}` : label}
    >
      <span
        className={`rada-marker side-${side}${player.isDead ? ' is-dead' : ''}`}
        style={{ transform: `translate(-50%, -50%)${rotation}` }}
      />
      <span className="rada-marker-name">{label}</span>
    </span>
  })

  const bombPoint = eased.get(BOMB_BOARD_KEY) ?? targets.get(BOMB_BOARD_KEY) ?? null
  const bombMarker = bombPoint
    ? <span className="rada-bomb" style={{ left: `${bombPoint.x * 100}%`, top: `${bombPoint.y * 100}%` }} title="C4" />
    : null

  // Radar art without its calibration file would put relative markers on a map
  // image, so the board is plain unless both are there.
  const boardArt = artAvailable && calibration !== null
  const located = markers.some((marker) => marker !== null)

  return <section className="mt-4 grid items-start gap-5 rounded-[18px] bg-[linear-gradient(135deg,#575757_0%,#6c6c6c_100%)] p-6 xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)_minmax(0,360px)]">
    <ul className="order-2 flex flex-col gap-2.5 xl:order-none" aria-label="Terrorists">
      {terrorists.map((player) => <PlayerCard key={player.entityIndex} player={player} />)}
    </ul>

    <div className={`relative order-1 mx-auto aspect-square w-full max-w-[720px] xl:order-none${boardArt ? '' : ' rada-board-plain'}`}>
      {boardArt && <img className="absolute inset-0 h-full w-full object-contain" src={`/data/${slug}/radar.png`} alt={`${slug} radar`} />}
      {markers}
      {bombMarker}

      {!boardArt && <p className="rada-map-note">
        {slug ? `No radar art for ${slug}; positions use its calibration` : 'Map not identified; positions are relative'}
        {!located && ' · no player positioned yet'}
      </p>}
      {boardArt && !located && <p className="rada-map-note">No players observed yet</p>}

      {bomb?.planted && !bomb.defused && typeof bomb.fuseSeconds === 'number' &&
        <span className="rada-fuse">{bomb.fuseSeconds.toFixed(1)}s</span>}
    </div>

    <ul className="order-3 flex flex-col gap-2.5 xl:order-none" aria-label="Counter-Terrorists">
      {counterTerrorists.map((player) => <PlayerCard key={player.entityIndex} player={player} />)}
    </ul>

    {/* Without a map name the board only shows the spread; these numbers are
        the readout that says exactly where each player is. */}
    {!calibration && <ul className="order-4 flex flex-wrap gap-x-5 gap-y-2 rounded-[10px] border border-white/10 bg-black/15 px-3.5 py-2.5 font-mono text-[10px] tracking-[0.05em] text-[#e8e0d5] xl:col-span-3 xl:order-none" aria-label="Player world coordinates">
      {roster.map((player) => {
        const position = player.position
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return null
        const side = player.team === 'T' || player.team === 'CT' ? player.team.toLowerCase() : 'other'

        return <li key={`coordinate-${player.entityIndex}`} className={`side-${side}`}>
          <strong className="font-medium text-white">{player.name || `#${player.entityIndex}`}</strong> {Math.round(position.x)}, {Math.round(position.y)}
        </li>
      })}
    </ul>}
  </section>
}

export default function RadaPanel() {
  const [session, setSession] = useState<SessionState | null>(null)
  // The login form's own state. Never prefilled: a credential that ships in the
  // bundle is a credential anyone on the LAN can read out of the page source.
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loginMessage, setLoginMessage] = useState<string | null>(null)
  const [attemptBusy, setAttemptBusy] = useState(false)

  const [state, setState] = useState<RadarState | null>(null)
  const [diagnostics, setDiagnostics] = useState<RadarDiagnostics | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  // null until the Bridge's switch has been read: the toggle must show the real
  // state, not a guess, because turning observation on is a deliberate action.
  const [radaEnabled, setRadaEnabled] = useState<boolean | null>(null)
  const [toggleBusy, setToggleBusy] = useState(false)

  useEffect(() => {
    let cancelled = false

    const refreshSession = async () => {
      const probed = await bridgeGet<SessionState>('/radar/session')
      if (!cancelled && probed) setSession(probed.body)
    }

    const refreshFeed = async () => {
      const fetched = await bridgeGet<RadarState>('/radar/state')
      if (cancelled || !fetched) return
      if (fetched.status === 401) { setSession({ authenticated: false, principal: null }); return }
      setState(fetched.body)
      setFeedError(null)
    }

    void refreshSession()
    void refreshFeed()

    // The feed arrives over the same SSE channel the Bridge already uses for
    // Armory events, so an open Rada page follows the match without polling.
    let source: EventSource | undefined
    try {
      source = new EventSource(`${BRIDGE}/radar/events`, { withCredentials: true })
      source.addEventListener('feed-updated', (event) => {
        const payload = JSON.parse((event as MessageEvent).data) as {
          players?: RadarPlayer[]
          map?: string
          bomb?: RadarBomb | null
          summary?: FeedSummary
        }
        setState({
          data: { players: payload.players ?? [], map: payload.map, bomb: payload.bomb ?? null },
          health: { state: 'LIVE', message: 'Rada feed is current' },
          summary: payload.summary ?? null,
        })
      })
    } catch {
      // EventSource throws only on a bad URL; the page then relies on Refresh.
    }

    return () => { cancelled = true; source?.close() }
  }, [])

  const authenticated = session?.authenticated === true

  // Diagnostics describes the feed, so it has to follow it: read once on mount
  // it would keep naming the counts from before the match started. Polled only
  // while signed in, because the route answers 401 otherwise.
  useEffect(() => {
    if (!authenticated) {
      setDiagnostics(null)
      return
    }

    let cancelled = false

    const readDiagnostics = async () => {
      const fetched = await bridgeGet<RadarDiagnostics>('/radar/diagnostics')
      if (cancelled || !fetched || fetched.status !== 200) return
      setDiagnostics(fetched.body)
    }

    void readDiagnostics()
    const timer = window.setInterval(() => { void readDiagnostics() }, 3_000)

    return () => { cancelled = true; window.clearInterval(timer) }
  }, [authenticated])

  // The switch lives on the Bridge (n1ssan-rada.json). Read it so the toggle
  // reflects the real state, including the reset that happens every Bridge start.
  useEffect(() => {
    if (!authenticated) {
      setRadaEnabled(null)
      return
    }

    let cancelled = false

    const readSwitch = async () => {
      const fetched = await bridgeGet<RadarHealth>('/radar/health')
      if (!cancelled && fetched?.status === 200) {
        const switchOn = fetched.body.switchEnabled ?? fetched.body.enabled
        setRadaEnabled(switchOn === true)
      }
    }

    void readSwitch()
    const timer = window.setInterval(() => { void readSwitch() }, 3_000)

    return () => { cancelled = true; window.clearInterval(timer) }
  }, [authenticated])

  async function submitLogin() {
    if (attemptBusy) return
    setAttemptBusy(true)

    const submitted = await bridgePost('/radar/login', { username, password })
    // Clear the typed credential from the page's own state as soon as it has
    // been sent: it stays in the request, not on screen for the next reader.
    setPassword('')

    if (submitted.status === 200) {
      setLoginMessage(null)
      setUsername('')
      const probed = await bridgeGet<SessionState>('/radar/session')
      if (probed) setSession(probed.body)
      void refreshAfterLogin()
    } else if (submitted.status === 429) {
      const retry = Number(submitted.body.retryAfterMs ?? 0)
      setLoginMessage(`Too many attempts for this account. Wait ${Math.ceil(retry / 1000)}s before trying again.`)
    } else if (submitted.status === 503) {
      setLoginMessage(String(submitted.body.error ?? 'No administrator account is configured on this Bridge.'))
    } else {
      setLoginMessage(String(submitted.body.error ?? 'Access denied.'))
    }

    async function refreshAfterLogin() {
      const [feed, report] = await Promise.all([
        bridgeGet<RadarState>('/radar/state'),
        bridgeGet<RadarDiagnostics>('/radar/diagnostics'),
      ])
      if (feed?.status === 200) setState(feed.body)
      if (report?.status === 200) setDiagnostics(report.body)
    }

    setAttemptBusy(false)
  }

  async function toggleRada() {
    if (toggleBusy) return

    const next = radaEnabled !== true

    setToggleBusy(true)
    const result = await bridgePost(next ? '/radar/enable' : '/radar/disable')
    setToggleBusy(false)

    if (result.status !== 200) {
      setFeedError(String(result.body.error ?? 'The Rada switch could not be changed.'))
      return
    }

    setRadaEnabled(next)
    setFeedError(next
      ? 'Observation requested. The native component starts and its feed appears once it is running.'
      : 'Observation withdrawn.')

    void bridgeGet<RadarState>('/radar/state').then((fetched) => {
      if (fetched?.status === 200) setState(fetched.body)
    })
  }

  const players = useMemo(() => state?.data?.players ?? [], [state])

  return <div className="ob-rada-panel" id="rada">
    <header className="ob-rada-head">
      <div><span className="ob-kicker">TOURNAMENT OBSERVATION</span><h2>Rada<span>.</span></h2>
        <p>Match observation for the hosting team. Both competing sides are read from one feed; nothing here is available to a player.</p>
      </div>
    </header>

    {!authenticated && <section className="ob-rada-login" aria-label="Administrator login">
      <div className="dialog-head"><h3>Administrator access</h3><p>Rada is restricted to the hosting team. Sign in with the administrator account configured on the Bridge.</p></div>
      {loginMessage && <p className="ob-rada-denied">{loginMessage}</p>}
      <label className="rada-field">ACCOUNT<input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="administrator account" autoComplete="off" /></label>
      <label className="rada-field">PASSWORD<input value={password} type="password" onChange={(event) => setPassword(event.target.value)} placeholder="••••••••" autoComplete="off" /></label>
      <div className="dialog-actions"><button className="ob-button shimmer-button" onClick={() => { void submitLogin() }} disabled={attemptBusy}>{attemptBusy ? 'Checking…' : 'Sign in'}</button></div>
    </section>}

    {authenticated && <section className="ob-rada-feed" aria-label="Observation feed">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={`diagnostic-summary ${TONE[state?.health?.state === 'LIVE' ? 'READY' : state?.health?.state === 'STALE' ? 'STALE' : 'UNKNOWN'] ?? ''}`}>
          <strong>{state?.health?.state ?? 'unknown'}</strong>
          <small>{state?.health?.message ?? 'No feed read yet.'}</small>
        </div>

        <div className="flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.06em] text-[#cfc6ba]">
          <span className="text-[10px] tracking-[0.14em] text-[#a89d90]">MAP</span>
          <b className="font-normal text-white">{mapSlugOf(state?.data?.map) || 'unknown'}</b>
          <span className="h-3 w-px bg-white/15" aria-hidden="true" />
          <span>T {state?.summary?.teamCounts.T ?? 0}</span>
          <span className="text-white/25">·</span>
          <span>CT {state?.summary?.teamCounts.CT ?? 0}</span>
        </div>

        <div className="ob-rada-switch">
          <label className="rada-toggle">
            <input
              type="checkbox"
              checked={radaEnabled === true}
              disabled={radaEnabled === null || toggleBusy}
              onChange={() => { void toggleRada() }}
            />
            <span className="rada-toggle-track" aria-hidden="true"><span className="rada-toggle-thumb" /></span>
            <span className="rada-toggle-label">Observation {radaEnabled === true ? 'on' : 'off'}</span>
          </label>
        </div>
      </div>

      {feedError && <p className="ob-rada-note">{feedError}</p>}

      {state?.summary && !state.summary.bothTeamsObserved && <p className="ob-rada-summary">
        <em>Only one side is being named: check the component's offsets</em>
      </p>}

      <RadarStage players={players} map={state?.data?.map} bomb={state?.data?.bomb ?? null} />
    </section>}

    {authenticated && <>
      {/* Diagnostics nests under Rada: what the component reported about itself.
          It stays collapsed - watching a match does not need it - and opens on
          the administrator's click. */}
      <details className="ob-rada-diagnostics">
        <summary>
          <span>Diagnostics</span>
          <small>{diagnostics ? diagnostics.condition : 'not read yet'}</small>
        </summary>
        <div className="ob-rada-diagnostics-body">
          {diagnostics && <>
            <div className={`diagnostic-summary ${TONE[diagnostics.condition] ?? 'pending'}`}>
              <strong>{diagnostics.condition}</strong>
              <small>{new Date(diagnostics.generatedAt).toLocaleTimeString()}</small>
            </div>
            <div className="diagnostic-list">
              {diagnostics.sources.map((source) => (
                <div key={`${source.id}-${source.label}`}>
                  <span className={`diagnostic-state ${TONE[source.condition] ?? 'pending'}`} />
                  <span><strong>{source.label}</strong><small>{source.message}</small><small className="diagnostic-action">{source.action}</small></span>
                  <b>{source.code}</b>
                </div>
              ))}
            </div>
          </>}
          {!diagnostics && <p className="seed-hint">No diagnostics read yet. The Bridge answers /radar/diagnostics once a session exists.</p>}
        </div>
      </details>

      <footer className="dialog-foot">Rada routes are authorized on the Bridge (127.0.0.1:3210). A page reload does not keep the session: sign in again after logout.</footer>
    </>}
  </div>
}
