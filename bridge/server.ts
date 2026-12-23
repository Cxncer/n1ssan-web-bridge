import express from 'express'
import type { Request, Response, NextFunction } from 'express'
import { copyFile, readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { readdirSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { migrateLegacyConfigurations } from './config-migration.ts'
import {
  ArmoryRevisionConflictError,
  ArmoryStore,
  ArmoryValidationError,
} from './armory-store.ts'
import { createLocalIntegrationSnapshot } from '../src/integration/local-snapshot.ts'
import { ArmoryEquipmentStore, EquipmentRevisionConflictError, EquipmentValidationError } from './armory-equipment-store.ts'
import { AttachmentsSync } from './attachments-sync.ts'
import { createEmptyEquipmentDocument, validateArmoryEquipmentDocument } from '../src/armory/equipment.ts'
import { simulateLocalIntegration } from '../src/integration/simulator.ts'
import skinCatalogueData from '../src/skins.json' with { type: 'json' }
import knifeCatalogueData from '../src/armory/ui/knife-skins.json' with { type: 'json' }
import liveSchemaData from '../src/armory/n1ssan-cs2-schema.json' with { type: 'json' }
import { LoadoutProfilesStore, LoadoutValidationError, type StoredLoadoutProfile } from './loadout-profiles-store.ts'
import { buildEquipmentAssignments, type LoadoutCatalogueItem } from '../src/armory/loadout-adapter.ts'
import { buildArmoryCatalogue, projectArmoryInventory, type ArmoryInventoryDocument } from '../src/armory/armory-inventory.ts'
import { mapStorageUnitContents } from '../src/armory/unit-contents.ts'
import { containerRuntimeLines } from '../src/armory/containers.ts'
import {
  buildLoadoutRuntimeCatalogue,
  projectLoadoutRuntime,
  type LiveSchemaSnapshot,
  type LoadoutSelectionSnapshot,
} from '../src/armory/runtime-config.ts'
import type { CatalogueSourceRecord } from '../src/armory/catalogue-identity.ts'
import { buildDiagnostics, readArmoryStatus, readInjectorOutcome, readLatestDllStatus, STATUS_PROTOCOL, worstCondition } from './diagnostics.ts'
import type { DiagnosticCondition } from './diagnostics.ts'
import { readOnlineStatus } from './online.ts'
import { ControlError, reinjectRuntime, scheduleBridgeRestart, scheduleGameRestart } from './control.ts'
import { defaultEnvFilePath, loadEnvFile } from './env-file.ts'
import {
  AdminCredentials,
  LoginThrottle,
  RadaSessionStore,
  RADAR_DENIED_MESSAGE,
  RADAR_LOCKED_MESSAGE,
  RADAR_SESSION_COOKIE,
  RADAR_UNAUTHENTICATED_MESSAGE,
  readCookie,
} from './radar-auth.ts'
import {
  RADAR_STALE_MS,
  feedHealth,
  readLatestRadarSnapshot,
  readLatestRadarStatus,
  radarStateDirectories,
  summarizeFeed,
} from './radar-feed.ts'
import type { FeedRejection, RadarSnapshot } from './radar-feed.ts'
import type { RadaSession } from './radar-auth.ts'

const app = express()

// Browsers throttle background timers to about one tick per minute, so a tab
// the user switched away from looks silent for up to 60s. A 30s expiry killed
// the Bridge mid-session and the next Armory save failed to connect.
const BROWSER_SESSION_TIMEOUT_MS = 150_000

const browserSessions = new Map<string, number>()

let browserSessionGraceUntil = 0

let hasSeenBrowserSession = false

let bridgeHttpServer: ReturnType<typeof app.listen> | undefined

let browserSessionSweep: NodeJS.Timeout | undefined

let attachmentSyncTimer: NodeJS.Timeout | undefined

let bridgeShutdownStarted = false
const armoryEventClients = new Set<Response>()

function publishArmoryEvent(event: string, payload: Record<string, unknown>): void {
  const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'
  for (const client of armoryEventClients) {
    try { client.write(frame) } catch { armoryEventClients.delete(client) }
  }
}

// The launcher starts this process with piped stdout/stderr and exits on
// handoff, which closes both pipes. Without a listener the next log line raises
// EPIPE and Node terminates the Bridge while the browser still needs it - the
// cause of "Could not connect to the n1ssan Bridge while saving Armory".
for (const stream of [process.stdout, process.stderr]) {
  stream?.on('error', () => {})
}

const PORT = Number(process.env.N1SSAN_PORT ?? 3210)
const HOST = '127.0.0.1'
const MAX_ITEMS = 100
// All persistent user data has one canonical location. Environment overrides
// are intentionally not supported: Bridge, Launcher and DLL must agree.
const DATA_DIRECTORY = process.env.NODE_ENV === 'test' && process.env.N1SSAN_TEST_CONFIG_DIR
  ? path.resolve(process.env.N1SSAN_TEST_CONFIG_DIR)
  : path.join(
      process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
      'n1ssan',
      'configs',
    )
// The file the native runtime reads. It only ever holds the runtime projection.
const DATA_FILE = path.join(DATA_DIRECTORY, 'n1ssan-data.json')
// The obsolete /skins API keeps its own saved state. It must never share the
// runtime document: a legacy snapshot and a runtime projection have different
// schemas, and mixing them makes the DLL read items the game cannot create.
const LEGACY_STATE_FILE = path.join(DATA_DIRECTORY, 'n1ssan-legacy-loadout.json')
const ARMORY_FILE = path.join(DATA_DIRECTORY, 'armory-data.json')
const armoryStore = new ArmoryStore(ARMORY_FILE)
const EQUIPMENT_FILE = path.join(DATA_DIRECTORY, 'armory-equipment.json')
const equipmentStore = new ArmoryEquipmentStore(EQUIPMENT_FILE)
const ARMORY_INVENTORY_FILE = path.join(DATA_DIRECTORY, 'armory-inventory.json')
// What the native runtime keeps in its Storage Units: item and unit pairs, by
// projected item id. Written by the DLL, read (never written) by the Armory.
const TOOLS_FILE = path.join(DATA_DIRECTORY, 'n1ssan-tools.json')
// The drop table of every container, for the runtime's own case opening. A line
// format: the native reader has no JSON parser.
const ARMORY_CONTAINERS_FILE = path.join(DATA_DIRECTORY, 'armory-containers.txt')
const MODE_FILE = path.join(DATA_DIRECTORY, 'runtime-mode.json')
// Written when the user presses Initiate in the Armory. The native overlay shows
// its loading pill over CS2's main menu until this file names a newer id than the
// one present when the DLL was injected.
const INITIATE_FILE = path.join(DATA_DIRECTORY, 'n1ssan-armory-initiate.json')
// Extra feature toggles. The native runtime watches this file, so a toggle in
// the Armory reaches the running game without re-injecting the DLL.
const FEATURES_FILE = path.join(DATA_DIRECTORY, 'n1ssan-features.json')
const LOADOUT_FILE = path.join(DATA_DIRECTORY, 'loadout-profiles.json')
const loadoutStore = new LoadoutProfilesStore(LOADOUT_FILE)
const ATTACHMENTS_FILE = path.join(DATA_DIRECTORY, 'armory-detected-attachments.json')
const ATTACHMENTS_ACK_FILE = path.join(DATA_DIRECTORY, 'armory-attachments-ack.json')





// Shared skin metadata. Loadout resolves catalogue IDs directly; Armory
// inventory is a separate feature and is never consulted here.
const runtimeCatalogue = buildLoadoutRuntimeCatalogue([
  ...(skinCatalogueData as unknown as CatalogueSourceRecord[]),
  ...(knifeCatalogueData as unknown as CatalogueSourceRecord[]),
])
const liveSchema = liveSchemaData as unknown as LiveSchemaSnapshot
const armoryCatalogue = buildArmoryCatalogue([
  ...(skinCatalogueData as unknown as CatalogueSourceRecord[]),
  ...(knifeCatalogueData as unknown as CatalogueSourceRecord[]),
])

// Raw catalogue rows the equipment adapter resolves Loadout selections against.
const loadoutCatalogueRecords: LoadoutCatalogueItem[] = [
  ...(skinCatalogueData as unknown as LoadoutCatalogueItem[]),
  ...(knifeCatalogueData as unknown as LoadoutCatalogueItem[]),
]

type RuntimeWriteResult = {
  written: boolean
  targetCount: number
  skipped: number
  activeLoadoutProfileId: string | null
  path: string
  reason: string
}

/**
 * Resolves the active Loadout profile into the document n1ssan-dll.dll reads.
 * An empty projection deliberately leaves the previous file untouched: writing
 * an empty loadout would make the native runtime fail its preflight.
 */
async function writeRuntimeConfig(): Promise<RuntimeWriteResult> {
  const profile = loadoutStore.active()

  if (!profile) {
    return {
      written: false,
      targetCount: 0,
      skipped: 0,
      activeLoadoutProfileId: null,
      path: DATA_FILE,
      reason: 'no saved Loadout profile; previous runtime config kept',
    }
  }

  const projection = projectLoadoutRuntime(profile, runtimeCatalogue, liveSchema, profile.id)

  if (projection.document.skins.length === 0) {
    return {
      written: false,
      targetCount: 0,
      skipped: projection.skipped.length,
      activeLoadoutProfileId: profile.id,
      path: DATA_FILE,
      reason: 'no resolvable targets; previous runtime config kept',
    }
  }

  const temporaryPath = `${DATA_FILE}.tmp`
  await writeFile(temporaryPath, `${JSON.stringify(projection.document, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, DATA_FILE)

  return {
    written: true,
    targetCount: projection.document.skins.length,
    skipped: projection.skipped.length,
    activeLoadoutProfileId: profile.id,
    path: DATA_FILE,
    reason: 'written',
  }
}

async function projectRuntimeOrReport(): Promise<RuntimeWriteResult | null> {
  try {
    return await writeRuntimeConfig()
  } catch (error) {
    console.error('Runtime config projection failed:', error)
    return null
  }
}

type InventoryWriteResult = {
  written: boolean
  itemCount: number
  skipped: number
  skippedItems: Array<{ instanceId: string; definitionId: string; reason: string }>
  path: string
  reason: string
}

/**
 * Writes the active Armory profile as an inventory document for the native
 * runtime. Separate from Loadout; an intentionally empty active profile clears its managed set.
 */
async function writeArmoryInventory(): Promise<InventoryWriteResult> {
  await writeArmoryContainers()

  const armory = armoryStore.read()
  const projection = projectArmoryInventory(
    armory,
    armoryCatalogue,
    liveSchema.itemDefinitions ?? null,
  )

  // An empty profile is a valid clear operation. If source items existed but
  // none could be resolved, keep the last good projection instead of clearing it.
  if (projection.document.items.length === 0 && projection.skipped.length > 0) {
    return {
      written: false,
      itemCount: 0,
      skipped: projection.skipped.length,
      skippedItems: projection.skipped,
      path: ARMORY_INVENTORY_FILE,
      reason: 'items could not be resolved; previous inventory kept',
    }
  }

  const contents = `${JSON.stringify(projection.document, null, 2)}\n`

  // A projection runs after every Armory read and every attachment merge.
  // Rewriting a byte-identical document still changes its timestamp, and the
  // native watcher then re-adopts it - removing and re-creating every sticker
  // and charm, which is the flickering attachments and the inventory stutter.
  let previous = ''
  try {
    previous = await readFile(ARMORY_INVENTORY_FILE, 'utf8')
  } catch {
    // No previous document yet.
  }

  if (previous !== contents) {
    const temporaryPath = `${ARMORY_INVENTORY_FILE}.tmp`
    await writeFile(temporaryPath, contents, 'utf8')
    await rename(temporaryPath, ARMORY_INVENTORY_FILE)
  }

  return {
    written: true,
    itemCount: projection.document.items.length,
    skipped: projection.skipped.length,
    skippedItems: projection.skipped,
    path: ARMORY_INVENTORY_FILE,
    reason: previous === contents ? 'unchanged' : 'written',
  }
}

/**
 * Writes the containers' drop tables the runtime rolls from. Rewritten only when
 * its bytes change, for the same reason the inventory projection is: a touched
 * file makes the native watcher re-adopt everything.
 */
async function writeArmoryContainers(): Promise<void> {
  const contents = containerRuntimeLines()
  let previous = ''

  try {
    previous = await readFile(ARMORY_CONTAINERS_FILE, 'utf8')
  } catch {
    // No file yet.
  }

  if (previous === contents) return

  const temporaryPath = `${ARMORY_CONTAINERS_FILE}.tmp`
  await writeFile(temporaryPath, contents, 'utf8')
  await rename(temporaryPath, ARMORY_CONTAINERS_FILE)
}

async function projectInventoryOrReport(): Promise<InventoryWriteResult | null> {
  try {
    return await writeArmoryInventory()
  } catch (error) {
    console.error('Armory inventory projection failed:', error)
    return null
  }
}

type RuntimeMode = 'loadout' | 'armory'

/**
 * A mode selection is a per-session user action. `selectionId` is what the DLL
 * watches: it makes every Apply a fresh event, so a selection made in an
 * earlier session can never be re-applied just because the file still names it.
 */
async function writeRuntimeMode(mode: RuntimeMode | 'unknown'): Promise<void> {
  const temporaryPath = `${MODE_FILE}.tmp`
  const document = {
    mode,
    selectionId: mode === 'unknown' ? null : randomUUID(),
    updatedAt: new Date().toISOString(),
  }
  await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, MODE_FILE)
}

export type FeatureFlags = {
  autoAcceptMatch: boolean
  fpsCounter: boolean
  // The Online module (other n1ssan players see your skins). It starts on: the
  // module is on unless a file says otherwise, and the native runtime re-reads
  // this file while the game runs, so the switch works after injection.
  online: boolean
}

const DEFAULT_FEATURES: FeatureFlags = { autoAcceptMatch: false, fpsCounter: false, online: true }

async function readFeatures(): Promise<FeatureFlags> {
  try {
    const parsed: unknown = JSON.parse(await readFile(FEATURES_FILE, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      return {
        autoAcceptMatch: record.autoAcceptMatch === true,
        fpsCounter: record.fpsCounter === true,
        online: record.online !== false,
      }
    }
  } catch {
    // No file yet: every extra feature starts off; Online starts on.
  }
  return DEFAULT_FEATURES
}

async function writeFeatures(features: FeatureFlags): Promise<void> {
  const temporaryPath = `${FEATURES_FILE}.tmp`
  const document = { ...features, updatedAt: new Date().toISOString() }
  await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, FEATURES_FILE)
}

/**
 * Records that the user entered the Armory. The native overlay shows its loading
 * pill over CS2's main menu until this file carries an id newer than the one
 * present when the DLL was injected.
 */
async function writeArmoryInitiate(): Promise<void> {
  const temporaryPath = `${INITIATE_FILE}.tmp`
  const document = { initiated: true, id: randomUUID(), updatedAt: new Date().toISOString() }
  await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, INITIATE_FILE)
}

async function readRuntimeMode(): Promise<RuntimeMode | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(MODE_FILE, 'utf8'))

    if (parsed && typeof parsed === 'object' &&
        ((parsed as Record<string, unknown>).mode === 'loadout' ||
         (parsed as Record<string, unknown>).mode === 'armory')) {
      return (parsed as Record<string, unknown>).mode as RuntimeMode
    }
  } catch {
    // No mode selected yet.
  }

  return null
}

/**
 * Loadout and Armory are mutually exclusive runtime sources. The mode file
 * tells the DLL which single dataset to consume.
 */
async function projectActiveMode(mode: RuntimeMode | null): Promise<RuntimeWriteResult | InventoryWriteResult | null> {
  if (mode === 'armory')
  {
    // Assignments name instances in the inventory being projected, so they are
    // refreshed before the projection can be consumed.
    await syncEquipmentFromActiveLoadout()
    return projectInventoryOrReport()
  }

  return projectRuntimeOrReport()
}

type EquipmentSyncResult = {
  written: boolean
  assignments: number
  skipped: number
  reasons: string[]
}

type EquipmentSyncFailure = {
  written: false
  reason: string
}

/**
 * Mirrors a saved Loadout selection into the Armory equipment document the
 * native runtime reads. Selections that are not owned in the active Armory
 * inventory are reported and left out: one unowned weapon must not clear the
 * glove, knife or agent slots that are owned.
 *
 * Selections made directly in the Armory UI are preserved: the Loadout only
 * replaces the team+slot targets it actually resolves, so a slot picked inside
 * Armory is not wiped by an unrelated Loadout save.
 */
async function syncEquipmentAssignments(profile: StoredLoadoutProfile): Promise<EquipmentSyncResult> {
  const armory = armoryStore.read()
  const { assignments, skipped } = buildEquipmentAssignments(
    { loadoutProfileId: profile.id, loadouts: profile.loadouts, equipment: profile.equipment },
    loadoutCatalogueRecords,
    armory,
    { skipUnresolved: true },
  )

  // An inventory edit between two saves can orphan an assignment; persist only
  // instances the active profile still contains so validation succeeds instead
  // of rejecting the whole document.
  const active = armory.profiles.find(entry => entry.id === armory.activeProfileId)
  const owned = new Set(
    (active?.items ?? [])
      .filter(item => item.kind === 'skin' && item.quantity === 1)
      .map(item => item.id),
  )
  const valid = assignments.filter(assignment => owned.has(assignment.itemInstanceId))
  const targetKey = (assignment: { team: string; slot: string; target: string }) =>
    `${assignment.team}|${assignment.slot}|${assignment.target}`
  const covered = new Set(valid.map(targetKey))
  const usedInstances = new Set(valid.map(assignment => `${assignment.team}|${assignment.itemInstanceId}`))
  const current = equipmentStore.read(armory)
  const carried = (current.inventoryRevision === armory.revision && current.profileId === armory.activeProfileId
    ? current.assignments
    : [])
    .filter(assignment => owned.has(assignment.itemInstanceId))
    .filter(assignment => !covered.has(targetKey(assignment)))
    .filter(assignment => !usedInstances.has(`${assignment.team}|${assignment.itemInstanceId}`))
  const document = { ...createEmptyEquipmentDocument(armory), assignments: [...carried, ...valid] }
  const saved = await equipmentStore.replace(armory.revision, document, armory)

  return {
    written: true,
    assignments: saved.assignments.length,
    skipped: skipped.length,
    reasons: skipped.slice(0, 5),
  }
}

async function syncEquipmentFromActiveLoadout(): Promise<EquipmentSyncResult | EquipmentSyncFailure | null> {
  const profile = loadoutStore.active()

  if (!profile)
    return null

  try {
    return await syncEquipmentAssignments(profile)
  } catch (error) {
    console.error('Armory equipment sync failed:', error)
    return {
      written: false,
      reason: error instanceof Error ? error.message : 'Armory equipment could not be saved',
    }
  }
}

const allowedOrigins = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
])

type Team = 'T' | 'CT'
type EquipmentSlot = 'weapon' | 'agent' | 'knife' | 'gloves' | 'zeus'

type BridgeSkin = Record<string, unknown> & {
  id: number
  weapon: string
  name: string
  team: Team
  slot: EquipmentSlot
}

type LoadoutInfo = {
  id: number
  profile: string
  team: Team
  teams: Team[]
  receivedAt: string
  itemCount: number
}

type SavedState = {
  version: 1
  nextLoadoutId: number
  skins: BridgeSkin[]
  loadout: LoadoutInfo | null
}

let selectedSkins: BridgeSkin[] = []
let latestLoadout: LoadoutInfo | null = null
let nextLoadoutId = 1
let saveQueue = Promise.resolve()

// Owns the only write path from the native runtime into the Armory profile.
const STATTRAK_KILLS_FILE = ATTACHMENTS_FILE.replace(
  /armory-detected-attachments\.json$/,
  'armory-stattrak-kills.json',
)

// A drop the runtime created is reported as the weapon definition it came out
// as; the Armory instance it becomes needs the catalogue definition id for that
// finish ("cs2:skin:n1ssan-skins:<id>").
const armoryCatalogueByFinish = new Map<string, string>()
for (const entry of armoryCatalogue.values()) {
  const definition = entry.definition.gameDefinitionId
  if (!definition) continue
  armoryCatalogueByFinish.set(`${definition}:${entry.definition.paintKitId ?? 0}`, entry.definition.id)
}

const attachmentsSync = new AttachmentsSync({
  detectionPath: ATTACHMENTS_FILE,
  ackPath: ATTACHMENTS_ACK_FILE,
  killsPath: STATTRAK_KILLS_FILE,
  read: () => armoryStore.read(),
  replace: (expectedRevision, candidate) => armoryStore.replace(expectedRevision, candidate),
  resolveDropDefinition: (definition, paintKit) =>
    armoryCatalogueByFinish.get(`${definition}:${paintKit}`) ?? null,
  onMerged: async () => {
    await projectInventoryOrReport()
  },
})

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pruneBrowserSessions(): void {
  const now = Date.now()
  let expired = false
  for (const [sessionId, lastSeen] of browserSessions) {
    if (now - lastSeen > BROWSER_SESSION_TIMEOUT_MS) {
      browserSessions.delete(sessionId)
      expired = true
    }
  }
  if (expired && browserSessions.size === 0) {
    browserSessionGraceUntil = Math.max(
      browserSessionGraceUntil,
      now + BROWSER_SESSION_TIMEOUT_MS,
    )
  }
}
function hasActiveBrowserSession(): boolean {
  pruneBrowserSessions()
  return browserSessions.size > 0 || Date.now() < browserSessionGraceUntil
}

const STATUS_DIRECTORY = path.join(
  process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'),
  'n1ssan',
  'status',
)

/**
 * True while an injected n1ssan-dll is alive in a game process. The DLL writes
 * one `cs2-<pid>.status` file per session, so the PID in the name is what
 * decides: a stale file from a closed game must not keep the Bridge alive.
 */
function hasLiveDllSession(): boolean {
  let entries: string[]

  try {
    entries = readdirSync(STATUS_DIRECTORY)
  } catch {
    return false // No status directory yet: nothing is injected.
  }

  for (const entry of entries) {
    const match = /^cs2-(\d+)\.status$/.exec(entry)
    if (!match) continue

    const pid = Number(match[1])
    if (!Number.isInteger(pid) || pid <= 0) continue

    try {
      process.kill(pid, 0) // Signal 0 only probes; nothing is delivered.
      return true
    } catch {
      // The game exited.
    }
  }

  return false
}
async function stopBridgeAfterBrowserSession(): Promise<void> {
  if (bridgeShutdownStarted || !hasSeenBrowserSession || hasActiveBrowserSession()) return

  // Saving Armory must keep working while the game is open even if the browser
  // tab went silent (background tabs stop heartbeating), so a running game with
  // an injected n1ssan-dll holds the Bridge up.
  if (hasLiveDllSession()) return

  // A live Rada feed holds the Bridge up the same way. The observation window
  // is not a browser session, and a match must not be blinded because nobody
  // happened to have the admin page focused at the moment the sweep ran.
  if (hasLiveRadarSession()) return

  bridgeShutdownStarted = true
  if (browserSessionSweep) clearInterval(browserSessionSweep)
  if (attachmentSyncTimer) clearInterval(attachmentSyncTimer)
  if (radarPollTimer) clearInterval(radarPollTimer)
  console.log('No N1SSAN browser sessions remain. Shutting down Bridge.')
  for (const client of armoryEventClients) {
    client.end()
  }
  armoryEventClients.clear()
  bridgeHttpServer?.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5_000).unref()
}

function isTeam(value: unknown): value is Team {
  return value === 'T' || value === 'CT'
}

function isEquipmentSlot(value: unknown): value is EquipmentSlot {
  return (
    value === 'weapon' ||
    value === 'agent' ||
    value === 'knife' ||
    value === 'gloves' ||
    value === 'zeus'
  )
}

function validateSkin(value: unknown, index: number): string[] {
  const errors: string[] = []

  if (!isObject(value)) {
    return [`Item ${index}: expected an object`]
  }

  if (typeof value.id !== 'number' || !Number.isSafeInteger(value.id)) {
    errors.push(`Item ${index}: id must be a safe integer`)
  }

  if (typeof value.weapon !== 'string' || !value.weapon.trim()) {
    errors.push(`Item ${index}: weapon must be a non-empty string`)
  }

  if (typeof value.name !== 'string' || !value.name.trim()) {
    errors.push(`Item ${index}: name must be a non-empty string`)
  }

  if (!isTeam(value.team)) {
    errors.push(`Item ${index}: team must be T or CT`)
  }

  if (!isEquipmentSlot(value.slot)) {
    errors.push(`Item ${index}: invalid slot`)
  }

  if (value.slot === 'weapon') {
    if (typeof value.equippedFor !== 'string' || !value.equippedFor.trim()) {
      errors.push(`Item ${index}: weapon items need equippedFor`)
    }

    if (
      typeof value.float !== 'number' ||
      !Number.isFinite(value.float) ||
      value.float < 0 ||
      value.float > 1
    ) {
      errors.push(`Item ${index}: float must be between 0 and 1`)
    }

    if (
      typeof value.seed !== 'number' ||
      !Number.isSafeInteger(value.seed) ||
      value.seed < 0
    ) {
      errors.push(`Item ${index}: seed must be a non-negative integer`)
    }
  }

  return errors
}

async function saveState(state: SavedState): Promise<void> {
  const temporaryFile = `${LEGACY_STATE_FILE}.tmp`
  const backupFile = `${LEGACY_STATE_FILE}.bak`
  const contents = `${JSON.stringify(state, null, 2)}\n`

  await writeFile(temporaryFile, contents, 'utf8')

  try {
    await copyFile(LEGACY_STATE_FILE, backupFile)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }

  await rename(temporaryFile, LEGACY_STATE_FILE)
}

function queueSave(state: SavedState): Promise<void> {
  const operation = saveQueue.then(() => saveState(state))

  // Keep the queue usable after a failed write.
  saveQueue = operation.catch(() => undefined)

  return operation
}

async function readValidState(filePath: string): Promise<SavedState> {
  const contents = await readFile(filePath, 'utf8')
  const saved: unknown = JSON.parse(contents)

  if (
    !isObject(saved) ||
    saved.version !== 1 ||
    !Array.isArray(saved.skins) ||
    !(
      saved.loadout === null ||
      (
        isObject(saved.loadout) &&
        Number.isSafeInteger(saved.loadout.id) &&
        (saved.loadout.id as number) >= 1 &&
        typeof saved.loadout.profile === 'string' &&
        isTeam(saved.loadout.team) &&
        (
          saved.loadout.teams === undefined ||
          (
            Array.isArray(saved.loadout.teams) &&
            saved.loadout.teams.every(isTeam)
          )
        ) &&
        typeof saved.loadout.receivedAt === 'string' &&
        Number.isSafeInteger(saved.loadout.itemCount) &&
        (saved.loadout.itemCount as number) >= 0
      )
    ) ||
    !Number.isSafeInteger(saved.nextLoadoutId) ||
    (saved.nextLoadoutId as number) < 1
  ) {
    throw new Error(`Invalid saved-data structure in ${filePath}`)
  }

  const restoredErrors = saved.skins.flatMap((skin, index) =>
    validateSkin(skin, index + 1),
  )

  if (restoredErrors.length > 0) {
    throw new Error(
      `Saved skins failed validation in ${filePath}: ${restoredErrors.join('; ')}`,
    )
  }

  const skins = saved.skins as BridgeSkin[]
  const loadout = saved.loadout as LoadoutInfo | null

  if (loadout && loadout.itemCount !== skins.length) {
    throw new Error(
      `Saved loadout metadata does not match its items in ${filePath}`,
    )
  }

  const restoredTeams = [...new Set(skins.map(skin => skin.team))]

  return {
    version: 1,
    nextLoadoutId: saved.nextLoadoutId as number,
    skins,
    loadout: loadout
      ? {
          ...loadout,
          teams: restoredTeams,
        }
      : null,
  }
}

async function restoreState(): Promise<void> {
  const backupFile = `${LEGACY_STATE_FILE}.bak`

  try {
    const saved = await readValidState(LEGACY_STATE_FILE)

    selectedSkins = saved.skins
    latestLoadout = saved.loadout
    nextLoadoutId = saved.nextLoadoutId

    console.log(`Restored ${selectedSkins.length} item(s) from disk.`)
    return
  } catch (primaryError) {
    if ((primaryError as NodeJS.ErrnoException).code === 'ENOENT') {
      // A missing primary file is normal on first startup.
      try {
        await readFile(backupFile, 'utf8')
      } catch (backupError) {
        if ((backupError as NodeJS.ErrnoException).code === 'ENOENT') {
          console.log('No saved loadout yet. Starting with an empty Bridge.')
          return
        }

        throw new Error(
          `Primary save is missing and the backup cannot be read: ${String(backupError)}`,
          { cause: backupError },
        )
      }
    }

    console.error('The primary save could not be loaded:', primaryError)
  }

  let backup: SavedState

  try {
    backup = await readValidState(backupFile)
  } catch (backupError) {
    throw new Error(
      'Bridge recovery failed. Neither the primary save nor its backup is usable. ' +
      'Preserve both files and inspect them before restarting.\n' +
      `Backup error: ${String(backupError)}`,
      { cause: backupError },
    )
  }

  // Preserve an existing damaged primary file without modifying it.
  try {
    await readFile(LEGACY_STATE_FILE, 'utf8')

    const damagedCopy = `${LEGACY_STATE_FILE}.corrupt-${Date.now()}`
    await copyFile(LEGACY_STATE_FILE, damagedCopy)
    console.error(`Preserved the original primary save as: ${damagedCopy}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new Error(
        `A valid backup exists, but the primary file could not be preserved: ${String(error)}`,
        { cause: error },
      )
    }
  }

  // Restore using a temporary file. The backup remains untouched.
  const recoveryFile = `${LEGACY_STATE_FILE}.recovery.tmp`

  await writeFile(
    recoveryFile,
    `${JSON.stringify(backup, null, 2)}\n`,
    'utf8',
  )

  await rename(recoveryFile, LEGACY_STATE_FILE)

  selectedSkins = backup.skins
  latestLoadout = backup.loadout
  nextLoadoutId = backup.nextLoadoutId

  console.log(`Recovered ${selectedSkins.length} item(s) from the backup.`)
}

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin

  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    // Rada authenticates with a session cookie, and the Armory UI is served from
    // another origin on this LAN (Vite's dev server). Without this header the
    // browser drops that cookie and every Rada route answers 401 even after a
    // successful login. Emitted only for origins already in the allowlist below,
    // so a page elsewhere on the network gets neither the origin echo nor
    // credentialed access.
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(204)
    return
  }

  next()
})

