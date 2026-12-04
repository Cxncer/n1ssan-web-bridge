// n1ssan Bridge / diagnostics
// One classification pass over every runtime status source so the Launcher,
// Bridge, and UI describe a fault with the same code and the same next action.
// The failure taxonomy is documented in failure-taxonomy.md at the project root.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

export const STATUS_PROTOCOL = 2
export const HEARTBEAT_TIMEOUT_MS = 30_000

export type DiagnosticCondition = 'READY' | 'DEGRADED' | 'STALE' | 'FAILED' | 'UNKNOWN'

export type DiagnosticCode =
  | 'OK'
  | 'W_STATUS_MISSING'
  | 'W_STATUS_STALE'
  | 'W_OPTIONAL_FEATURE_UNAVAILABLE'
  | 'W_STATUS_PROTOCOL'
  | 'E_STATUS_INVALID'
  | 'E_DLL_INIT_FAILED'
  | 'E_BRIDGE_UNAVAILABLE'

export type DllStatusRecord = {
  protocol: number
  timestamp: string
  processId: number
  buildId: string
  state: string
  reason: string
  code: string
}

export type DiagnosticSource = {
  // 'rada' is the administrator observation feed (bridge/radar-feed.ts). Added
  // per contracts.md §8: a new source means a new id here plus a producer.
  id: 'dll' | 'bridge' | 'injector' | 'armory' | 'equipment' | 'rada'
  label: string
  condition: DiagnosticCondition
  code: DiagnosticCode
  message: string
  action: string
  updatedAt: string | null
}

export type DiagnosticsDocument = {
  protocol: number
  generatedAt: string
  condition: DiagnosticCondition
  sources: DiagnosticSource[]
  // Present when the DLL published status/armory-<pid>.json for this session.
  armory?: ArmoryStatusDocument | null
}

const STATUS_FIELD_COUNT_V1 = 7
const STATUS_FIELD_COUNT_V2 = 8

export function parseStatusRecord(line: string): DllStatusRecord | null {
  const text = line.trim()
  if (!text) return null

  const fields = text.split('|')
  if (fields[0] !== 'N1SSAN_STATUS') return null
  if (fields.length !== STATUS_FIELD_COUNT_V1 && fields.length !== STATUS_FIELD_COUNT_V2) return null

  const protocol = Number(fields[1])
  if (!Number.isInteger(protocol) || protocol < 1 || protocol > STATUS_PROTOCOL) return null

  const processId = Number(fields[3])
  if (!Number.isInteger(processId) || processId <= 0) return null

  if (!fields[6].startsWith('reason=')) return null

  const reason = fields[6].slice('reason='.length)
  if (!reason) return null

  let code = ''
  if (fields.length === STATUS_FIELD_COUNT_V2 && fields[7].startsWith('code='))
    code = fields[7].slice('code='.length)

  return {
    protocol,
    timestamp: fields[2],
    processId,
    buildId: fields[4],
    state: fields[5].trim(),
    reason,
    code,
  }
}

const DLL_FAILURE_ACTIONS: Record<string, string> = {
  E_MINHOOK_LOAD: 'Check that MinHook.dll sits next to n1ssan-dll.dll and re-inject.',
  E_CLIENT_MODULE: 'Wait for Counter-Strike 2 to finish loading, then re-inject.',
  E_BRIDGE_DIRECTORY: 'Start the Bridge from the launcher so the DLL can find its runtime directory.',
  E_FUNCTION_RESOLUTION: 'The build predates this CS2 update. Update signatures before injecting.',
  E_SIGNATURES_STALE: 'This CS2 build is newer than the DLL: a required signature did not resolve, so nothing was hooked. Update n1ssan.',
  E_INVENTORY_RUNTIME: 'Close CS2, restart it with -allow_third_party_software, then re-inject.',
  E_FSN_HOOK: 'Another module already hooks FrameStageNotify. Close overlay software and re-inject.',
  E_MODE_WORKER: 'Restart CS2; the runtime-mode worker thread could not be created.',
}

