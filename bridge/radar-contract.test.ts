// Rada feed contract: the Bridge is the only reader of the document the native
// component writes, so "what counts as a feed" lives here. A stale source has
// to say STALE, and an unenrolled emitter has to be refuseable - otherwise
// the administrator boundary is only as strong as a file on disk.

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { FeedRejection, RadarSnapshot } from './radar-feed.ts'
import {
  RADAR_SCHEMA_VERSION,
  RADAR_STALE_MS,
  feedHealth,
  readLatestRadarSnapshot,
  radarStateDirectories,
  summarizeFeed,
  validateRadarSnapshot,
} from './radar-feed.ts'

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0)

function snapshotOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: RADAR_SCHEMA_VERSION,
    seq: 7,
    observedAtUtc: new Date(NOW).toISOString(),
    emitterPid: 4242,
    agent: 'agent-token-for-this-session',
    map: 'de_dust2',
    localTeam: 'CT',
    players: [
      {
        entityIndex: 501,
        name: 'Alice',
        steamId: '710000000000000001',
        team: 'CT',
        colorIndex: 0,
        health: 100,
        model: 'ctm_fbi_varianta',
        position: { x: 1024.5, y: -40.25 },
        eyeYaw: 90,
        armor: 100,
        money: 1700,
        hasHelmet: true,
        hasDefuser: false,
        weapons: { primary: 'ak47', secondary: 'usps', active: 'ak47', melee: ['knife'], utilities: ['c4'] },
      },
      {
        entityIndex: 601,
        name: 'Bob',
        steamId: '710000000000000002',
        team: 'T',
        colorIndex: 1,
        health: 0,
        model: 'tm_bomb_varianta',
        position: { x: 900, y: 12 },
        carryingBomb: true,
      },
    ],
    bomb: { kind: 'carried', entityIndex: 700, position: { x: 900, y: 12 }, ticking: false },
    ...overrides,
  }
}

/** Asserts the document parsed, then hands back the typed snapshot. */
function parse(overrides: Record<string, unknown> = {}): RadarSnapshot {
  const validated = validateRadarSnapshot(snapshotOf(overrides))
  assert.equal(validated.ok, true, JSON.stringify(validated))
  if (!validated.ok) throw new Error('unreachable')
  return validated.snapshot
}

/** Asserts the document was refused, and returns the reason for the log. */
function rejectedDocument(overrides: Record<string, unknown>): FeedRejection {
  const validated = validateRadarSnapshot(snapshotOf(overrides))
  assert.equal(validated.ok, false, JSON.stringify(validated))
  if (validated.ok) throw new Error('expected rejection')
  return validated.rejection
}

describe('radar snapshot validation', () => {
  it('accepts a full document and keeps both teams', () => {
    const snapshot = parse()
    assert.equal(snapshot.emitterPid, 4242)
    assert.equal(snapshot.players.length, 2)
    assert.equal(snapshot.players[0].weapons.primary, 'ak47')
    assert.equal(snapshot.players[0].weapons.utilities.join(','), 'c4')
  })

  it('marks a player with no health as dead, which is what the radar renders', () => {
    const snapshot = parse()
    assert.equal(snapshot.players[0].isDead, false)
    assert.equal(snapshot.players[1].isDead, true)
  })

  it('carries the bomb state through', () => {
    const snapshot = parse()
    assert.equal(snapshot.bomb?.kind, 'carried')
    assert.equal(snapshot.bomb?.ticking, false)
    assert.equal(snapshot.players[1].carryingBomb, true)
  })

  it('rejects a document that is not an object, or names another version', () => {
    for (const bad of [null, 'x', [], 7]) {
      assert.equal(validateRadarSnapshot(bad).ok, false)
    }

    assert.equal(validateRadarSnapshot(snapshotOf({ schemaVersion: RADAR_SCHEMA_VERSION + 1 })).ok, false)
    assert.equal(validateRadarSnapshot(snapshotOf({ schemaVersion: undefined })).ok, false)
  })

  it('rejects a snapshot that cannot name its emitter', () => {
    // Without emitterPid + agent the Bridge cannot tell an enrolled observer
    // process from a file a previous match left behind.
    assert.equal(validateRadarSnapshot(snapshotOf({ emitterPid: 0 })).ok, false)
    assert.equal(validateRadarSnapshot(snapshotOf({ emitterPid: 'x' })).ok, false)
    assert.equal(validateRadarSnapshot(snapshotOf({ agent: '' })).ok, false)
    assert.equal(validateRadarSnapshot(snapshotOf({ players: undefined })).ok, false)
    assert.equal(validateRadarSnapshot(snapshotOf({ observedAtUtc: 'not a time' })).ok, false)
  })

  it('degrades one unreadable player field instead of blanking the match', () => {
    // A blank radar is exactly what an operator would misread as "no players".
    const snapshot = parse({ players: [{ entityIndex: 9, name: 42, team: 'ghost', health: 'cold', weapons: null }] })
    const player = snapshot.players[0]

    assert.equal(player.name, '')
    assert.equal(player.team, 'none')
    assert.equal(player.health, 0)
    assert.equal(player.position, null)
    assert.deepEqual(player.weapons.melee, [])
  })

  it('keeps an out-of-range colour index inside the palette', () => {
    const snapshot = parse({ players: [{ entityIndex: 1, colorIndex: 99 }, { entityIndex: 2, colorIndex: -5 }] })
    assert.equal(snapshot.players[0].colorIndex, 5)
    assert.equal(snapshot.players[1].colorIndex, 0)
  })

  it('normalises an unparseable observedAt to a rejection, not to "now"', () => {
    // Clamping a bad timestamp to now would make a broken feed look fresh.
    assert.equal(rejectedDocument({ observedAtUtc: 'garbage' }).reason, 'observedAtUtc is not a parseable timestamp')
  })
})

