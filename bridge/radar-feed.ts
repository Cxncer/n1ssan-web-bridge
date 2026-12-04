/**
 * Rada feed ingestion.
 *
 * The native Rada component publishes what it observed as one small document
 * under %LOCALAPPDATA%\n1ssan\radar\state-<pid>.json, written by atomic replace
 * exactly like the DLL's status record. The Bridge is the only reader: it
 * validates the document, decides whether the feed is alive, and republishes it
 * over SSE. Keeping the file handoff - rather than the prototype's own WebSocket
 * relay - means one ingest path, no second server, and no extra dependency in
 * either project.
 */

import { parseStatusRecord, statusDirectories } from './diagnostics.ts'
import { readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Version this Bridge can read. Newer documents are rejected, not repaired. */
export const RADAR_SCHEMA_VERSION = 1
/** A 10 Hz feed older than this has stopped, whatever it claims. */
export const RADAR_STALE_MS = 3_000
/** The radar process refreshes its status line at most once a second. */
export const RADAR_STATUS_STALE_MS = 5_000

export type RadarTeam = 'T' | 'CT' | 'none' | 'spectator'

export type RadarPlayer = {
  entityIndex: number
  name: string
  steamId: string
  team: RadarTeam
  colorIndex: number
  health: number
  isDead: boolean
  model: string
  position: { x: number; y: number } | null
  eyeYaw: number | null
  armor: number
  money: number
  hasHelmet: boolean
  hasDefuser: boolean
  weapons: {
    primary: string
    secondary: string
    active: string
    melee: string[]
    utilities: string[]
  }
  carryingBomb: boolean
  /** Scoreboard totals, or null when the component could not read them. */
  stats: { kills: number; deaths: number; assists: number } | null
}

export type RadarBomb = {
  kind: 'carried' | 'planted'
  entityIndex: number
  position: { x: number; y: number } | null
  planted: boolean
  ticking: boolean
  defused: boolean
  fuseSeconds: number | null
}

export type RadarSnapshot = {
  schemaVersion: number
  seq: number
  observedAtUtc: string
  observedAtMs: number
  emitterPid: number
  /** Session that enrolled this emitter; matched against the login store. */
  agent: string
  map: string
  localTeam: RadarTeam | null
  players: RadarPlayer[]
  bomb: RadarBomb | null
}

export type FeedHealth =
  | { state: 'OFF'; message: string }
  | { state: 'STARTING'; message: string }
  | { state: 'LIVE'; message: string; feedAgeMs: number; playerCount: number }
  | { state: 'STALE'; message: string; feedAgeMs: number }
  | { state: 'FAILED'; message: string; detail: string }

export type FeedRejection = { reason: string; detail?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

function statsOf(value: unknown): { kills: number; deaths: number; assists: number } | null {
  if (!isRecord(value)) return null
  const { kills, deaths, assists } = value
  if (typeof kills !== 'number' || typeof deaths !== 'number' || typeof assists !== 'number') return null
  if (!Number.isFinite(kills) || !Number.isFinite(deaths) || !Number.isFinite(assists)) return null
  return { kills, deaths, assists }
}

function positionOf(value: unknown): { x: number; y: number } | null {
  if (!isRecord(value)) return null
  const x = value.x
  const y = value.y
  if (typeof x !== 'number' || typeof y !== 'number') return null
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

/**
 * Validates one snapshot document.
 *
 * Structural only, and strict about the parts that decide whether a feed is
 * real: a non-object, an unknown `schemaVersion`, a missing `emitterPid`, or a
 * non-array `players` is a rejection, never a best-effort read. Player fields
 * degrade to defaults, because one unreadable weapon must not blank a whole
 * match - and a blank radar is exactly what an operator would misread as
 * "no players".
 */
export function validateRadarSnapshot(value: unknown): { ok: true; snapshot: RadarSnapshot } | { ok: false; rejection: FeedRejection } {
  if (!isRecord(value)) return { ok: false, rejection: { reason: 'document is not an object' } }

  const version = numberOr(value.schemaVersion, NaN)
  if (version !== RADAR_SCHEMA_VERSION) {
    return { ok: false, rejection: { reason: `unsupported schemaVersion ${String(value.schemaVersion)}` } }
  }

  const emitterPid = numberOr(value.emitterPid, 0)
  if (!Number.isInteger(emitterPid) || emitterPid <= 0) {
    // Without the emitting pid the Bridge cannot tell an enrolled observer
    // process from a stray file left by a previous session.
    return { ok: false, rejection: { reason: 'missing or invalid emitterPid' } }
  }

  const agent = stringOr(value.agent, '')
  if (!agent) return { ok: false, rejection: { reason: 'missing emitter agent token' } }

  if (!Array.isArray(value.players)) {
    return { ok: false, rejection: { reason: 'players is not an array' } }
  }

  const observedAtMs = Date.parse(stringOr(value.observedAtUtc, ''))
  if (!Number.isFinite(observedAtMs)) {
    return { ok: false, rejection: { reason: 'observedAtUtc is not a parseable timestamp' } }
  }

  const teamOf = (raw: unknown): RadarTeam =>
    raw === 'T' || raw === 'CT' || raw === 'none' || raw === 'spectator' ? (raw as RadarTeam) : 'none'

  const players: RadarPlayer[] = []
  for (const rawPlayer of value.players) {
    if (!isRecord(rawPlayer)) continue

    const weapons = isRecord(rawPlayer.weapons) ? rawPlayer.weapons : {}
    const list = (raw: unknown): string[] =>
      Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []

    players.push({
      entityIndex: numberOr(rawPlayer.entityIndex, -1),
      name: stringOr(rawPlayer.name, ''),
      steamId: stringOr(rawPlayer.steamId, ''),
      team: teamOf(rawPlayer.team),
      colorIndex: Math.max(0, Math.min(5, numberOr(rawPlayer.colorIndex, 5))),
      health: numberOr(rawPlayer.health, 0),
      isDead: numberOr(rawPlayer.health, 0) <= 0,
      model: stringOr(rawPlayer.model, ''),
      position: positionOf(rawPlayer.position),
      eyeYaw:
        typeof rawPlayer.eyeYaw === 'number' && Number.isFinite(rawPlayer.eyeYaw)
          ? rawPlayer.eyeYaw
          : null,
      armor: numberOr(rawPlayer.armor, 0),
      money: numberOr(rawPlayer.money, 0),
      hasHelmet: rawPlayer.hasHelmet === true,
      hasDefuser: rawPlayer.hasDefuser === true,
      weapons: {
        primary: stringOr(weapons.primary, ''),
        secondary: stringOr(weapons.secondary, ''),
        active: stringOr(weapons.active, ''),
        melee: list(weapons.melee),
        utilities: list(weapons.utilities),
      },
      carryingBomb: rawPlayer.carryingBomb === true,
      stats: statsOf(rawPlayer.stats),
    })
  }

  let bomb: RadarBomb | null = null
  if (isRecord(value.bomb)) {
    bomb = {
      kind: value.bomb.planted === true || value.bomb.kind === 'planted' ? 'planted' : 'carried',
      entityIndex: numberOr(value.bomb.entityIndex, -1),
      position: positionOf(value.bomb.position),
      planted: value.bomb.planted === true,
      ticking: value.bomb.ticking === true,
      defused: value.bomb.defused === true,
      fuseSeconds:
        typeof value.bomb.fuseSeconds === 'number' && Number.isFinite(value.bomb.fuseSeconds)
          ? value.bomb.fuseSeconds
          : null,
    }
  }

  return {
    ok: true,
    snapshot: {
      schemaVersion: RADAR_SCHEMA_VERSION,
      seq: numberOr(value.seq, 0),
      observedAtUtc: new Date(observedAtMs).toISOString(),
      observedAtMs,
      emitterPid,
      agent,
      map: stringOr(value.map, ''),
      localTeam: value.localTeam == null ? null : teamOf(value.localTeam),
      players,
      bomb,
    },
  }
}

/**
 * How many of each side a feed carries, and whether the observation is symmetric.
 * Rada must see both sides from one feed: a snapshot that names a team for only
 * one half of the players is a scanner or schema fault, not a match state, and
 * this is what the Diagnostics panel reports when the radar looks lopsided.
 */
export function summarizeFeed(snapshot: RadarSnapshot): {
  playerCount: number
  teamCounts: { T: number; CT: number; other: number }
  bothTeamsObserved: boolean
  positionedCount: number
  map: string
} {
  const teamCounts = { T: 0, CT: 0, other: 0 }
  let positioned = 0

  for (const player of snapshot.players) {
    if (player.team === 'T') teamCounts.T += 1
    else if (player.team === 'CT') teamCounts.CT += 1
    else teamCounts.other += 1
    if (player.position) positioned += 1
  }

  return {
    playerCount: snapshot.players.length,
    teamCounts,
    bothTeamsObserved: teamCounts.T > 0 && teamCounts.CT > 0,
    positionedCount: positioned,
    map: snapshot.map,
  }
}

/**
 * Feed liveness, on the same rule as the DLL status record: a dead source says
 * STALE, never "no players".
 */
export function feedHealth(
  snapshot: RadarSnapshot | null,
  now: number,
  lastRejection?: FeedRejection | null,
): FeedHealth {
  if (!snapshot) {
    if (lastRejection) {
      return { state: 'FAILED', message: 'Rada feed document was rejected', detail: lastRejection.reason }
    }
    return { state: 'OFF', message: 'No Rada feed: the component is not running or never enrolled' }
  }

  const feedAgeMs = now - snapshot.observedAtMs

  if (feedAgeMs > RADAR_STALE_MS) {
    return { state: 'STALE', message: `Rada feed has not refreshed for ${Math.round(feedAgeMs / 1000)}s`, feedAgeMs }
  }

  return {
    state: 'LIVE',
    message: 'Rada feed is current',
    feedAgeMs,
    playerCount: snapshot.players.length,
  }
}

/**
 * Radar's own status directory. Deliberately separate from the DLL's
 * `%LOCALAPPDATA%\n1ssan\status`, so a radar process is never mistaken for an
 * injected n1ssan-dll by the existing `cs2-<pid>.status` scan.
 */
export function radarStateDirectories(
  env: NodeJS.ProcessEnv = process.env,
  tempDirectory: string = os.tmpdir(),
  homeDirectory: string = os.homedir(),
): string[] {
  const local = env.LOCALAPPDATA ?? path.join(homeDirectory, 'AppData', 'Local')
  return [
    path.join(local, 'n1ssan', 'radar'),
    path.join(tempDirectory, 'n1ssan', 'radar'),
  ]
}

/** Reads the newest radar state document. Returns the emitter pid it came from. */
export function readLatestRadarSnapshot(
  directories: string[] = radarStateDirectories(),
): {
  snapshot: RadarSnapshot | null
  emitterPid: number | null
  rejection: FeedRejection | null
} {
  let newest: RadarSnapshot | null = null
  let rejection: FeedRejection | null = null
  let emitterPid: number | null = null

  for (const directory of directories) {
    let entries: string[]
    try {
      entries = readdirSync(directory)
    } catch {
      continue
    }

    for (const entry of entries) {
      const match = /^state-(\d+)\.json$/.exec(entry)
      if (!match) continue

      let parsed: unknown
      try {
        parsed = JSON.parse(readFileSync(path.join(directory, entry), 'utf8'))
      } catch {
        rejection = { reason: 'state document is not readable JSON' }
        continue
      }

      const validated = validateRadarSnapshot(parsed)
      if (!validated.ok) {
        rejection = validated.rejection
        continue
      }

      emitterPid = validated.snapshot.emitterPid
      if (!newest || validated.snapshot.observedAtMs > newest.observedAtMs) {
        newest = validated.snapshot
      }
    }
  }

  return { snapshot: newest, emitterPid, rejection }
}

/**
 * Rada's process publishes `radar-<pid>.status` in the DLL's status directory
 * using the existing protocol-2 line, so `parseStatusRecord` - already covered
 * by the status harness - is the reader. A live pid keeps the Bridge up, which
 * mirrors how a live DLL session does.
 */
export function readLatestRadarStatus(now = Date.now()): {
  record: ReturnType<typeof parseStatusRecord> | null
  stale: boolean
  pidAlive: boolean
} {
  let newest: ReturnType<typeof parseStatusRecord> | null = null
  let newestPid = 0

  for (const directory of statusDirectories()) {
    let entries: string[]
    try {
      entries = readdirSync(directory)
    } catch {
      continue
    }

    for (const entry of entries) {
      const match = /^radar-(\d+)\.status$/.exec(entry)
      if (!match) continue

      const pid = Number(match[1])
      if (!Number.isInteger(pid) || pid <= 0) continue

      let line: string
      try {
        line = readFileSync(path.join(directory, entry), 'utf8')
      } catch {
        continue
      }

      const record = parseStatusRecord(line.trim())
      if (!record || record.protocol !== 2) continue

      if (!newest || record.timestamp > newest.timestamp) {
        newest = record
        newestPid = pid
      }
    }
  }

  if (!newest) return { record: null, stale: true, pidAlive: false }

  let pidAlive = false
  try {
    process.kill(newestPid, 0)
    pidAlive = true
  } catch {
    pidAlive = false
  }

  // DllStatusRecord.timestamp is the string the record carried; parse it the
  // way classifyDllStatus does rather than trusting a local clock.
  const stampedAt = Date.parse(newest.timestamp)

  return {
    record: pidAlive ? newest : null,
    stale: !Number.isFinite(stampedAt) || now - stampedAt > RADAR_STATUS_STALE_MS,
    pidAlive,
  }
}