app.use(express.json({ limit: '2mb' }))


app.get('/armory/events', (req: Request, res: Response) => {
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()
  res.write(': connected\n\n')
  armoryEventClients.add(res)
  req.on('close', () => armoryEventClients.delete(res))
})

app.get('/armory', (_req: Request, res: Response) => {
  res.json({ data: armoryStore.read() })
})

app.get('/armory/history', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({ data: armoryStore.history() })
})

// What each Storage Unit holds. CS2 keeps the contents, so the Armory reads the
// runtime's record of them and maps the ids back onto its own instances.
app.get('/armory/storage', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')

  let state = ''
  try {
    state = await readFile(TOOLS_FILE, 'utf8')
  } catch {
    // No tool state yet: every unit is empty, which is not an error.
    res.json({ data: { units: [] } })
    return
  }

  let document: ArmoryInventoryDocument | null = null
  try {
    document = JSON.parse(await readFile(ARMORY_INVENTORY_FILE, 'utf8')) as ArmoryInventoryDocument
  } catch {
    // Nothing applied yet, so read the projection the game would be given.
    document = projectArmoryInventory(
      armoryStore.read(),
      armoryCatalogue,
      liveSchema.itemDefinitions ?? null,
    ).document
  }

  res.json({ data: mapStorageUnitContents(state, document) })
})

