import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  buildDiagnostics,
  classifyDllStatus,
  parseStatusRecord,
  readInjectorOutcome,
  readArmoryStatus,
  parseArmoryStatus,
  statusDirectories,
  worstCondition,
} from './diagnostics.ts'
import { armoryFailureCode } from '../src/shared/diagnostics.ts'

const NOW = Date.parse('2026-11-13T10:00:00Z')
const stamp = (offsetMs: number) => new Date(NOW + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z')

const v1 = `N1SSAN_STATUS|1|${stamp(0)}|4242|build-3|READY|reason=runtime_worker_heartbeat`
const v2 = `N1SSAN_STATUS|2|${stamp(0)}|4242|build-3|DEGRADED|reason=optional_glove_schema_unavailable signatures=11/11|code=W_OPTIONAL_FEATURE_UNAVAILABLE`

test('status record parsing accepts protocol 1 records without a code field', () => {
  const record = parseStatusRecord(v1)
  assert.ok(record)
  assert.equal(record?.protocol, 1)
  assert.equal(record?.reason, 'runtime_worker_heartbeat')
  assert.equal(record?.code, '')
})

test('status record parsing reads the protocol 2 classification code', () => {
  const record = parseStatusRecord(v2)
  assert.equal(record?.protocol, 2)
  assert.equal(record?.state, 'DEGRADED')
  assert.equal(record?.code, 'W_OPTIONAL_FEATURE_UNAVAILABLE')
})

test('status record parsing rejects unknown protocols and malformed records', () => {
  assert.equal(parseStatusRecord('N1SSAN_STATUS|3|2026-11-13T10:00:00Z|1|b|READY|reason=x'), null)
  assert.equal(parseStatusRecord('N1SSAN_STATUS|1|2026-11-13T10:00:00Z|0|b|READY|reason=x'), null)
  assert.equal(parseStatusRecord('not a status record'), null)
  assert.equal(parseStatusRecord('N1SSAN_STATUS|1|2026-11-13T10:00:00Z|7|b|READY|noreason'), null)
})

test('a live heartbeat classifies as READY', () => {
  const result = classifyDllStatus(parseStatusRecord(v1), NOW + 5_000)
  assert.equal(result.condition, 'READY')
  assert.equal(result.code, 'OK')
})

test('a degraded runtime keeps its optional-feature code', () => {
  const result = classifyDllStatus(parseStatusRecord(v2), NOW + 5_000)
  assert.equal(result.condition, 'DEGRADED')
  assert.equal(result.code, 'W_OPTIONAL_FEATURE_UNAVAILABLE')
})

test('an expired heartbeat is STALE, never READY', () => {
  const result = classifyDllStatus(parseStatusRecord(v1), NOW + 45_000)
  assert.equal(result.condition, 'STALE')
  assert.equal(result.code, 'W_STATUS_STALE')
})

test('FAILED stays terminal and maps its code to a next action', () => {
  const failed = parseStatusRecord(
    `N1SSAN_STATUS|2|${stamp(0)}|4242|build-3|FAILED|reason=minhook_load_failed|code=E_MINHOOK_LOAD`,
  )
  const result = classifyDllStatus(failed, NOW + 120_000)
  assert.equal(result.condition, 'FAILED')
  assert.equal(result.code, 'E_MINHOOK_LOAD')
  assert.match(result.action, /MinHook\.dll/)
})

test('a missing record is unknown, not a failure', () => {
  assert.equal(classifyDllStatus(null).condition, 'UNKNOWN')
  assert.equal(classifyDllStatus(null).code, 'W_STATUS_MISSING')
})

test('the document takes the worst source condition', () => {
  assert.equal(worstCondition(['READY', 'DEGRADED', 'STALE']), 'DEGRADED')
  assert.equal(worstCondition([]), 'READY')
})

test('the document classifies the whole runtime from its sources', () => {
  const document = buildDiagnostics({
    dll: parseStatusRecord(v2),
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 12, itemCount: 8 },
    nowMs: NOW + 2_000,
  })

  assert.equal(document.protocol, 2)
  assert.equal(document.condition, 'DEGRADED')
  assert.deepEqual(document.sources.map(source => source.id), ['dll', 'bridge', 'injector', 'armory', 'equipment'])
})

test('a dead Bridge is a failure with a Bridge code', () => {
  const document = buildDiagnostics({
    dll: null,
    bridge: { online: false, runtimeMode: 'armory', armoryRevision: 0, itemCount: 0 },
    nowMs: NOW,
  })

  assert.equal(document.condition, 'FAILED')
  assert.equal(document.sources.find(source => source.id === 'bridge')?.code, 'E_BRIDGE_UNAVAILABLE')
})

