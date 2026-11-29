import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ARMORY_SCHEMA_VERSION,
  validateArmoryDocument,
  type ArmoryDocument,
} from '../src/armory/contracts.ts'

export class ArmoryRevisionConflictError extends Error {
  constructor() {
    super('Armory changed since it was last read')
    this.name = 'ArmoryRevisionConflictError'
  }
}

export type ArmoryHistoryEntry = {
  revision: number
  savedAt: string
  itemCount: number
}

// Ten documents is enough to undo a bad import or a delete without turning the
// config directory into an archive; the file itself is one small JSON document.
const HISTORY_LIMIT = 10

export class ArmoryValidationError extends Error {
  readonly details: string[]

  constructor(details: string[]) {
    super('Armory document validation failed')
    this.name = 'ArmoryValidationError'
    this.details = details
  }
}

function createEmptyDocument(): ArmoryDocument {
  const now = new Date().toISOString()
  return {
    schemaVersion: ARMORY_SCHEMA_VERSION,
    revision: 0,
    activeProfileId: 'profile-main',
    profiles: [{
      id: 'profile-main',
      name: 'Main inventory',
      items: [],
      createdAt: now,
      updatedAt: now,
    }],
  }
}

function cloneDocument(document: ArmoryDocument): ArmoryDocument {
  return structuredClone(document)
}

// v6.10 removed the Armory's own Storage Unit container model: a unit is the
// Storage Unit tool it always was in game (definition 1201), and nothing claims
// to sit inside one, because CS2 keeps what a player puts in it. A document
// written before v6.10 still carries kind 'storage_unit' and containerId links,
// so it is converted on read - an upgrade must never quarantine, or empty, an
// inventory that was valid under the old rules.
const STORAGE_UNIT_TOOL_DEFINITION = 'cs2:tool:external:tool-storage-unit'

function migrateContainerItems(value: unknown): { document: unknown; changed: boolean } {
  const document = value as { profiles?: unknown } | null
  if (!document || typeof document !== 'object' || !Array.isArray(document.profiles)) {
    return { document: value, changed: false }
  }

  let changed = false

  for (const profile of document.profiles as unknown[]) {
    const items = (profile as { items?: unknown } | null)?.items
    if (!Array.isArray(items)) continue

    for (const item of items as unknown[]) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>

      if ('containerId' in record) {
        delete record.containerId
        changed = true
      }

      if (record.kind !== 'storage_unit') continue
      record.kind = 'tool'
      record.definitionId = STORAGE_UNIT_TOOL_DEFINITION
      record.quantity = 1
      changed = true
    }
  }

  return { document: value, changed }
}

// v7.34 of the native DLL stamped a container drop's creation time from the
// injected process's uptime instead of the wall clock, so the Armory recorded
// that drop as 1970-01-01 - and CS2, which orders the inventory by item id,
// sorted it below every other item. Only records dated before 2000 are
// repaired; a real date is left exactly as it is.
//
// The unboxing moment is rebuilt from what the drop still carries: the seven-day
// trade lock is written from the same `time()` call as the date, so the date is
// the lock minus seven days, and the save that stored the drop is the fallback.
const EARLIEST_SANE_DATE_MS = Date.UTC(2000, 0, 1)
const TRADE_LOCK_MS = 7 * 24 * 60 * 60 * 1000

function parsedDate(value: unknown): number {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN
}

function repairedDropDate(record: Record<string, unknown>): string {
  const customization = record.customization
  const tradableAfter = customization && typeof customization === 'object'
    ? parsedDate((customization as Record<string, unknown>).tradableAfter)
    : Number.NaN

  if (Number.isFinite(tradableAfter) && tradableAfter - TRADE_LOCK_MS >= EARLIEST_SANE_DATE_MS) {
    return new Date(tradableAfter - TRADE_LOCK_MS).toISOString()
  }

  const savedAt = parsedDate(record.updatedAt)

  return new Date(
    Number.isFinite(savedAt) && savedAt >= EARLIEST_SANE_DATE_MS ? savedAt : Date.now(),
  ).toISOString()
}