function resolveAction(code: string): string {
  return DLL_FAILURE_ACTIONS[code] ?? 'Review the DLL session log in %LOCALAPPDATA%\\n1ssan\\logs.'
}

export function classifyDllStatus(
  record: DllStatusRecord | null,
  nowMs: number = Date.now(),
): { condition: DiagnosticCondition; code: DiagnosticCode; message: string; action: string; updatedAt: string | null } {
  if (!record) {
    return {
      condition: 'UNKNOWN',
      code: 'W_STATUS_MISSING',
      message: 'No DLL status record yet',
      action: 'Start Counter-Strike 2 and apply from the launcher so the DLL can publish a status record.',
      updatedAt: null,
    }
  }

  const reported = Date.parse(record.timestamp)
  const age = Number.isFinite(reported) ? nowMs - reported : Number.POSITIVE_INFINITY
  const updatedAt = Number.isFinite(reported) ? new Date(reported).toISOString() : null

  if (!Number.isFinite(age)) {
    return {
      condition: 'UNKNOWN',
      code: 'E_STATUS_INVALID',
      message: `Unreadable status timestamp · ${record.reason}`,
      action: 'The status record is corrupt; re-inject the DLL to rewrite it.',
      updatedAt,
    }
  }

  // FAILED is terminal for the session: it stays meaningful after the worker exits.
  if (record.state === 'FAILED') {
    return {
      condition: 'FAILED',
      code: (record.code || 'E_DLL_INIT_FAILED') as DiagnosticCode,
      message: `DLL initialization failed · ${record.reason}`,
      action: record.code ? resolveAction(record.code) : resolveAction(''),
      updatedAt,
    }
  }

  if (age > HEARTBEAT_TIMEOUT_MS) {
    return {
      condition: 'STALE',
      code: 'W_STATUS_STALE',
      message: `DLL status stale (${Math.max(0, Math.round(age / 1000))}s since the last heartbeat)`,
      action: 'CS2 may have closed or the DLL unloaded. Confirm the game is running, then re-inject.',
      updatedAt,
    }
  }

  switch (record.state) {
    case 'READY':
      return {
        condition: 'READY',
        code: 'OK',
        message: `DLL ready · ${record.reason}`,
        action: 'No action required.',
        updatedAt,
      }
    case 'DEGRADED':
      return {
        condition: 'DEGRADED',
        code: (record.code || 'W_OPTIONAL_FEATURE_UNAVAILABLE') as DiagnosticCode,
        message: `DLL ready with a missing optional feature · ${record.reason}`,
        action: 'Skins and attachments still apply; glove schema support needs a signature refresh.',
        updatedAt,
      }
    case 'CHECKS_PASSED':
      return {
        condition: 'READY',
        code: (record.code || 'OK') as DiagnosticCode,
        message: 'Initialization checks passed · awaiting the first heartbeat',
        action: 'No action required.',
        updatedAt,
      }
    case 'INITIALIZING':
      return {
        condition: 'UNKNOWN',
        code: 'OK',
        message: 'DLL initializing',
        action: 'No action required.',
        updatedAt,
      }
    default:
      return {
        condition: 'UNKNOWN',
        code: 'E_STATUS_INVALID',
        message: `Unknown DLL state "${record.state}"`,
        action: 'The DLL and this Bridge disagree about the status contract; update both components.',
        updatedAt,
      }
  }
}

export function statusDirectories(
  env: NodeJS.ProcessEnv = process.env,
  tempDirectory: string = os.tmpdir(),
  homeDirectory: string = os.homedir(),
): string[] {
  const local = env.LOCALAPPDATA ?? path.join(homeDirectory, 'AppData', 'Local')
  return [
    path.join(local, 'n1ssan', 'status'),
    path.join(tempDirectory, 'n1ssan', 'status'),
  ]
}

// The injector writes its outcome next to the DLL status record so the Bridge can
// classify the loader without parsing console output.
export type InjectorOutcome = { code: string; message: string; updatedAt: string | null }