test('the injector outcome file is classified by the Bridge', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'n1ssan-injector-'))

  try {
    writeFileSync(
      path.join(directory, 'injector.json'),
      JSON.stringify({
        code: 'E_MODULE_REJECTED',
        ok: false,
        pid: 4242,
        message: 'CS2 unloaded the module',
        atUtc: '2026-11-13T10:00:00Z',
      }),
    )

    const outcome = readInjectorOutcome([directory])
    assert.equal(outcome?.code, 'E_MODULE_REJECTED')
    assert.equal(outcome?.message, 'CS2 unloaded the module')
    assert.equal(outcome?.updatedAt, '2026-11-13T10:00:00Z')

    const document = buildDiagnostics({
      dll: null,
      bridge: { online: true, runtimeMode: 'armory', armoryRevision: 1, itemCount: 0 },
      injectorOutcome: outcome,
      nowMs: NOW,
    })

    const injector = document.sources.find(source => source.id === 'injector')
    assert.equal(injector?.condition, 'FAILED')
    assert.equal(injector?.code, 'E_MODULE_REJECTED')
  }
  finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a missing injector outcome stays unknown', () => {
  assert.equal(readInjectorOutcome([path.join(tmpdir(), 'n1ssan-nonexistent-status')]), null)
})

test('Armory HTTP failures carry the shared taxonomy code', () => {
  assert.equal(armoryFailureCode(409, null), 'E_ARMORY_CONFLICT')
  assert.equal(armoryFailureCode(400, null), 'E_ARMORY_VALIDATION')
  assert.equal(armoryFailureCode(422, null), 'E_ARMORY_VALIDATION')
  assert.equal(armoryFailureCode(404, null), 'E_ARMORY_REJECTED')
  assert.equal(armoryFailureCode(0, null), 'E_ARMORY_UNAVAILABLE')
  assert.equal(armoryFailureCode(503, null), 'E_ARMORY_UNAVAILABLE')
  assert.equal(armoryFailureCode(409, 'E_CUSTOM'), 'E_CUSTOM')
})

test('status directories mirror the DLL and launcher lookup order', () => {
  const directories = statusDirectories(
    { LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
    'C:\\Temp',
    'C:\\Users\\test',
  )
  // path.join uses the platform separator, so build the expected values the
  // same way: the test must pass on the Linux CI runner as well as on Windows.
  assert.deepEqual(directories, [
    path.join('C:\\Users\\test\\AppData\\Local', 'n1ssan', 'status'),
    path.join('C:\\Temp', 'n1ssan', 'status'),
  ])
})

const armorySample = JSON.stringify({
  protocol: 1,
  generatedAt: stamp(0),
  processId: 4242,
  slots: [
    { team: 'CT', slot: 'rifle0', definition: 61, state: 'native', changes: 1, detail: 'native item rifle0 instance 01' },
    { team: 'CT', slot: 'secondary0', definition: 61, state: 'saved-slot', changes: 3, detail: 'saved armory selection secondary0 instance 02' },
    { team: 'T', slot: 'melee', definition: 515, state: 'foreign-item', changes: 2, detail: 'not an item in the active Armory profile' },
  ],
  counters: { restores: 2, restoreTimeouts: 1, attachReadbackFailures: 0, skippedEntities: 4 },
})

test('armory status parsing keeps known states and rejects other documents', () => {
  const document = parseArmoryStatus(armorySample)
  assert.ok(document)
  assert.equal(document?.slots.length, 3)
  assert.equal(document?.slots[1].state, 'saved-slot')
  assert.equal(document?.counters.restoreTimeouts, 1)

  const unknown = parseArmoryStatus(JSON.stringify({ protocol: 1, slots: [{ team: 'T', slot: 'melee', state: 'not-a-state' }] }))
  assert.equal(unknown?.slots[0].state, 'unknown')
  assert.equal(parseArmoryStatus('{'), null)
  assert.equal(parseArmoryStatus(JSON.stringify({ protocol: 2, slots: [] })), null)
})

test('diagnostics degrade when a slot is not painting an Armory item', () => {
  const document = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    armory: parseArmoryStatus(armorySample),
    nowMs: NOW,
  })

  const source = document.sources.find(entry => entry.id === 'armory')
  assert.equal(source?.condition, 'DEGRADED')
  assert.match(source?.message ?? '', /2 of 3 slots painted/)
  // The slot document travels with the response; the panel renders from it.
  assert.equal(document.armory?.slots.length, 3)
  assert.equal(document.armory?.slots[1].state, 'saved-slot')

  const healthy = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    armory: parseArmoryStatus(JSON.stringify({
      protocol: 1,
      generatedAt: stamp(0),
      processId: 4242,
      slots: [{ team: 'CT', slot: 'rifle0', definition: 61, state: 'saved-slot', changes: 1, detail: 'saved' }],
      counters: { restores: 1, restoreTimeouts: 0, attachReadbackFailures: 0, skippedEntities: 0 },
    })),
    nowMs: NOW,
  })
  assert.equal(healthy.sources.find(entry => entry.id === 'armory')?.condition, 'READY')
})