app.post('/armory/revert', async (req: Request, res: Response) => {
  const revision = isObject(req.body) ? req.body.revision : undefined
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid revision',
        details: ['revision: expected a non-negative integer'],
      },
    })
    return
  }

  try {
    const data = await armoryStore.revert(revision)
    await projectInventoryOrReport()
    publishArmoryEvent('inventory-updated', { revision: data.revision })
    res.json({ data })
  } catch (error) {
    if (error instanceof ArmoryValidationError) {
      res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: error.message, details: error.details } })
      return
    }
    console.error('Failed to revert the Armory inventory:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Inventory could not be restored' } })
  }
})

app.get('/armory/equipment', (_req: Request, res: Response) => {
  const armory = armoryStore.read()
  const data = equipmentStore.read(armory)
  const validationErrors = validateArmoryEquipmentDocument(data, armory)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ data, validationErrors })
})

app.put('/armory/equipment', async (req: Request, res: Response) => {
  if (!isObject(req.body)) {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Invalid equipment request', details: ['Expected a JSON object'] } })
    return
  }
  const { expectedInventoryRevision, data } = req.body
  try {
    const saved = await equipmentStore.replace(
      typeof expectedInventoryRevision === 'number' ? expectedInventoryRevision : Number.NaN,
      data,
      armoryStore.read(),
    )
    res.status(200).json({ data: saved })
  } catch (error) {
    if (error instanceof EquipmentRevisionConflictError) {
      res.status(409).json({ error: { code: 'REVISION_CONFLICT', message: error.message, details: ['Reload Armory and equipment before retrying'] } })
      return
    }
    if (error instanceof EquipmentValidationError) {
      res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: error.message, details: error.details } })
      return
    }
    console.error('Failed to persist Armory equipment:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Armory equipment could not be saved' } })
  }
})


