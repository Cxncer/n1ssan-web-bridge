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

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  /** m_iCompTeammateColor, 0-4 for a side's five colours, 5 when none was read. */
  colorIndex: number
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

/**
 * How many players one side has on the feed, as a counted badge.
 *
 * The count is the readout an observer looks at first - a 4v5 or a T side that
 * has not been named yet is why the board looks wrong - so it is drawn larger
 * than the map label beside it, on a team-tinted glass chip rather than as
 * inline text.
 */
function TeamCount({ side, count }: { side: 'T' | 'CT'; count: number }) {
  return <span className={`rada-team-count side-${side.toLowerCase()}`}>
    <i className="rada-team-count-dot" aria-hidden="true" />
    <em>{side}</em>
    <b>{count}</b>
  </span>
}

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

/**
 * A weapon/utility/armour glyph from /assets/icons, drawn white as the frame shows it.
 *
 * The cards are drawn at several sizes - 24px for the primary, 15px for utility,
 * 14px for the armour icons - so the height (and an optional width cap for the
 * long rifles) is passed in rather than switched on a flag.
 */
function Glyph({ name, active = false, small = false, height, maxWidth }: { name: string; active?: boolean; small?: boolean; height?: number; maxWidth?: number }) {
  if (!name) return null

  return <img
    className={['block w-auto object-contain brightness-0 invert', active ? 'opacity-100' : 'opacity-75'].join(' ')}
    style={{ height: height ?? (small ? 12 : 13), maxWidth }}
    src={`/assets/icons/${name}.svg`}
    alt=""
    title={name}
    decoding="async"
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

  // The caller owns the placement: the card anchors the face to whichever edge
  // its side faces, so the image only has to fill that box.
  return <img
    className="rada-cutout h-full w-full object-bottom object-contain"
    src={`/assets/characters/${candidates[attempt]}.png`}
    alt=""
    decoding="async"
    onError={() => { setAttempt((current) => current + 1) }}
  />
}

/**
 * The five colours CS2 hands out to one side, in m_iCompTeammateColor order.
 *
 * These are the engine's cl_teammate_color_1..5 defaults (the CVars that drive
 * the radar and scoreboard colours), so a card's name is the same colour that
 * player carries in game. Index 5 is the "no colour read" case, which the feed
 * uses when the field is missing and the game itself draws white.
 */
const TEAMMATE_COLORS = ['#88cef5', '#009e80', '#f1e441', '#e6802a', '#bd2c96'] as const

function teammateColor(colorIndex: number): string {
  return TEAMMATE_COLORS[colorIndex] ?? '#ffffff'
}

// Sized for reading at a glance from a stream, not for looking neat in the file.
const SCORE_ICON = 'h-4 w-4 shrink-0 text-white/90'