test('a slot report from a closed session is stale, not healthy', () => {
  const document = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    armory: parseArmoryStatus(armorySample),
    nowMs: NOW + 10 * 60_000,
  })

  const source = document.sources.find(entry => entry.id === 'armory')
  assert.equal(source?.condition, 'STALE')
  assert.equal(source?.code, 'W_STATUS_STALE')
  assert.match(source?.message ?? '', /10 min ago/)
})

test('untrusted offsets disable painting instead of writing to the wrong field', () => {
  const document = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    armory: parseArmoryStatus(JSON.stringify({
      protocol: 1,
      generatedAt: stamp(0),
      processId: 4242,
      buildId: 'armory-obsidian-3.0',
      slots: [],
      counters: { restores: 0, restoreTimeouts: 0, attachReadbackFailures: 0, skippedEntities: 0, drift: 0 },
      offsets: { checked: 28, applied: 20, unresolved: 8, coreTrusted: false, spawnTime: false },
    })),
    nowMs: NOW,
  })

  const source = document.sources.find(entry => entry.id === 'armory')
  assert.equal(source?.condition, 'DEGRADED')
  assert.match(source?.message ?? '', /Paint writes are disabled/)
})

test('drift and build identity reach the summary line', () => {
  const document = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    armory: parseArmoryStatus(JSON.stringify({
      protocol: 1,
      generatedAt: stamp(0),
      processId: 4242,
      buildId: 'armory-obsidian-3.0',
      slots: [
        { team: 'CT', slot: 'rifle0', definition: 60, state: 'saved-slot', changes: 2, detail: 'saved' },
        { team: 'T', slot: 'rifle0', definition: 7, state: 'native', changes: 1, detail: 'native' },
      ],
      counters: { restores: 1, restoreTimeouts: 0, attachReadbackFailures: 0, skippedEntities: 0, drift: 3 },
    })),
    nowMs: NOW,
  })

  const source = document.sources.find(entry => entry.id === 'armory')
  assert.equal(source?.condition, 'READY')
  assert.match(source?.message ?? '', /CT 1\/1 · T 1\/1/)
  assert.match(source?.message ?? '', /3 mid-match reverts re-applied/)
  assert.match(source?.message ?? '', /build armory-obsidian-3\.0/)
})

test('assignment coverage reports both files and warns when the native map is empty', () => {
  const healthy = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    equipment: { loadout: { T: 7, CT: 8 }, native: { T: 15, CT: 14 } },
    nowMs: NOW,
  })

  const source = healthy.sources.find(entry => entry.id === 'equipment')
  assert.equal(source?.condition, 'READY')
  assert.match(source?.message ?? '', /Loadout 15 \(CT 8 \/ T 7\)/)
  assert.match(source?.message ?? '', /native map 29 \(CT 14 \/ T 15\)/)

  const missingNative = buildDiagnostics({
    dll: null,
    bridge: { online: true, runtimeMode: 'armory', armoryRevision: 5, itemCount: 3 },
    equipment: { loadout: { T: 7, CT: 8 }, native: { T: 0, CT: 0 } },
    nowMs: NOW,
  })

  assert.equal(
    missingNative.sources.find(entry => entry.id === 'equipment')?.condition,
    'DEGRADED',
  )
})

test('armory status reader loads the published file and tolerates a missing directory', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'n1ssan-armory-'))
  try {
    writeFileSync(path.join(directory, 'armory-4242.json'), armorySample)
    writeFileSync(path.join(directory, 'cs2-4242.status'), 'ignored')

    const document = readArmoryStatus([directory])
    assert.equal(document?.processId, 4242)
    assert.equal(document?.slots.length, 3)

    assert.equal(readArmoryStatus([path.join(directory, 'missing')]), null)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