app.get('/loadout/profiles', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({ data: loadoutStore.read() })
})

app.post('/loadout/apply', async (req: Request, res: Response) => {
  if (!isObject(req.body)) {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Invalid Loadout apply request', details: ['Expected a JSON object'] } })
    return
  }

  const profileId = typeof req.body.profileId === 'string' ? req.body.profileId.trim() : ''
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : ''

  if (!profileId) {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'profileId is required', details: [] } })
    return
  }

  try {
    // Loadout stores its own selection of catalogue IDs. Armory inventory is
    // a separate feature and is not consulted, so any catalogue skin may be
    // equipped without an ownership check.
    const saved = await loadoutStore.saveProfile({
      id: profileId,
      name: name || 'Loadout',
      loadouts: req.body.loadouts as LoadoutSelectionSnapshot['loadouts'],
      equipment: req.body.equipment as LoadoutSelectionSnapshot['equipment'],
      skinSettings: req.body.skinSettings as LoadoutSelectionSnapshot['skinSettings'],
    })

    const runtime = await projectRuntimeOrReport()

    // Armory mode reads its glove/knife/agent slots from the equipment document,
    // so the same save publishes the assignments the native runtime consumes.
    const equipment = await syncEquipmentFromActiveLoadout()

    // Apply is the user's explicit choice, so it is also what selects the
    // runtime source. Saving or importing a profile never does this on its own.
    // Only select Loadout when its document is actually on disk.
    const mode = runtime?.written ? 'loadout' : null
    if (mode) await writeRuntimeMode(mode)

    res.status(200).json({ data: saved, runtime, equipment, mode })
  } catch (error) {
    if (error instanceof LoadoutValidationError) {
      res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: error.message, details: error.details } })
      return
    }

    console.error('Failed to apply Loadout:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Loadout could not be applied' } })
  }
})