export function readInjectorOutcome(
  directories: string[] = statusDirectories(),
): InjectorOutcome | null {
  for (const directory of directories) {
    let raw: string
    try {
      raw = readFileSync(path.join(directory, 'injector.json'), 'utf8')
    } catch {
      continue
    }

    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const code = typeof parsed.code === 'string' ? parsed.code : null
      if (!code) continue
      return {
        code,
        message: typeof parsed.message === 'string' ? parsed.message : code,
        updatedAt: typeof parsed.atUtc === 'string' ? parsed.atUtc : null,
      }
    } catch {
      continue
    }
  }

  return null
}

export function readLatestDllStatus(
  directories: string[] = statusDirectories(),
): { record: DllStatusRecord; file: string } | null {
  for (const directory of directories) {
    let files: string[]
    try {
      files = readdirSync(directory).filter(name => /^cs2-\d+\.status$/.test(name))
    } catch {
      continue
    }

    let newest: { file: string; mtime: number } | null = null
    for (const name of files) {
      const file = path.join(directory, name)
      try {
        const mtime = statSync(file).mtimeMs
        if (!newest || mtime > newest.mtime) newest = { file, mtime }
      } catch {
        // A status file being replaced mid-listing is not an error.
      }
    }

    if (!newest) continue

    try {
      const record = parseStatusRecord(readFileSync(newest.file, 'utf8'))
      if (record) return { record, file: newest.file }
    } catch {
      // Fall through to the next directory.
    }
  }

  return null
}

export type BuildDiagnosticsInput = {
  dll: DllStatusRecord | null
  bridge: { online: boolean; runtimeMode: string; armoryRevision: number; itemCount: number }
  injectorOutcome?: { code: string; message: string; updatedAt: string | null } | null
  equipment?: EquipmentCoverage | null
  // Published by the DLL through statusrmory-<pid>.json (src/diagnostics/armory_status.cpp).
  armory?: ArmoryStatusDocument | null
  nowMs?: number
}

const SEVERITY: Record<DiagnosticCondition, number> = {
  READY: 0,
  UNKNOWN: 1,
  STALE: 2,
  DEGRADED: 3,
  FAILED: 4,
}

export function worstCondition(conditions: DiagnosticCondition[]): DiagnosticCondition {
  return conditions.reduce<DiagnosticCondition>(
    (worst, next) => (SEVERITY[next] > SEVERITY[worst] ? next : worst),
    'READY',
  )
}

export function buildDiagnostics(input: BuildDiagnosticsInput): DiagnosticsDocument {
  const nowMs = input.nowMs ?? Date.now()
  const dll = classifyDllStatus(input.dll, nowMs)

  const sources: DiagnosticSource[] = [
    {
      id: 'dll',
      label: 'Native runtime',
      condition: dll.condition,
      code: dll.code,
      message: dll.message,
      action: dll.action,
      updatedAt: dll.updatedAt,
    },
    {
      id: 'bridge',
      label: 'Bridge connection',
      condition: input.bridge.online ? 'READY' : 'FAILED',
      code: input.bridge.online ? 'OK' : 'E_BRIDGE_UNAVAILABLE',
      message: input.bridge.online
        ? `Bridge online · ${input.bridge.runtimeMode} mode · revision ${input.bridge.armoryRevision}`
        : 'Bridge API is not reachable',
      action: input.bridge.online
        ? 'No action required.'
        : 'Start the launcher (or the Bridge) before opening the Armory.',
      updatedAt: new Date(nowMs).toISOString(),
    },
    {
      id: 'injector',
      label: 'Loader result',
      condition: input.injectorOutcome
        ? (input.injectorOutcome.code === 'OK' ? 'READY' : 'FAILED')
        : 'UNKNOWN',
      code: (input.injectorOutcome?.code ?? 'W_STATUS_MISSING') as DiagnosticCode,
      message: input.injectorOutcome?.message ?? 'No injector result recorded for this session',
      action: input.injectorOutcome?.code === 'OK'
        ? 'No action required.'
        : 'Injection is reported by the launcher; re-run Apply to retry.',
      updatedAt: input.injectorOutcome?.updatedAt ?? null,
    },
    armorySource(input.armory, nowMs),
    equipmentSource(input.equipment, nowMs),
  ]

  return {
    protocol: STATUS_PROTOCOL,
    generatedAt: new Date(nowMs).toISOString(),
    condition: worstCondition(sources.map(source => source.condition)),
    sources,
    // The UI renders the per-slot list from this, not from the summary source.
    armory: input.armory ?? null,
  }
}