describe('feed health', () => {
  it('calls a fresh feed live', () => {
    const health = feedHealth(parse(), NOW + 200)
    assert.equal(health.state, 'LIVE')
    assert.equal(health.playerCount, 2)
  })

  it('calls a dead feed stale, never empty', () => {
    const health = feedHealth(parse(), NOW + RADAR_STALE_MS + 5_000)
    assert.equal(health.state, 'STALE')
    assert.match(health.message, /not refreshed for \d+s/)
  })

  it('distinguishes "not started" from "rejected", and says why', () => {
    assert.equal(feedHealth(null, NOW).state, 'OFF')

    const failed = feedHealth(null, NOW, { reason: 'missing or invalid emitterPid' })
    assert.equal(failed.state, 'FAILED')
    assert.equal(failed.detail, 'missing or invalid emitterPid')
  })
})

describe('observation symmetry', () => {
  it('counts both sides from one feed', () => {
    const summary = summarizeFeed(parse())

    assert.deepEqual(summary.teamCounts, { T: 1, CT: 1, other: 0 })
    assert.equal(summary.bothTeamsObserved, true)
    assert.equal(summary.positionedCount, 2)
    assert.equal(summary.map, 'de_dust2')
  })

  it('reports a one-sided feed as a fault, not as a match state', () => {
    const summary = summarizeFeed(parse({ players: [{ entityIndex: 1, team: 'CT' }, { entityIndex: 2, team: 'CT' }] }))

    assert.equal(summary.bothTeamsObserved, false)
    assert.deepEqual(summary.teamCounts, { T: 0, CT: 2, other: 0 })
  })

  it('counts players named for neither side separately', () => {
    const summary = summarizeFeed(parse({
      players: [{ entityIndex: 1, team: 'spectator' }, { entityIndex: 2, team: 'none' }, { entityIndex: 3, team: 'T' }],
    }))

    assert.deepEqual(summary.teamCounts, { T: 1, CT: 0, other: 2 })
  })
})

describe('state directory layout', () => {
  it('keeps radar documents out of the DLL status scan', () => {
    // The Bridge decides "is a game running" from cs2-<pid>.status. Radar
    // publishes state-<pid>.json in its own directory, so a radar process
    // cannot keep the Bridge alive by pretending to be an injected DLL.
    const localRoot = path.join(os.tmpdir(), `n1ssan-local-${process.pid}`)
    const tempRoot = path.join(os.tmpdir(), `n1ssan-temp-${process.pid}`)
    const [local, temp] = radarStateDirectories({ LOCALAPPDATA: localRoot } as NodeJS.ProcessEnv, tempRoot, tempRoot)

    assert.ok(local.includes('n1ssan'))
    assert.ok(local.endsWith('radar'))
    assert.ok(!local.includes('status'))
    assert.equal(temp, path.join(tempRoot, 'n1ssan', 'radar'))
    assert.notEqual(local, temp)
  })

  it('reads the newest state file, and reports a corrupt one as a rejection', () => {
    const root = path.join(os.tmpdir(), `n1ssan-radar-roundtrip-${process.pid}`)
    const directory = path.join(root, 'n1ssan', 'radar')
    mkdirSync(directory, { recursive: true })

    try {
      const first = { ...snapshotOf(), seq: 1, observedAtUtc: new Date(NOW - 1000).toISOString() }
      const second = { ...snapshotOf(), seq: 2, observedAtUtc: new Date(NOW).toISOString() }
      writeFileSync(path.join(directory, 'state-4242.json'), JSON.stringify(first), 'utf8')

      let read = readLatestRadarSnapshot([directory])
      assert.equal(read.snapshot?.seq, 1)
      assert.equal(read.emitterPid, 4242)

      writeFileSync(path.join(directory, 'state-4242.json'), JSON.stringify(second), 'utf8')
      read = readLatestRadarSnapshot([directory])
      assert.equal(read.snapshot?.seq, 2, 'the newer observedAt wins')

      // A half-written file must not be read as an empty match.
      writeFileSync(path.join(directory, 'state-4242.json'), '{"schemaVersion":1,"seq":3', 'utf8')
      read = readLatestRadarSnapshot([directory])
      assert.equal(read.snapshot, null)
      assert.equal(read.rejection?.reason, 'state document is not readable JSON')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('treats a directory that does not exist as no feed', () => {
    const read = readLatestRadarSnapshot([path.join(os.tmpdir(), `n1ssan-absent-${process.pid}`)])
    assert.equal(read.snapshot, null)
    assert.equal(read.emitterPid, null)
    assert.equal(read.rejection, null)
  })
})