app.post('/armory/apply', async (_req: Request, res: Response) => {
  try {
    // Refresh the equipment assignments against the current inventory first:
    // they name instances of the profile about to be projected, so an inventory
    // edit must not leave the native runtime resolving removed items.
    const equipment = await syncEquipmentFromActiveLoadout()

    // Write the selected Armory profile before switching the DLL runtime mode,
    // so the native watcher never observes Armory mode with an old document.
    const runtime = await projectInventoryOrReport()

    if (!runtime) {
      res.status(500).json({
        error: { code: 'PROJECTION_FAILED', message: 'Armory inventory could not be projected', details: [] },
      })
      return
    }

    if (!runtime.written) {
      res.status(422).json({
        error: {
          code: 'EMPTY_ARMORY',
          message: 'The active Armory profile could not be projected safely.',
          details: runtime.skippedItems.length > 0
            ? runtime.skippedItems.map(item => `${item.definitionId}: ${item.reason}`)
            : ['Check that its items are supported and resolve against the current catalogue/schema.'],
        },
        runtime,
      })
      return
    }

    await writeRuntimeMode('armory')
    // Applying is also the user saying "I am in the Armory": dismiss the native
    // loading pill exactly as Initiate does.
    await writeArmoryInitiate()
    res.status(200).json({ mode: 'armory', runtime, equipment })
  } catch (error) {
    console.error('Failed to apply Armory inventory:', error)
    res.status(500).json({
      error: { code: 'STORAGE_FAILURE', message: 'Armory inventory could not be applied', details: [] },
    })
  }
})

app.post('/armory/initiate', async (_req: Request, res: Response) => {
  try {
    await writeArmoryInitiate()
    res.status(200).json({ data: { initiated: true } })
  } catch (error) {
    console.error('Failed to record the Armory Initiate:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Initiate could not be recorded' } })
  }
})

app.get('/features', async (_req: Request, res: Response) => {
  res.status(200).json({ data: await readFeatures() })
})

app.post('/features', async (req: Request, res: Response) => {
  if (!isObject(req.body)) {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Expected a JSON object', details: [] } })
    return
  }

  const autoAcceptMatch = req.body.autoAcceptMatch
  const fpsCounter = req.body.fpsCounter
  const online = req.body.online

  if ((autoAcceptMatch !== undefined && typeof autoAcceptMatch !== 'boolean') ||
      (fpsCounter !== undefined && typeof fpsCounter !== 'boolean') ||
      (online !== undefined && typeof online !== 'boolean')) {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: 'Feature toggles must be booleans', details: [] } })
    return
  }

  try {
    const current = await readFeatures()
    const next: FeatureFlags = {
      autoAcceptMatch: typeof autoAcceptMatch === 'boolean' ? autoAcceptMatch : current.autoAcceptMatch,
      fpsCounter: typeof fpsCounter === 'boolean' ? fpsCounter : current.fpsCounter,
      online: typeof online === 'boolean' ? online : current.online,
    }
    await writeFeatures(next)
    res.status(200).json({ data: next })
  } catch (error) {
    console.error('Failed to save extra features:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Extra features could not be saved' } })
  }
})

app.post('/runtime-mode/reset', async (_req: Request, res: Response) => {
  try {
    await writeRuntimeMode('unknown')
    res.status(200).json({ mode: 'unknown' })
  } catch (error) {
    console.error('Failed to reset runtime mode:', error)
    res.status(500).json({
      error: { code: 'STORAGE_FAILURE', message: 'Runtime mode could not be reset', details: [] },
    })
  }
})

app.post('/runtime-mode', async (req: Request, res: Response) => {
  const mode = isObject(req.body) ? req.body.mode : null

  if (mode !== 'loadout' && mode !== 'armory') {
    res.status(400).json({ error: { code: 'VALIDATION_FAILED', message: "mode must be 'loadout' or 'armory'", details: [] } })
    return
  }

  try {
    await writeRuntimeMode(mode)
    const runtime = await projectActiveMode(mode)
    res.status(200).json({ mode, runtime })
  } catch (error) {
    console.error('Failed to select runtime mode:', error)
    res.status(500).json({ error: { code: 'STORAGE_FAILURE', message: 'Runtime mode could not be saved' } })
  }
})

app.put('/armory', async (req: Request, res: Response) => {
  if (!isObject(req.body)) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Invalid Armory request body',
        details: ['Expected a JSON object'],
      },
    })
    return
  }

  const { expectedRevision, data } = req.body

  try {
    const saved = await armoryStore.replace(
      typeof expectedRevision === 'number' ? expectedRevision : Number.NaN,
      data,
    )

    res.status(200).json({ data: saved })
  } catch (error) {
    if (error instanceof ArmoryRevisionConflictError) {
      res.status(409).json({
        error: {
          code: 'REVISION_CONFLICT',
          message: error.message,
          details: ['Reload the latest Armory document before retrying'],
        },
      })
      return
    }

    if (error instanceof ArmoryValidationError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_FAILED',
          message: error.message,
          details: error.details,
        },
      })
      return
    }

    console.error('Failed to persist Armory document:', error)
    res.status(500).json({
      error: {
        code: 'STORAGE_FAILURE',
        message: 'Armory could not save the document',
      },
    })
  }
})


app.get('/integration/snapshot', (_req: Request, res: Response) => {
  const armory = armoryStore.read()
  const data = createLocalIntegrationSnapshot(
    armory,
    selectedSkins,
    latestLoadout,
    undefined,
    equipmentStore.read(armory),
  )

  res.setHeader('Cache-Control', 'no-store')
  res.json({ data })
})


app.get('/integration/simulator', (_req: Request, res: Response) => {
  const armory = armoryStore.read()
  const snapshot = createLocalIntegrationSnapshot(
    armory,
    selectedSkins,
    latestLoadout,
    undefined,
    equipmentStore.read(armory),
  )
  const data = simulateLocalIntegration(snapshot)
  res.setHeader('Cache-Control', 'no-store')
  res.json({ data })
})


app.post('/session/heartbeat', (req: Request, res: Response) => {
  const sessionId = isObject(req.body) ? req.body.sessionId : undefined
  if (typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{12,100}$/.test(sessionId)) {
    res.status(400).json({ error: 'Invalid browser session ID' })
    return
  }
  hasSeenBrowserSession = true
  browserSessions.set(sessionId, Date.now())
  browserSessionGraceUntil = 0
  res.setHeader('Cache-Control', 'no-store')
  res.status(204).end()
})
app.get('/session/active', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({ active: hasActiveBrowserSession(), sessions: browserSessions.size })
})

// Consolidated diagnostics: DLL status record + Bridge state + loader outcome,
// classified with the shared failure taxonomy (failure-taxonomy.md).
// Coverage only: the Loadout names weapons by target and the DLL names native
// slots, so counting each team is the honest comparison between the two files.
async function readEquipmentCoverage() {
  const counts = (assignments: { team?: string }[]) => {
    const result = { T: 0, CT: 0 }
    for (const assignment of assignments) {
      if (assignment.team === 'T') result.T += 1
      else if (assignment.team === 'CT') result.CT += 1
    }
    return result
  }

  const armoryDocument = armoryStore.read()
  const loadout = counts(equipmentStore.read(armoryDocument).assignments)

  let native = { T: 0, CT: 0 }
  try {
    const raw = await readFile(path.join(DATA_DIRECTORY, 'armory-native-equipment.json'), 'utf8')
    const parsed = JSON.parse(raw) as { profiles?: { assignments?: { team?: string }[] }[] }
    for (const profile of parsed.profiles ?? []) {
      const profileCounts = counts(profile.assignments ?? [])
      // The file holds one map per Armory profile; report the fullest one.
      if (profileCounts.T + profileCounts.CT > native.T + native.CT) native = profileCounts
    }
  } catch {
    // The DLL writes this file; it does not exist until a session publishes it.
  }

  return { loadout, native }
}