// ---- Armory per-slot state -------------------------------------------------
// The DLL publishes the latest resolution of every native slot ("rifle0",
// "melee", "clothing_hands", ...) plus session counters. It answers the only
// question that matters in game: which slot mounted which skin, and if not,
// why. Before this the answer lived in thousands of [armory-apply] log lines.

export type ArmorySlotState =
  | 'native'
  | 'saved-slot'
  | 'no-selection'
  | 'foreign-item'
  | 'definition-mismatch'
  | 'no-projection'
  | 'not-owned'
  | 'unknown-slot'
  | 'unknown'

export type ArmorySlotStatus = {
  team: string
  slot: string
  definition: number
  state: ArmorySlotState
  changes: number
  detail: string
}

export type ArmoryStatusCounters = {
  restores: number
  restoreTimeouts: number
  attachReadbackFailures: number
  skippedEntities: number
  // Slots that were painting an Armory item and then stopped holding it (the
  // game re-sending its own loadout), plus how many the runtime re-applied.
  drift: number
}

// Result of the schema-name sweep at start-up. When `coreTrusted` is false the
// DLL refuses to write, because the hardcoded offsets belong to another build.
export type ArmoryOffsetsReport = {
  checked: number
  applied: number
  unresolved: number
  coreTrusted: boolean
  spawnTime: boolean
}

export type ArmoryStatusDocument = {
  protocol: number
  generatedAt: string
  processId: number
  buildId: string
  slots: ArmorySlotStatus[]
  counters: ArmoryStatusCounters
  offsets?: ArmoryOffsetsReport | null
}

const ARMORY_SLOT_STATES: ArmorySlotState[] = [
  'native',
  'saved-slot',
  'no-selection',
  'foreign-item',
  'definition-mismatch',
  'no-projection',
  'not-owned',
  'unknown-slot',
  'unknown',
]

// The DLL reports the statically named slots; a slot whose name it could not
// resolve still appears so a missing weapon is visible rather than absent.
const STATES_WITH_A_TARGET: ArmorySlotState[] = ['native', 'saved-slot']

function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0
}

export function parseArmoryStatus(raw: string): ArmoryStatusDocument | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (!parsed || typeof parsed !== 'object') return null
  const document = parsed as Record<string, unknown>
  if (readCount(document.protocol) !== 1) return null
  if (!Array.isArray(document.slots)) return null

  const slots: ArmorySlotStatus[] = []
  for (const entry of document.slots) {
    if (!entry || typeof entry !== 'object') continue
    const slot = entry as Record<string, unknown>
    const state = typeof slot.state === 'string' && (ARMORY_SLOT_STATES as string[]).includes(slot.state)
      ? (slot.state as ArmorySlotState)
      : 'unknown'

    slots.push({
      team: typeof slot.team === 'string' ? slot.team : '?',
      slot: typeof slot.slot === 'string' && slot.slot ? slot.slot : '?',
      definition: readCount(slot.definition),
      state,
      changes: readCount(slot.changes),
      detail: typeof slot.detail === 'string' ? slot.detail : '',
    })
  }

  const counters = (document.counters && typeof document.counters === 'object'
    ? document.counters
    : {}) as Record<string, unknown>

  return {
    protocol: 1,
    generatedAt: typeof document.generatedAt === 'string' ? document.generatedAt : new Date(0).toISOString(),
    processId: readCount(document.processId),
    buildId: typeof document.buildId === 'string' ? document.buildId : '',
    slots,
    counters: {
      restores: readCount(counters.restores),
      restoreTimeouts: readCount(counters.restoreTimeouts),
      attachReadbackFailures: readCount(counters.attachReadbackFailures),
      skippedEntities: readCount(counters.skippedEntities),
      drift: readCount(counters.drift),
    },
    offsets: readOffsets(document.offsets),
  }
}