function migrateDropTimestamps(value: unknown): { document: unknown; changed: boolean } {
  const document = value as { profiles?: unknown } | null
  if (!document || typeof document !== 'object' || !Array.isArray(document.profiles)) {
    return { document: value, changed: false }
  }

  let changed = false

  for (const profile of document.profiles as unknown[]) {
    const items = (profile as { items?: unknown } | null)?.items
    if (!Array.isArray(items)) continue

    for (const item of items as unknown[]) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const createdAt = parsedDate(record.createdAt)

      if (Number.isFinite(createdAt) && createdAt >= EARLIEST_SANE_DATE_MS) continue

      record.createdAt = repairedDropDate(record)
      changed = true
    }
  }

  return { document: value, changed }
}

export class ArmoryStore {
  private document: ArmoryDocument = createEmptyDocument()
  private writeQueue: Promise<void> = Promise.resolve()
  private historyEntries: { revision: number; savedAt: string; document: ArmoryDocument }[] = []

  private readonly filePath: string
  private readonly historyPath: string

constructor(filePath: string) {
  this.filePath = filePath
  this.historyPath = `${filePath}.history.json`
}

  async initialize(): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true })
    await this.loadHistory()

    try {
      this.document = await this.readDocument(this.filePath)
      return
    } catch (primaryError) {
      if ((primaryError as NodeJS.ErrnoException).code === 'ENOENT') {
        try {
          this.document = await this.readDocument(`${this.filePath}.bak`)
          await this.persist(this.document, false)
          return
        } catch (backupError) {
          if ((backupError as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new Error('Armory primary and backup files could not be restored', {
              cause: backupError,
            })
          }

          this.document = createEmptyDocument()
          await this.persist(this.document)
          return
        }
      }

      try {
        this.document = await this.readDocument(`${this.filePath}.bak`)
      } catch (backupError) {
        throw new Error('Armory storage is invalid and its backup is unavailable', {
          cause: backupError,
        })
      }

      // Keep the invalid primary file intact; persist the validated backup.
      const damagedPath = `${this.filePath}.corrupt-${Date.now()}`
      await copyFile(this.filePath, damagedPath)
      await this.persist(this.document, false)
    }
  }

  read(): ArmoryDocument {
    return cloneDocument(this.document)
  }

  replace(expectedRevision: number, candidate: unknown): Promise<ArmoryDocument> {
    const operation = this.writeQueue.then(async () => {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new ArmoryValidationError(['expectedRevision: expected a non-negative safe integer'])
      }

      if (expectedRevision !== this.document.revision) {
        throw new ArmoryRevisionConflictError()
      }

      // A browser tab opened before the drop-date repair still holds the 1970
      // records; this keeps a save from carrying them back in.
      candidate = migrateDropTimestamps(candidate).document

      const errors = validateArmoryDocument(candidate)
      if (errors.length > 0) throw new ArmoryValidationError(errors)

      if (
        typeof candidate !== 'object' ||
        candidate === null ||
        (candidate as Record<string, unknown>).revision !== expectedRevision
      ) {
        throw new ArmoryValidationError([
          'data.revision: must match expectedRevision',
        ])
      }

      const next = {
        ...(candidate as ArmoryDocument),
        revision: this.document.revision + 1,
      }

      const nextErrors = validateArmoryDocument(next)
      if (nextErrors.length > 0) throw new ArmoryValidationError(nextErrors)

      await this.recordHistory(this.document)
      await this.persist(next)
      this.document = next
      return cloneDocument(next)
    })

    this.writeQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  history(): ArmoryHistoryEntry[] {
    return this.historyEntries.map(entry => ({
      revision: entry.revision,
      savedAt: entry.savedAt,
      itemCount: entry.document.profiles.reduce(
        (count, profile) => count + profile.items.length,
        0,
      ),
    }))
  }

  // Restores one kept revision as a new revision, so the revert itself stays
  // undoable and a stale browser tab still gets a revision conflict.
  revert(revision: number): Promise<ArmoryDocument> {
    const operation = this.writeQueue.then(async () => {
      const entry = this.historyEntries.find(candidate => candidate.revision === revision)
      if (!entry) {
        throw new ArmoryValidationError([`history: revision ${revision} is not kept`])
      }

      const restored = {
        ...structuredClone(entry.document),
        revision: this.document.revision + 1,
      }

      const errors = validateArmoryDocument(restored)
      if (errors.length > 0) throw new ArmoryValidationError(errors)

      await this.recordHistory(this.document)
      await this.persist(restored)
      this.document = restored
      return cloneDocument(restored)
    })

    this.writeQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async recordHistory(document: ArmoryDocument): Promise<void> {
    this.historyEntries = this.historyEntries.filter(
      entry => entry.revision !== document.revision,
    )
    this.historyEntries.unshift({
      revision: document.revision,
      savedAt: new Date().toISOString(),
      document: structuredClone(document),
    })

    if (this.historyEntries.length > HISTORY_LIMIT) {
      this.historyEntries.length = HISTORY_LIMIT
    }

    await this.persistHistory()
  }

  private async persistHistory(): Promise<void> {
    // History is a convenience, never a reason for a save to fail.
    try {
      const temporary = `${this.historyPath}.tmp`
      await writeFile(temporary, JSON.stringify({ version: 1, entries: this.historyEntries }), 'utf8')
      await rename(temporary, this.historyPath)
    } catch {
      // Ignore: the next successful save rewrites it.
    }
  }

  private async loadHistory(): Promise<void> {
    try {
      const parsed: unknown = JSON.parse(await readFile(this.historyPath, 'utf8'))
      const entries = (parsed as { entries?: unknown }).entries
      if (!Array.isArray(entries)) return

      this.historyEntries = entries
        .filter((entry): entry is { revision: number; savedAt: string; document: ArmoryDocument } =>
          typeof entry === 'object' && entry !== null &&
          typeof (entry as Record<string, unknown>).revision === 'number' &&
          typeof (entry as Record<string, unknown>).savedAt === 'string' &&
          (entry as Record<string, unknown>).document !== undefined,
        )
        .map(entry => ({
          ...entry,
          document: migrateDropTimestamps(
            migrateContainerItems(entry.document).document,
          ).document as ArmoryDocument,
        }))
        .filter(entry => validateArmoryDocument(entry.document).length === 0)
        .slice(0, HISTORY_LIMIT)
    } catch {
      // A missing or broken history file simply starts empty.
    }
  }

  private async readDocument(filePath: string): Promise<ArmoryDocument> {
    const contents = await readFile(filePath, 'utf8')
    const containers = migrateContainerItems(JSON.parse(contents))
    const migrated = migrateDropTimestamps(containers.document)
    const errors = validateArmoryDocument(migrated.document)

    if (errors.length > 0) {
      throw new ArmoryValidationError(errors)
    }

    const document = migrated.document as ArmoryDocument

    // Rewrite the file once, so the primary stops carrying the fields v6.10
    // removed instead of depending on this conversion at every start. The
    // backup file is only read, never written from here.
    if ((containers.changed || migrated.changed) && filePath === this.filePath) {
      await this.persist(document, false)
    }

    return document
  }

  private async persist(document: ArmoryDocument, backupCurrent = true): Promise<void> {
    const temporaryPath = `${this.filePath}.tmp`
    const backupPath = `${this.filePath}.bak`

    await writeFile(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8')

    if (backupCurrent) {
      try {
        await copyFile(this.filePath, backupPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }

    await rename(temporaryPath, this.filePath)
  }
}
