import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { analyzeArmorySession, parseArmoryLog } from './log-replay.ts'

const fixture = readFileSync(
  path.join(import.meta.dirname, 'fixtures', 'armory-session.txt'),
  'utf8',
)

test('a captured session parses into the events it recorded', () => {
  const events = parseArmoryLog(fixture)
  const summary = analyzeArmorySession(events)

  assert.equal(summary.paints, 2)
  assert.equal(summary.restoreStarts, 1)
  assert.equal(summary.restoreCompletions, 1)
  assert.equal(summary.restoreTimeouts, 0)
  assert.equal(summary.readbackMisses, 1)
  assert.equal(summary.drifts, 1)
  assert.equal(summary.wedged, false)
  assert.deepEqual(summary.digest, { slots: 28, painted: 28, drift: 1 })
  assert.deepEqual(summary.reasons, [])
})

test('a restore that times out and never completes is reported as wedged', () => {
  const summary = analyzeArmorySession(parseArmoryLog([
    '[native-equipment] restoring 29 assignments for profile profile-a',
    '[native-equipment] restore timed out: equipped=0 failed=1; preserving saved map until a native selection changes',
    '[armory-apply] native-loadout live weapon def=61 team=CT paintKit=1377 (native item instance 000000000000003D)',
  ].join('\n')))

  assert.equal(summary.wedged, true)
  assert.equal(summary.restoreTimeouts, 1)
  assert.match(summary.reasons[0], /timed out and never completed/)
})

test('a timeout that a later restore recovers is not a wedge', () => {
  const summary = analyzeArmorySession(parseArmoryLog([
    '[native-equipment] restore timed out: equipped=0 failed=3; preserving saved map until a native selection changes',
    '[native-equipment] restoring 29 assignments for profile profile-a',
    '[native-equipment] restore complete: equipped=28 skipped=1',
  ].join('\n')))

  assert.equal(summary.wedged, false)
  assert.equal(summary.restoreCompletions, 1)
})

test('unrelated lines are ignored instead of skewing the counts', () => {
  const summary = analyzeArmorySession(parseArmoryLog([
    '[detect] pawn=0x000001 hp=100 signOn=6 bg=0',
    '[skin-regenerate] calling pRegenerateSkins weaponChanged=1',
    'random text from another feature',
  ].join('\n')))

  assert.equal(summary.paints, 0)
  assert.equal(summary.wedged, false)
  assert.equal(summary.digest, null)
})

test('a digest with unpainted slots and abandoned read-backs names both', () => {
  const summary = analyzeArmorySession(parseArmoryLog([
    '[attach] item AABBCCDD still missing its attachments after retries: stickers=0 charm=none',
    '[session-digest] slots=28 painted=24 drift=4 restores=3 timeouts=1 readback=1 skipped=9 offsetsUnresolved=0 build=armory-obsidian-3.0',
  ].join('\n')))

  assert.equal(summary.readbackGivenUp, 1)
  assert.equal(summary.reasons.length, 2)
  assert.match(summary.reasons[0], /4 of 28 slots were not painting/)
  assert.match(summary.reasons[1], /never read their stickers back/)
})