function readOffsets(value: unknown): ArmoryOffsetsReport | null {
  if (!value || typeof value !== 'object') return null
  const offsets = value as Record<string, unknown>
  return {
    checked: readCount(offsets.checked),
    applied: readCount(offsets.applied),
    unresolved: readCount(offsets.unresolved),
    coreTrusted: offsets.coreTrusted !== false,
    spawnTime: offsets.spawnTime === true,
  }
}

// Newest armory document wins; a stale file from a closed game is still useful
// (it describes the last session), so the PID is not required to be alive.
export function readArmoryStatus(directories: string[] = statusDirectories()): ArmoryStatusDocument | null {
  let newest: { document: ArmoryStatusDocument; mtime: number } | null = null

  for (const directory of directories) {
    let entries: string[]
    try {
      entries = readdirSync(directory).filter(name => /^armory-\d+\.json$/.test(name))
    } catch {
      continue
    }

    for (const entry of entries) {
      const file = path.join(directory, entry)
      try {
        const mtime = statSync(file).mtimeMs
        if (newest && mtime <= newest.mtime) continue
        const document = parseArmoryStatus(readFileSync(file, 'utf8'))
        if (document) newest = { document, mtime }
      } catch {
        // A file being replaced mid-read is not an error.
      }
    }
  }

  return newest?.document ?? null
}

const ARMORY_DOCUMENT_MAX_AGE_MS = 5 * 60_000

function teamSplit(slots: ArmorySlotStatus[]): string {
  const parts: string[] = []
  for (const team of ['CT', 'T']) {
    const teamSlots = slots.filter(slot => slot.team === team)
    if (teamSlots.length === 0) continue
    const painted = teamSlots.filter(slot => STATES_WITH_A_TARGET.includes(slot.state)).length
    parts.push(`${team} ${painted}/${teamSlots.length}`)
  }
  return parts.join(' · ')
}

export function armorySource(
  armory: ArmoryStatusDocument | null | undefined,
  nowMs: number = Date.now(),
): DiagnosticSource {
  if (!armory) {
    return {
      id: 'armory',
      label: 'Armory paint state',
      condition: 'UNKNOWN',
      code: 'W_STATUS_MISSING',
      message: 'No slot state published yet',
      action: 'Start CS2 with the DLL injected; every slot then reports what it painted.',
      updatedAt: null,
    }
  }

  const generatedMs = Date.parse(armory.generatedAt)
  const ageMs = Number.isFinite(generatedMs) ? nowMs - generatedMs : Number.NaN
  const stale = !Number.isFinite(ageMs) || ageMs > ARMORY_DOCUMENT_MAX_AGE_MS
  const updatedAt = Number.isFinite(generatedMs) ? new Date(generatedMs).toISOString() : null

  // A document from a closed session describes that session only. Showing it as
  // current would say "everything is painted" while the game is not running.
  if (stale) {
    const minutes = Number.isFinite(ageMs) ? Math.max(1, Math.round(ageMs / 60_000)) : null
    return {
      id: 'armory',
      label: 'Armory paint state',
      condition: 'STALE',
      code: 'W_STATUS_STALE',
      message: `Last slot report was ${minutes === null ? 'from an unknown time' : `${minutes} min ago`}` +
        (armory.buildId ? ` · build ${armory.buildId}` : ''),
      action: 'Start CS2 with the DLL injected; the slot list below belongs to that earlier session.',
      updatedAt,
    }
  }

  const offsets = armory.offsets
  if (offsets && !offsets.coreTrusted) {
    return {
      id: 'armory',
      label: 'Armory paint state',
      condition: 'DEGRADED',
      code: 'W_OPTIONAL_FEATURE_UNAVAILABLE',
      message: `Paint writes are disabled on this build · ${offsets.unresolved} of ${offsets.checked} fields not found by name`,
      action: 'The hardcoded offsets belong to another CS2 build. Update them; until then the game keeps its real skins.',
      updatedAt,
    }
  }

  if (armory.slots.length === 0) {
    const detail = offsets
      ? ` · offsets ${offsets.applied}/${offsets.checked} by name`
      : ''
    return {
      id: 'armory',
      label: 'Armory paint state',
      condition: 'UNKNOWN',
      code: 'W_STATUS_MISSING',
      message: `No slot state published yet${detail}`,
      action: 'Start CS2 with the DLL injected; every slot then reports what it painted.',
      updatedAt,
    }
  }

  const painting = armory.slots.filter(slot => STATES_WITH_A_TARGET.includes(slot.state))
  const problems = armory.slots.filter(slot => !STATES_WITH_A_TARGET.includes(slot.state))
  const saved = painting.filter(slot => slot.state === 'saved-slot').length
  const drift = armory.counters.drift
  const driftNote = drift > 0 ? ` · ${drift} mid-match revert${drift === 1 ? '' : 's'} re-applied` : ''
  const teamNote = teamSplit(armory.slots)
  const buildNote = armory.buildId ? ` · build ${armory.buildId}` : ''

  if (problems.length > 0) {
    return {
      id: 'armory',
      label: 'Armory paint state',
      condition: 'DEGRADED',
      code: 'W_OPTIONAL_FEATURE_UNAVAILABLE',
      message: `${painting.length} of ${armory.slots.length} slots painted${teamNote ? ` (${teamNote})` : ''} · ${problems.length} not showing a skin${driftNote}${buildNote}`,
      action: 'Open the slot list below to see which slot, and why the game does not hold an Armory item there.',
      updatedAt,
    }
  }

  return {
    id: 'armory',
    label: 'Armory paint state',
    condition: 'READY',
    code: 'OK',
    message: `All ${armory.slots.length} slots painted${teamNote ? ` (${teamNote})` : ''} · ${saved} from the saved selection${driftNote}${buildNote}`,
    action: 'No action required.',
    updatedAt,
  }
}