/** The K / A / D marks the cards were designed with. */
function ScoreGlyph({ kind }: { kind: 'kills' | 'assists' | 'deaths' }) {
  if (kind === 'kills') return <svg className={SCORE_ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <circle cx="12" cy="12" r="7" />
    <line x1="12" y1="2" x2="12" y2="6" /><line x1="12" y1="18" x2="12" y2="22" />
    <line x1="2" y1="12" x2="6" y2="12" /><line x1="18" y1="12" x2="22" y2="12" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" />
  </svg>

  if (kind === 'assists') return <svg className={SCORE_ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="5" y1="19" x2="15" y2="9" />
    <polyline points="11 9 15 9 15 13" />
    <line x1="19" y1="19" x2="9" y2="9" />
    <polyline points="13 9 9 9 9 13" />
  </svg>

  return <svg className={SCORE_ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3a7 7 0 0 0-7 7c0 2.6 1.4 4.8 3.5 6v3h7v-3c2.1-1.2 3.5-3.4 3.5-6a7 7 0 0 0-7-7z" />
    <circle cx="9.5" cy="10.5" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="10.5" r="1.3" fill="currentColor" stroke="none" />
    <path d="M10 19v2M12 19v2M14 19v2" />
  </svg>
}

/**
 * One player card, in the CT or T design.
 *
 * The two designs are the same card mirrored: the counter-terrorist card reads
 * portrait, name/score/weapons, then health and money at the right edge; the
 * terrorist card puts the face on the right and the numbers on the left. The
 * gradient, the specular line and the portrait that overhangs the top edge are
 * .rada-player-card / .rada-card-* in RadaPanel.css. Armour comes from the
 * project's own kevlar and kevlar_helmet icons, and the name is drawn in the
 * colour the player was actually given in game.
 */
function PlayerCard({ player }: { player: RadarPlayer }) {
  const weapons = player.weapons
  const active = weapons?.active ?? ''
  const primary = weapons?.primary || (active && active !== 'knife' && active !== weapons?.secondary ? active : '')
  const secondary = weapons?.secondary || ''
  const knife = weapons?.melee?.[0] || 'knife'
  const utilities = (weapons?.utilities ?? []).slice(0, 4)
  const stats = player.stats
  const name = player.name || `#${player.entityIndex}`
  const mirrored = player.team === 'T'
  const tone = player.team === 'T' ? 'rada-card-t' : player.team === 'CT' ? 'rada-card-ct' : 'rada-card-other'
  const healthTone = player.health > 50 ? 'text-[#96ed24]' : player.health > 20 ? 'text-[#facc15]' : 'text-[#f87171]'

  const health = <span className={`rada-hud-shadow font-mono text-[22px] font-bold leading-none tabular-nums ${healthTone}`} title={`${player.health} health`}>
    {player.health}
  </span>

  // The kevlar and kevlar_helmet icons are the game's own: the second one already
  // carries the vest, so a helmeted player shows only that, as the Armory does.
  const armour = player.armor > 0
    ? <Glyph name={player.hasHelmet ? 'kevlar_helmet' : 'kevlar'} height={14} active />
    : null

  const defuser = player.hasDefuser ? <Glyph name="defuser" height={15} active /> : null
  const bomb = player.carryingBomb ? <Glyph name="c4" height={15} active={active === 'c4'} /> : null

  const utility = [
    ...utilities.map((name, index) => <Glyph key={`${name}-${index}`} name={name} height={15} active={name === active} />),
    ...(bomb ? [bomb] : []),
    ...(defuser ? [defuser] : []),
  ]

  const numbers = <div className={[
    'flex h-full shrink-0 flex-col justify-between py-2',
    mirrored ? 'items-start pl-3.5 pr-1' : 'items-end pl-1 pr-3.5',
  ].join(' ')}>
    <div className="flex items-center gap-1.5 pt-0.5 leading-none">
      {mirrored ? <>{health}{armour}</> : <>{armour}{health}</>}
    </div>
    <div className="rada-hud-shadow font-mono text-[17px] font-semibold leading-none tabular-nums text-[#fcf54c]">${player.money}</div>
    <div className={`flex h-[16px] items-end gap-1.5 ${mirrored ? '' : 'justify-end'}`}>{utility}</div>
  </div>

  const identity = <div className={[
    'flex h-full min-w-0 flex-1 flex-col justify-between py-2',
    mirrored ? 'items-end pl-2 pr-3' : 'items-start pl-3 pr-2',
  ].join(' ')}>
    {/* The name owns the column, so a long one ellipses at the column's edge
        instead of running under the health and money block beside it. */}
    <div
      className={`rada-hud-shadow w-full min-w-0 truncate pt-0.5 text-[19px] font-semibold leading-none ${mirrored ? 'text-right' : ''}`}
      style={{ color: teammateColor(player.colorIndex) }}
      title={`${name} · colour ${player.colorIndex}`}
    >{name}</div>

    <div className={`rada-hud-shadow flex w-full items-center gap-2.5 font-mono text-[14px] font-medium leading-none text-white ${mirrored ? 'justify-end' : ''}`}>
      <span className="flex items-center gap-1" title="Kills"><ScoreGlyph kind="kills" />{stats ? stats.kills : '—'}</span>
      <span className="flex items-center gap-1" title="Assists"><ScoreGlyph kind="assists" />{stats ? stats.assists : '—'}</span>
      <span className="flex items-center gap-1" title="Deaths"><ScoreGlyph kind="deaths" />{stats ? stats.deaths : '—'}</span>
    </div>

    <div className={`flex h-[24px] w-full items-end gap-1 ${mirrored ? 'justify-end' : ''}`}>
      {primary && <Glyph name={primary} height={24} maxWidth={84} active={active === primary} />}
      {secondary && <Glyph name={secondary} height={13} maxWidth={26} active={active === secondary} />}
      <Glyph name={knife} height={13} maxWidth={26} active={active === knife} />
    </div>
  </div>

  const face = <div className="relative h-full w-[114px] shrink-0">
    <div className={[
      'pointer-events-none absolute bottom-0 h-[132px] w-[136px] overflow-hidden',
      mirrored ? '-right-1 rounded-br-[20px]' : '-left-1 rounded-bl-[20px]',
    ].join(' ')}>
      {player.model && <AgentPortrait key={player.model} model={player.model} />}
    </div>
  </div>

  return <li className={['rada-player-card', tone, player.isDead ? 'is-dead' : ''].join(' ')}>
    <span className="rada-card-gloss" aria-hidden="true" />
    {mirrored ? <>{numbers}{identity}{face}</> : <>{face}{identity}{numbers}</>}
  </li>
}

type BoardPoint = { x: number; y: number }

/**
 * Eases the drawn positions toward the feed's, so a 10 Hz feed reads as motion
 * instead of dots stepping across the board. A new key snaps into place; a key
 * that leaves the board is dropped rather than drifting.
 *
 * The eased map lives in refs and the marker nodes are written directly, the
 * same way LineSidebar eases its items. The earlier version kept the eased
 * positions in React state, so every animation frame re-rendered the whole
 * stage - two rosters of glass cards, their glyph images and the board - for as
 * long as anyone was moving. Between frames a marker only changes left/top, so
 * that is now the only thing touched.
 */
function useEasedMarkers(targets: Map<number, BoardPoint>) {
  const nodesRef = useRef(new Map<number, HTMLElement>())
  const shownRef = useRef(new Map<number, BoardPoint>())
  const targetsRef = useRef(targets)
  const frameRef = useRef(0)
  const lastRef = useRef(0)

  const place = useCallback((node: HTMLElement, point: BoardPoint) => {
    node.style.left = `${point.x * 100}%`
    node.style.top = `${point.y * 100}%`
  }, [])

  /**
   * Marker callback ref. A marker that already has a position is placed the
   * moment it mounts; a brand new one is placed by the next frame, which the
   * effect below schedules before the browser paints.
   */
  const register = useCallback((key: number, node: HTMLElement | null) => {
    if (!node) {
      nodesRef.current.delete(key)
      return
    }

    nodesRef.current.set(key, node)

    const point = shownRef.current.get(key)
    if (point) place(node, point)
  }, [place])

  useEffect(() => {
    targetsRef.current = targets

    // A new feed frame wakes the ease if it had settled.
    if (frameRef.current !== 0) return

    lastRef.current = 0

    function step(time: number) {
      const previous = lastRef.current
      const delta = Math.min(80, time - (previous || time))
      lastRef.current = time

      let moving = false
      const shown = shownRef.current
      const active = targetsRef.current

      for (const [key, target] of active) {
        const node = nodesRef.current.get(key)
        const current = shown.get(key)

        if (!current) {
          shown.set(key, target)
          if (node) place(node, target)
          moving = true
          continue
        }

        const dx = target.x - current.x
        const dy = target.y - current.y

        if (Math.abs(dx) < 0.0004 && Math.abs(dy) < 0.0004) {
          // Snap the last fraction of a pixel so a settled marker is exact.
          if (current.x !== target.x || current.y !== target.y) {
            shown.set(key, target)
            if (node) place(node, target)
          }
          continue
        }

        // Frame-rate independent exponential ease: most of the gap closes in
        // about a tenth of a second, without overshooting the real position.
        const t = 1 - Math.exp(-delta / 45)
        const next = { x: current.x + dx * t, y: current.y + dy * t }
        shown.set(key, next)
        if (node) place(node, next)
        moving = true
      }

      // A player who left the board is dropped rather than drifting.
      for (const key of shown.keys()) {
        if (!active.has(key)) shown.delete(key)
      }

      frameRef.current = moving ? requestAnimationFrame(step) : 0
    }

    frameRef.current = requestAnimationFrame(step)
  }, [targets, place])

  useEffect(() => () => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current)
    frameRef.current = 0
  }, [])

  return register
}

/**
 * The stage: counter-terrorists left, the radar in the middle, terrorists right,
 * as the frame lays them out. Calibration and art are loaded per map and cached
 * by the browser; the marker transform is the prototype's (a leaf pointing where
 * the player looks, 315° of shape offset plus 270° of engine yaw), kept because
 * it is what already lined up against CS2's own radar art.
 */
function RadarStage({ players, map, bomb }: { players: RadarPlayer[]; map: string | undefined; bomb: RadarBomb | null }) {
  const slug = mapSlugOf(map)
  const [calibration, setCalibration] = useState<MapCalibration | null>(null)
  const [artAvailable, setArtAvailable] = useState(false)
  // Names on the board cover the map art around every marker; the switch under
  // the board turns them off without hiding the markers themselves.
  const [showNames, setShowNames] = useState(true)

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

  const registerMarker = useEasedMarkers(targets)

  const markers = roster.map((player) => {
    if (!targets.has(player.entityIndex)) return null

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
      ref={(node) => { registerMarker(player.entityIndex, node) }}
      title={!calibration && coordinate ? `${label} · ${coordinate}` : label}
    >
      <span
        className={`rada-marker side-${side}${player.isDead ? ' is-dead' : ''}`}
        style={{ transform: `translate(-50%, -50%)${rotation}` }}
      />
      {showNames && <span className="rada-marker-name">{label}</span>}
    </span>
  })

  const bombMarker = targets.has(BOMB_BOARD_KEY)
    ? <span className="rada-bomb" ref={(node) => { registerMarker(BOMB_BOARD_KEY, node) }} title="C4" />
    : null

  // Radar art without its calibration file would put relative markers on a map
  // image, so the board is plain unless both are there.
  const boardArt = artAvailable && calibration !== null
  const located = markers.some((marker) => marker !== null)

  return <section className="rada-stage mt-4 grid items-start gap-5 p-6 xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)_minmax(0,360px)]">
    {/* The map sits behind the glass as a blurred wash, so the panel reads as a
        sheet over the map rather than a grey box beside it. Without art there is
        nothing to show through, and the stage keeps its plain dark fill. */}
    {artAvailable && slug && <div className="rada-stage-map" style={{ backgroundImage: `url(/data/${slug}/radar.png)` }} aria-hidden="true" />}
    {/* The portrait overhangs its card by 30px, so each roster keeps that much
        air above a card: without it one face would sit on the card behind it. */}
    <ul className="order-2 flex flex-col gap-[32px] pt-[30px] xl:order-none" aria-label="Counter-Terrorists">
      {counterTerrorists.map((player) => <PlayerCard key={player.entityIndex} player={player} />)}
    </ul>

    <div className="relative order-1 mx-auto w-full max-w-[720px] xl:order-none">
      <div className={`rada-board relative aspect-square w-full${boardArt ? '' : ' rada-board-plain'}`}>
        {boardArt && <img className="absolute inset-0 h-full w-full object-contain" src={`/data/${slug}/radar.png`} alt={`${slug} radar`} decoding="async" />}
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

      <label className="rada-toggle rada-map-toggle">
        <input
          type="checkbox"
          checked={showNames}
          onChange={() => { setShowNames((current) => !current) }}
        />
        <span className="rada-toggle-track" aria-hidden="true"><span className="rada-toggle-thumb" /></span>
        <span className="rada-toggle-label">Names on map {showNames ? 'on' : 'off'}</span>
      </label>
    </div>

    <ul className="order-3 flex flex-col gap-[32px] pt-[30px] xl:order-none" aria-label="Terrorists">
      {terrorists.map((player) => <PlayerCard key={player.entityIndex} player={player} />)}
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
          <TeamCount side="T" count={state?.summary?.teamCounts.T ?? 0} />
          <TeamCount side="CT" count={state?.summary?.teamCounts.CT ?? 0} />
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