app.get('/diagnostics', async (_req: Request, res: Response) => {
  const status = readLatestDllStatus()
  const document = buildDiagnostics({
    dll: status?.record ?? null,
    injectorOutcome: readInjectorOutcome(),
    armory: readArmoryStatus(),
    equipment: await readEquipmentCoverage(),
    bridge: {
      online: true,
      runtimeMode: (await readRuntimeMode()) ?? 'unknown',
      armoryRevision: armoryStore.read().revision,
      itemCount: selectedSkins.length,
    },
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json(document)
})

app.get('/online/players', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store')
  res.json({ data: readOnlineStatus() })
})

function controlFailure(res: Response, error: unknown): void {
  if (error instanceof ControlError) {
    res.status(409).json({ ok: false, code: error.code, error: error.message })
    return
  }
  console.error('Control action failed:', error)
  res.status(500).json({ ok: false, code: 'E_CONTROL_FAILED', error: 'The control action failed.' })
}

app.post('/control/reinject', async (_req: Request, res: Response) => {
  try {
    const message = await reinjectRuntime()
    res.status(200).json({ ok: true, message })
  } catch (error) {
    controlFailure(res, error)
  }
})

app.post('/control/restart-bridge', (_req: Request, res: Response) => {
  try {
    scheduleBridgeRestart()
    res.status(202).json({ ok: true, message: 'Restarting the Bridge. Reconnecting…' })
    setTimeout(() => process.exit(0), 350)
  } catch (error) {
    controlFailure(res, error)
  }
})

app.post('/control/restart-game', async (_req: Request, res: Response) => {
  try {
    const message = await scheduleGameRestart()
    res.status(202).json({ ok: true, message })
  } catch (error) {
    controlFailure(res, error)
  }
})

app.get('/health', async (_req: Request, res: Response) => {
  res.json({
    runtimeMode: await readRuntimeMode(),
    app: 'n1ssan-bridge',
    status: 'online',
    port: PORT,
    hasLoadout: latestLoadout !== null,
    loadoutName: latestLoadout?.profile ?? null,
    loadoutId: latestLoadout?.id ?? null,
    itemCount: selectedSkins.length,
    storage: 'json-file',
    armoryRevision: armoryStore.read().revision,
    inventoryProfiles: armoryStore.read().profiles.length,
  })
})


app.get('/skins', (_req: Request, res: Response) => {
  res.json({
    skins: selectedSkins,
    loadout: latestLoadout,
  })
})

app.post('/skins', async (req: Request, res: Response) => {
  if (!isObject(req.body)) {
    res.status(400).json({
      error: 'Invalid request body',
      details: ['Expected a JSON object'],
    })
    return
  }

  const { skins, profile } = req.body

  if (!Array.isArray(skins)) {
    res.status(400).json({
      error: 'Invalid skins',
      details: ['Expected a "skins" array'],
    })
    return
  }

  if (skins.length > MAX_ITEMS) {
    res.status(400).json({
      error: 'Too many items',
      details: [`Maximum allowed items: ${MAX_ITEMS}`],
    })
    return
  }

  if (typeof profile !== 'string' || !profile.trim()) {
    res.status(400).json({
      error: 'Invalid profile',
      details: ['Profile must be a non-empty string'],
    })
    return
  }

  const errors = skins.flatMap((skin, index) =>
    validateSkin(skin, index + 1),
  )

  if (errors.length > 0) {
    res.status(400).json({
      error: 'Loadout validation failed',
      details: errors,
    })
    return
  }

  const acceptedSkins = skins as BridgeSkin[]
  const profileName = profile.trim()

  // The builder always sends both teams, so just store what arrived.
  const combinedSkins = acceptedSkins

  const loadoutId = nextLoadoutId++

  const combinedTeams = [
    ...new Set(combinedSkins.map(skin => skin.team)),
  ] as Team[]

  // "team" on the loadout record reflects whichever team's items
  // appear first in the payload. The important field for both teams
  // is the "teams" array.
  const primaryTeam: Team = combinedTeams[0] ?? 'T'

  const newLoadout: LoadoutInfo = {
    id: loadoutId,
    profile: profileName,
    team: primaryTeam,
    teams: combinedTeams,
    receivedAt: new Date().toISOString(),
    itemCount: combinedSkins.length,
  }

  const newState: SavedState = {
    version: 1,
    nextLoadoutId,
    skins: combinedSkins,
    loadout: newLoadout,
  }

  try {
    await queueSave(newState)

    selectedSkins = combinedSkins
    latestLoadout = newLoadout

    res.status(200).json({
      success: true,
      message: 'Loadout received, validated, and saved',
      loadout: latestLoadout,
      received: acceptedSkins.length,
      stored: selectedSkins.length,
      teams: combinedTeams,
    })
  } catch (error) {
    // Reuse this ID if the disk write failed.
    nextLoadoutId = loadoutId

    console.error('Failed to save loadout:', error)

    res.status(500).json({
      error: 'Loadout was not saved',
      details: ['The previous valid loadout has been preserved'],
    })
  }
})

// ==========================================================================
// Rada — administrator observation (bridge/radar-auth.ts + radar-feed.ts)
// ==========================================================================
//
// Rada is the tournament hosting team's observation interface, not a player
// feature: Armory stays the player-facing surface. Every decision about who may
// see Rada is made here, on the Bridge, because a route the Bridge answers is a
// route any local process can ask for. Hiding the section in the UI is not
// enforcement, so the guard sits above every /radar document and the login is
// the only thing a visitor may reach.
//
// The login is one fixed administrator account, with no registration path, kept
// in its own module so the eventual n1ssan account system can replace this file
// without touching the routes. Credentials come from the environment only
// (`.env` in this directory, which .gitignore keeps out of Git; see
// `.env.example`). The Bridge never returns a credential, a hash, or a session
// id in a document.

// Written by an authenticated enable, read by the native runtime's Rada trigger.
// Same file-watching pattern as n1ssan-features.json: the running game sees a
// toggle without a re-inject, and the trigger never starts Rada on its own.
const RADA_SWITCH_FILE = path.join(DATA_DIRECTORY, 'n1ssan-rada.json')

/**
 * The switch as it is on disk. The toggle must follow the switch, not the feed:
 * after Withdraw the last snapshot stays readable for a few seconds, so a feed
 * test would flip the toggle back on by itself.
 */
function radarSwitchEnabled(): boolean {
  try {
    const parsed = JSON.parse(readFileSync(RADA_SWITCH_FILE, 'utf8')) as { enabled?: unknown }
    return parsed.enabled === true
  } catch {
    return false
  }
}

// Load .env before the credential store is built, and never in tests: a test
// asserts on the environment it was handed, not on someone's local .env.
if (process.env.NODE_ENV !== 'test') {
  const loadedEnv = loadEnvFile(defaultEnvFilePath())
  if (loadedEnv) {
    console.log('Bridge environment file:', loadedEnv.path)
    // Names only. The launcher captures stdout to a log file on disk, so a
    // credential must never be written there.
    console.log('Loaded keys:', loadedEnv.keys.join(', ') || 'none new')
  }
}

const radarAdmin = new AdminCredentials()
const radarSessions = new RadaSessionStore()
const radarLoginThrottle = new LoginThrottle()
const radarEventClients = new Set<Response>()

/**
 * TEMPORARY development switch: `N1SSAN_RADA_DEV_OPEN=1` in the environment
 * file makes every Rada route answer as one fixed administrator, so the
 * observation screen opens without the configured password.
 *
 * It is a session like any other, created once at start-up: because it lives in
 * the session store its emitter token is enrolled, so a feed published by the
 * native component (started from this Bridge) is still accepted. Nothing else
 * about authorization changes - remove the line from the environment file, or
 * set it to `0`, and restart the Bridge, and the login guard is back exactly as
 * it was.
 */
const RADA_DEV_OPEN = String(process.env.N1SSAN_RADA_DEV_OPEN ?? '') === '1'
const radarDevSession = RADA_DEV_OPEN
  ? radarSessions.create({ kind: 'radar-administrator', username: 'dev-open' })
  : null

if (radarDevSession) {
  console.warn(
    'Rada administrator login is DISABLED (N1SSAN_RADA_DEV_OPEN=1). ' +
    'Every Rada request on this Bridge is treated as the dev-open administrator.',
  )
}

if (radarAdmin.plaintextFallback) {
  console.warn(
    'Rada administrator password was read as plaintext. ' +
    'Replace N1SSAN_RADA_ADMIN_PASSWORD with N1SSAN_RADA_ADMIN_PASSWORD_HASH ' +
    '(npx tsx bridge/make-admin-hash.ts) on any Bridge that is not a workstation.',
  )
}

let radarSnapshot: RadarSnapshot | null = null
let radarRejection: FeedRejection | null = null
let radarPollTimer: NodeJS.Timeout | undefined
let radarLastSeq = -1

function publishRadarEvent(event: string, payload: Record<string, unknown>): void {
  const frame = 'event: ' + event + '\ndata: ' + JSON.stringify(payload) + '\n\n'
  for (const client of radarEventClients) {
    try { client.write(frame) } catch { radarEventClients.delete(client) }
  }
}

/**
 * Atomic replace, the same discipline the Armory store uses: a reader never
 * sees a half-written document, which matters most for the file the native
 * runtime is watching.
 */
async function writeJsonDocument(file: string, value: unknown): Promise<void> {
  const temp = `${file}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(temp, file)
}

/**
 * True while a Rada feed is alive. Kept separate from `hasLiveDllSession`:
 * Rada is a separate component with its own pid, and its own state directory,
 * so neither one's lifetime can be inferred from the other.
 */
function hasLiveRadarSession(now = Date.now()): boolean {
  if (radarSnapshot && now - radarSnapshot.observedAtMs < RADAR_STALE_MS * 4) return true
  return readLatestRadarStatus(now).pidAlive
}

/** The three routes that must answer without a session, or login is impossible. */
function isRadarLoginRoute(originalUrl: string): boolean {
  const route = originalUrl.split('?')[0]
  return route === '/radar/login' || route === '/radar/logout' || route === '/radar/session'
}

function radarSessionFor(req: Request): RadaSession | null {
  return radarSessions.authenticate(readCookie(req.headers.cookie, RADAR_SESSION_COOKIE))
}

// Registered before any /radar route below, so a direct fetch to
// /radar/state, a bookmarked URL, or a script on this machine all meet the
// same gate. The guard runs per request and does one map lookup.
app.use('/radar', (req: Request, res: Response, next: NextFunction) => {
  if (isRadarLoginRoute(req.originalUrl)) {
    next()
    return
  }

  const session = radarSessionFor(req) ?? radarDevSession
  if (!session) {
    res.status(401).json({
      error: RADAR_UNAUTHENTICATED_MESSAGE,
      code: 'E_RADA_UNAUTHENTICATED',
      // Tells the UI to show the login popup rather than an empty radar.
      login: '/radar/login',
    })
    return
  }

  res.locals.radaSession = session
  next()
})

app.post('/radar/login', (req: Request, res: Response) => {
  // Same-origin check on a credential post. The Bridge is loopback, but the
  // Armory UI can be reached from another origin on this LAN, and a page
  // elsewhere on the network must not be able to spend the login throttle or
  // log the staff in.
  const origin = req.headers.origin
  if (typeof origin === 'string' && !allowedOrigins.has(origin)) {
    res.status(403).json({ error: 'Origin is not allowed for the Rada login', code: 'E_RADA_ORIGIN' })
    return
  }

  if (!radarAdmin.configured()) {
    res.status(503).json({
      error: 'No Rada administrator account is configured on this Bridge',
      code: 'E_RADA_ADMIN_MISSING',
      action: 'Set N1SSAN_RADA_ADMIN_USER and N1SSAN_RADA_ADMIN_PASSWORD_HASH in the Bridge environment file.',
    })
    return
  }

  const body = isObject(req.body) ? req.body : {}
  const username = typeof body.username === 'string' ? body.username : ''
  const password = typeof body.password === 'string' ? body.password : ''

  const locked = radarLoginThrottle.retryAfterMs(username)
  if (locked > 0) {
    res.status(429).json({
      error: RADAR_LOCKED_MESSAGE,
      code: 'E_RADA_LOGIN_LOCKED',
      retryAfterMs: locked,
    })
    return
  }

  if (!radarAdmin.verify(username, password)) {
    const throttle = radarLoginThrottle.registerFailure(username)
    res.status(401).json({
      // Identical for a wrong username and a wrong password, and reached in
      // the same number of steps: the response must not say which half was
      // wrong, and must not name the configured account.
      error: throttle.locked ? RADAR_LOCKED_MESSAGE : RADAR_DENIED_MESSAGE,
      code: throttle.locked ? 'E_RADA_LOGIN_LOCKED' : 'E_RADA_DENIED',
      ...(throttle.locked ? { retryAfterMs: throttle.retryAfterMs } : {}),
    })
    return
  }

  radarLoginThrottle.registerSuccess(username)
  const session = radarSessions.create(radarAdmin.principal())
  radarSessions.prune()

  res.status(200)
    .setHeader('Set-Cookie', radarSessions.cookieFor(session))
    .json({
      success: true,
      principal: session.principal,
      // The session id and the emitter agent token stay server-side: the
      // browser needs only the cookie.
      authenticated: true,
    })
})

app.post('/radar/logout', (req: Request, res: Response) => {
  const sessionId = readCookie(req.headers.cookie, RADAR_SESSION_COOKIE)
  const destroyed = radarSessions.destroy(sessionId)

  res.status(200)
    .setHeader('Set-Cookie', `${RADAR_SESSION_COOKIE}=; Path=/radar; HttpOnly; SameSite=Strict; Max-Age=0`)
    .json({ success: true, destroyed })
})

app.get('/radar/session', (req: Request, res: Response) => {
  const session = radarSessionFor(req) ?? radarDevSession
  res.status(200).json({
    authenticated: session !== null,
    principal: session ? session.principal : null,
    administratorsConfigured: radarAdmin.configured(),
    // Say so out loud: a page that skips the login must not look like one that
    // passed it.
    devOpen: RADA_DEV_OPEN,
    // Counts only. Tokens are never listed.
    sessions: radarSessions.size(),
  })
})

/**
 * The switch the native runtime watches. Written only behind the guard, so
 * Rada cannot be started by a player: the flag is off in n1ssan-modules.json
 * by default and this file must also name the session that asked.
 */
app.post('/radar/enable', async (req: Request, res: Response) => {
  const session = radarSessionFor(req) ?? radarDevSession
  if (!session) {
    res.status(401).json({ error: RADAR_UNAUTHENTICATED_MESSAGE, code: 'E_RADA_UNAUTHENTICATED' })
    return
  }

  const document = {
    version: 1,
    enabled: true,
    // Handed to the Rada process, echoed into its state document, and matched
    // against this Bridge's enrolled sessions. An unenrolled emitter is not a
    // feed the Bridge will read.
    agent: session.agentToken,
    bridgePort: PORT,
    requestedBy: session.principal.username,
    issuedAtUtc: new Date().toISOString(),
  }

  try {
    await writeJsonDocument(RADA_SWITCH_FILE, document)
  } catch (error) {
    res.status(500).json({ error: 'Rada could not be enabled', code: 'E_RADA_SWITCH_WRITE_FAILED' })
    console.error('Rada switch write failed:', error)
    return
  }

  publishRadarEvent('feed-enabled', { requestedBy: session.principal.username })
  res.status(200).json({ success: true, message: 'Rada activation requested from the native runtime' })
})

app.post('/radar/disable', async (req: Request, res: Response) => {
  const session = radarSessionFor(req) ?? radarDevSession
  if (!session) {
    res.status(401).json({ error: RADAR_UNAUTHENTICATED_MESSAGE, code: 'E_RADA_UNAUTHENTICATED' })
    return
  }

  try {
    await writeJsonDocument(RADA_SWITCH_FILE, {
      version: 1,
      enabled: false,
      agent: '',
      withdrawnAtUtc: new Date().toISOString(),
    })
  } catch (error) {
    res.status(500).json({ error: 'Rada could not be withdrawn', code: 'E_RADA_SWITCH_WRITE_FAILED' })
    console.error('Rada switch write failed:', error)
    return
  }

  res.status(200).json({ success: true, message: 'Rada withdrawn' })
})

/**
 * Pulls the native component's document in and republishes it. Polling a
 * small file on a 500ms tick, rather than a second socket protocol, keeps one
 * ingest path and the Bridge's dependency list at express.
 */
async function pollRadarFeed(): Promise<void> {
  const latest = readLatestRadarSnapshot()

  radarRejection = latest.rejection ?? null
  const previousSeq = radarLastSeq

  if (latest.snapshot) {
    // The snapshot must be published by a process this Bridge enrolled; a
    // leftover file from another session is not a feed.
    if (!radarSessions.enrolledAgentTokens().includes(latest.snapshot.agent)) {
      radarSnapshot = null
      radarRejection = { reason: 'feed agent token is not enrolled by any Rada session' }
      return
    }

    radarSnapshot = latest.snapshot
    radarLastSeq = latest.snapshot.seq
  } else {
    radarSnapshot = null
  }

  if (!radarSnapshot || radarSnapshot.seq === previousSeq) return

  const summary = summarizeFeed(radarSnapshot)
  publishRadarEvent('feed-updated', {
    seq: radarSnapshot.seq,
    observedAtUtc: radarSnapshot.observedAtUtc,
    map: radarSnapshot.map,
    emitterPid: radarSnapshot.emitterPid,
    players: radarSnapshot.players,
    bomb: radarSnapshot.bomb,
    summary,
  })
}

app.get('/radar/state', (_req: Request, res: Response) => {
  void pollRadarFeed()
  const now = Date.now()
  const health = feedHealth(radarSnapshot, now, radarRejection)

  res.setHeader('Cache-Control', 'no-store')
  res.status(health.state === 'FAILED' ? 503 : 200).json({
    data: radarSnapshot,
    health,
    summary: radarSnapshot ? summarizeFeed(radarSnapshot) : null,
    // Which process is feeding, and which login enrolled it.
    enrolled: radarSessions.enrolledAgentTokens().length,
  })
})

app.get('/radar/events', (req: Request, res: Response) => {
  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders()
  res.write(': connected\n\n')
  radarEventClients.add(res)

  if (radarSnapshot) {
    const summary = summarizeFeed(radarSnapshot)
    publishRadarEvent('feed-updated', {
      seq: radarSnapshot.seq,
      observedAtUtc: radarSnapshot.observedAtUtc,
      map: radarSnapshot.map,
      emitterPid: radarSnapshot.emitterPid,
      players: radarSnapshot.players,
      bomb: radarSnapshot.bomb,
      summary,
    })
  }

  req.on('close', () => radarEventClients.delete(res))
})

app.get('/radar/health', (_req: Request, res: Response) => {
  void pollRadarFeed()
  const now = Date.now()
  const status = readLatestRadarStatus(now)

  res.setHeader('Cache-Control', 'no-store')
  res.json({
    feed: feedHealth(radarSnapshot, now, radarRejection),
    process: {
      // The Rada component's own protocol-2 status line (radar-<pid>.status),
      // read by the same parser the DLL status record uses.
      record: status.record,
      pidAlive: status.pidAlive,
      stale: status.stale,
    },
    // Named so the Diagnostics panel can say where the feed is read from
    // without an operator having to know the layout.
    feedDirectory: radarStateDirectories()[0],
    switchFile: RADA_SWITCH_FILE,
    // `enabled` keeps its old meaning (is anything feeding?); `switchEnabled` is
    // the operator's switch, which is what the panel's toggle shows.
    switchEnabled: radarSwitchEnabled(),
    enabled: radarSnapshot !== null || status.pidAlive,
  })
})

/**
 * Rada's own diagnostics, for the Diagnostics section nested under Rada. It
 * reuses DiagnosticSource and worstCondition so the panel reads exactly like
 * the Armory's Stormwatch list, and keeps its own source set so the Armory's
 * /diagnostics document is untouched.
 */
app.get('/radar/diagnostics', (_req: Request, res: Response) => {
  void pollRadarFeed()
  const now = Date.now()
  const status = readLatestRadarStatus(now)
  const health = feedHealth(radarSnapshot, now, radarRejection)
  const summary = radarSnapshot ? summarizeFeed(radarSnapshot) : null

  const feedCondition =
    health.state === 'LIVE' ? 'READY'
    : health.state === 'STALE' ? 'STALE'
    : health.state === 'FAILED' ? 'FAILED'
    : 'UNKNOWN'

  const processCondition =
    status.record === null ? (status.pidAlive ? 'UNKNOWN' : 'UNKNOWN')
    : status.stale ? 'STALE'
    : 'READY'

  // Observation is symmetric or it is a fault: one side named and the other
  // silent is a scanner or schema problem, never a match state.
  const symmetryCondition = summary && summary.playerCount > 0
    ? summary.bothTeamsObserved ? 'READY' : 'DEGRADED'
    : 'UNKNOWN'

  const sources = [
    {
      id: 'rada',
      label: 'Rada activation',
      condition: processCondition,
      code: status.record === null ? 'W_STATUS_MISSING' : status.stale ? 'W_STATUS_STALE' : 'OK',
      message: status.record === null
        ? 'Rada has not published a status record: it is not running, or it never started'
        : `${status.record.state} · ${status.record.reason}`,
      action: status.record === null
        ? 'Press Enable Rada as an authenticated administrator; the native runtime starts the component.'
        : 'No action required.',
      updatedAt: status.record ? status.record.timestamp : null,
    },
    {
      id: 'rada',
      label: 'Observation feed',
      condition: feedCondition,
      code: health.state === 'LIVE' ? 'OK' : health.state === 'STALE' ? 'W_STATUS_STALE' : health.state === 'FAILED' ? 'E_STATUS_INVALID' : 'W_STATUS_MISSING',
      message: health.message,
      action:
        health.state === 'STALE'
          ? 'The Rada process is not refreshing its document. Check its window for a stopped scan.'
          : health.state === 'FAILED'
            ? `The last document was rejected: ${radarRejection?.reason ?? 'unknown'}`
            : 'No action required.',
      updatedAt: radarSnapshot ? radarSnapshot.observedAtUtc : null,
    },
    {
      id: 'rada',
      label: 'Both teams observed',
      condition: symmetryCondition,
      code: symmetryCondition === 'READY' ? 'OK' : symmetryCondition === 'DEGRADED' ? 'W_STATUS_STALE' : 'W_STATUS_MISSING',
      message: summary
        ? `T ${summary.teamCounts.T} · CT ${summary.teamCounts.CT} · other ${summary.teamCounts.other} · positioned ${summary.positionedCount}/${summary.playerCount} · map ${summary.map || 'unknown'}`
        : 'No players observed yet',
      action: summary && !summary.bothTeamsObserved
        ? 'Only one side is being named. The offsets or the schema sweep are the likely fault; compare with the Rada process log.'
        : 'No action required.',
      updatedAt: radarSnapshot ? radarSnapshot.observedAtUtc : null,
    },
  ]

  res.setHeader('Cache-Control', 'no-store')
  res.json({
    protocol: STATUS_PROTOCOL,
    generatedAt: new Date(now).toISOString(),
    condition: worstCondition([
      feedCondition as DiagnosticCondition,
      processCondition as DiagnosticCondition,
      symmetryCondition as DiagnosticCondition,
    ]),
    sources,
    feed: radarSnapshot
      ? {
          seq: radarSnapshot.seq,
          emitterPid: radarSnapshot.emitterPid,
          map: radarSnapshot.map,
          observedAtUtc: radarSnapshot.observedAtUtc,
          playerCount: radarSnapshot.players.length,
          summary,
        }
      : null,
    principal: (res.locals.radaSession as RadaSession | null)?.principal ?? null,
  })
})

if (process.env.N1SSAN_WEB_DIST) {
  const webDistDirectory = path.resolve(process.env.N1SSAN_WEB_DIST)
  const webIndexFile = path.join(webDistDirectory, 'index.html')

  app.get('/loadout', (_req, res, next) => {
    res.sendFile(webIndexFile, err => {
      if (err) next(err)
    })
  })

  app.use(express.static(webDistDirectory, {
    fallthrough: true,
    index: ['index.html'],
  }))
  console.log('Production web assets:', webDistDirectory)
}
app.use(
  (
    err: Error & { status?: number },
    _req: Request,
    res: Response,
    // FIXED: Express only recognises 4-argument middleware as an error
    // handler. The `next` parameter must be present in the signature even
    // though it is not called in this branch.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next: NextFunction,
  ) => {
    if (err instanceof SyntaxError && err.status === 400) {
      res.status(400).json({
        error: 'Malformed JSON',
        details: ['Request body must contain valid JSON'],
      })
      return
    }

    console.error('n1ssan Bridge error:', err.message)

    res.status(500).json({
      error: 'Internal Bridge error',
    })
  },
)

async function start(): Promise<void> {
  // Create the sole persistent-data directory before any store reads or writes.
  await mkdir(DATA_DIRECTORY, { recursive: true })
  console.log('Canonical configuration directory:', DATA_DIRECTORY)
  if (process.env.NODE_ENV !== 'test') {
    await migrateLegacyConfigurations({
      dataDirectory: DATA_DIRECTORY,
      legacyRoot: process.cwd(),
    })
  }
  // If recovery fails, don't launch with empty state.
  await restoreState()
  await armoryStore.initialize()
  await equipmentStore.initialize(armoryStore.read())
  await loadoutStore.initialize()

  // Nothing is applied until the user picks a profile and clicks Apply to CS2.
  // The mode file is neutralised on every start: a selection belongs to the
  // session that made it, and the DLL ignores a selection it did not see change.
  await writeRuntimeMode('unknown')

  // Rada is observation, so it always starts withdrawn: a switch left on by the
  // previous session is cleared here, and the administrator enables it from the
  // panel when the match is to be observed. A failure is reported but does not
  // stop the Bridge, which has to keep serving the rest of the Armory.
  try {
    await writeJsonDocument(RADA_SWITCH_FILE, {
      version: 1,
      enabled: false,
      agent: '',
      withdrawnAtUtc: new Date().toISOString(),
    })
  } catch (error) {
    console.error('Rada switch could not be reset at start-up:', error)
  }

  bridgeHttpServer = app.listen(PORT, HOST, () => {
    console.log(`n1ssan Bridge running at http://${HOST}:${PORT}`)
    console.log(`Health check: http://${HOST}:${PORT}/health`)
    console.log(`Latest received skins: http://${HOST}:${PORT}/skins`)
    console.log(`Persistent loadout data file: ${DATA_FILE}`)
    console.log(`Persistent Armory data file: ${ARMORY_FILE}`)
    // Administrator-only. Listed so an operator can see the section exists
    // without being able to read it: every document under /radar answers 401
    // until an administrator session is issued by /radar/login.
    console.log(`Rada login: http://${HOST}:${PORT}/radar/login (administrator only)`)
  })
  browserSessionSweep = setInterval(() => { void stopBridgeAfterBrowserSession() }, 2_000)
  attachmentSyncTimer = setInterval(syncObservedAttachments, 2_000)
  // The Rada component writes its snapshot; the Bridge is the only reader, so
  // this tick is what turns a file on disk into the SSE stream the admin page
  // consumes. It only runs while a session exists, and stops with the Bridge.
  // The native component writes a snapshot every 100 ms; polling at the same
  // rate makes the markers move with the game instead of in half-second steps.
  radarPollTimer = setInterval(() => { void pollRadarFeed() }, 100)
}

async function syncObservedAttachments(): Promise<void> {
  try {
    await attachmentsSync.pollKills()
    const result = await attachmentsSync.poll()
    if (result.merged > 0) {
      const document = armoryStore.read()
      publishArmoryEvent('attachments-updated', {
        profileId: document.activeProfileId,
        revision: document.revision,
        merged: result.merged,
      })
      console.log(`Armory attachments merged into the profile: ${result.merged} item(s)`)
    } else if (result.reason !== 'idle' && result.reason !== 'no detection file' && result.reason !== 'no records') {
      console.log(`Armory attachments: ${result.reason}`)
    }
  } catch (error) {
    console.error('Armory attachment sync failed:', error instanceof Error ? error.message : error)
  }
}

void start().catch(error => {
  console.error('n1ssan Bridge could not start safely:', error)
  process.exitCode = 1
})