// ---- Assignment coverage ---------------------------------------------------
// Two files describe which instance sits in which slot: the Loadout assignments
// the UI writes, and the native map the DLL records from the game's own Loadout
// screen. They answer different questions, so they are reported side by side
// instead of being treated as one list.

export type TeamCounts = { T: number; CT: number }

export type EquipmentCoverage = {
  loadout: TeamCounts
  native: TeamCounts
}

const total = (counts: TeamCounts) => counts.T + counts.CT

export function equipmentSource(
  coverage: EquipmentCoverage | null | undefined,
  nowMs: number = Date.now(),
): DiagnosticSource {
  if (!coverage) {
    return {
      id: 'equipment',
      label: 'Slot assignments',
      condition: 'UNKNOWN',
      code: 'W_STATUS_MISSING',
      message: 'No assignment files read yet',
      action: 'Open the Armory and apply a loadout to write them.',
      updatedAt: null,
    }
  }

  const edited = total(coverage.loadout)
  const recorded = total(coverage.native)

  if (edited === 0 && recorded === 0) {
    return {
      id: 'equipment',
      label: 'Slot assignments',
      condition: 'UNKNOWN',
      code: 'W_STATUS_MISSING',
      message: 'No slot assignments written yet',
      action: 'Pick a skin for a slot and press Apply to CS2.',
      updatedAt: null,
    }
  }

  const message =
    `Loadout ${edited} (CT ${coverage.loadout.CT} / T ${coverage.loadout.T}) · ` +
    `native map ${recorded} (CT ${coverage.native.CT} / T ${coverage.native.T})`

  // A loadout with assignments but no native map means the DLL never observed
  // the game's selection: the game will paint nothing from the saved slots.
  if (edited > 0 && recorded === 0) {
    return {
      id: 'equipment',
      label: 'Slot assignments',
      condition: 'DEGRADED',
      code: 'W_OPTIONAL_FEATURE_UNAVAILABLE',
      message,
      action: 'The native map is empty, so saved-slot fallback has nothing to restore. Open CS2 with the DLL and press Apply again.',
      updatedAt: new Date(nowMs).toISOString(),
    }
  }

  return {
    id: 'equipment',
    label: 'Slot assignments',
    condition: 'READY',
    code: 'OK',
    message,
    action: 'No action required.',
    updatedAt: new Date(nowMs).toISOString(),
  }
}
