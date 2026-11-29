import { readFile, rename, writeFile } from 'node:fs/promises'
import type { ArmoryDocument, InventoryItemInstance, ItemAttachments } from '../src/armory/contracts.ts'
import { validateAttachments } from '../src/armory/contracts.ts'

/**
 * Merges sticker / charm state that the native runtime observed in CS2 into the
 * Armory profile.
 *
 * The DLL writes a detection file when the player changes a weapon's stickers or
 * charm in the game's own inventory screen; the Bridge is the only writer of
 * `armory-data.json`, so it validates and merges those records here. Nothing is
 * ever applied to the game from this direction.
 */

export type DetectedRecord = {
  seq?: unknown
  /** `container_open` records describe a case the player opened in CS2. */
  kind?: unknown
  container?: unknown
  instanceId?: unknown
  projectedItemId?: unknown
  complete?: unknown
  stableForMs?: unknown
  observedAt?: unknown
  attachments?: unknown
  consumedToolInstanceId?: unknown
  consumedToolKind?: unknown
}

/** A case opened in CS2, as the runtime reports it. */
export type DetectedContainerOpen = {
  caseInstanceId?: unknown
  keyInstanceId?: unknown
  dropInstanceId?: unknown
  definition?: unknown
  paintKit?: unknown
  float?: unknown
  seed?: unknown
  statTrak?: unknown
  souvenir?: unknown
  rarity?: unknown
  quality?: unknown
  createdAt?: unknown
  tradableAfter?: unknown
}

/**
 * Takes one unit of a projected instance off the profile and returns the base id
 * it was stored under, or null when nothing matched.
 *
 * Stacked tools are projected with a unit identity suffix (baseId#N) while the
 * profile stores the stack under baseId with a quantity, so a numeric suffix
 * inside the current stack resolves to its base. Never a different item by
 * guess.
 */
function consumeProjectedUnit(
  profile: { items: InventoryItemInstance[] },
  instanceId: string,
): string | null {
  let index = profile.items.findIndex(item => item.id === instanceId)
  let baseId = instanceId

  if (index < 0) {
    const unitMatch = /^(.*)#(\d+)$/.exec(instanceId)
    if (unitMatch) {
      const unitIndex = Number(unitMatch[2])
      const baseIndex = profile.items.findIndex(item => item.id === unitMatch[1])
      const baseItem = baseIndex >= 0 ? profile.items[baseIndex] : undefined

      if (
        baseItem &&
        Number.isSafeInteger(unitIndex) &&
        Number.isSafeInteger(baseItem.quantity) &&
        baseItem.quantity > 0 &&
        unitIndex <= baseItem.quantity
      ) {
        index = baseIndex
        baseId = baseItem.id
      }
    }
  }

  if (index < 0) return null

  const item = profile.items[index]
  if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) return null

  if (item.quantity === 1) {
    profile.items.splice(index, 1)
  } else {
    item.quantity -= 1
    item.updatedAt = new Date().toISOString()
  }

  return baseId
}

export type DetectionDocument = {
  source?: unknown
  profileId?: unknown
  inventoryRevision?: unknown
  seq?: unknown
  records?: unknown
}

export type AttachmentsSyncOptions = {
  detectionPath: string
  ackPath: string
  /** Live StatTrak counts written by the DLL, merged into every instance. */
  killsPath?: string
  read: () => ArmoryDocument
  replace: (expectedRevision: number, candidate: unknown) => Promise<ArmoryDocument>
  /**
   * The Armory catalogue definition a dropped weapon definition + paint kit
   * names. Null when the catalogue does not carry that finish, in which case the
   * drop is kept in the game but not in the profile.
   */
  resolveDropDefinition?: (definition: number, paintKit: number) => string | null
  /** Called after a successful merge, e.g. to re-project the inventory. */
  onMerged?: (mergedInstanceIds: string[]) => Promise<void>
}

export type AttachmentsSyncResult = {
  merged: number
  skipped: number
  ackedSeq: number
  reason: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asSeq(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
}

export class AttachmentsSync {
  private readonly options: AttachmentsSyncOptions
  private lastAckedSeq = 0
  private running = false
  private runningKills = false

  constructor(options: AttachmentsSyncOptions) {
    this.options = options
  }

  /** One poll. Safe to call on an interval; overlapping calls are skipped. */
  async poll(): Promise<AttachmentsSyncResult> {
    const empty: AttachmentsSyncResult = { merged: 0, skipped: 0, ackedSeq: this.lastAckedSeq, reason: 'idle' }

    if (this.running) return { ...empty, reason: 'busy' }
    this.running = true

    try {
      return await this.mergeOnce()
    } finally {
      this.running = false
    }
  }

  /**
   * Merges the StatTrak counts the DLL read off the equipped weapons.
   *
   * The game keeps the live counter; the DLL hands it back per Armory instance
   * and this is the only place that writes it into the profile, so reloading the
   * same skin continues from the count it stopped at.
   */
  async pollKills(): Promise<number> {
    const path = this.options.killsPath

    if (!path || this.runningKills) return 0
    this.runningKills = true

    try {
      let parsed: unknown

      try {
        parsed = JSON.parse(await readFile(path, 'utf8'))
      } catch {
        return 0
      }

      if (!isRecord(parsed) || !isRecord(parsed.kills)) return 0

      const document = this.options.read()
      const candidate = structuredClone(document) as ArmoryDocument
      const profile = candidate.profiles.find(item => item.id === candidate.activeProfileId)

      if (!profile) return 0

      const mergedInstanceIds: string[] = []

      for (const [instanceId, value] of Object.entries(parsed.kills as Record<string, unknown>)) {
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) continue

        const instance = profile.items.find(item => item.id === instanceId)

        if (!instance) continue

        const saved = instance.customization?.statTrak?.kills
        const current = typeof saved === 'number' && Number.isSafeInteger(saved) ? saved : 0

        if (value <= current) continue

        instance.customization = {
          ...instance.customization,
          statTrak: { enabled: true, kills: value },
        } as InventoryItemInstance['customization']
        instance.updatedAt = new Date().toISOString()
        mergedInstanceIds.push(instanceId)
      }

      if (mergedInstanceIds.length === 0) return 0

      try {
        await this.options.replace(document.revision, candidate)
      } catch (error) {
        console.error('StatTrak merge deferred:', error instanceof Error ? error.message : error)
        return 0
      }

      if (this.options.onMerged) {
        await this.options.onMerged(mergedInstanceIds)
      }

      return mergedInstanceIds.length
    } finally {
      this.runningKills = false
    }
  }

  private async mergeOnce(): Promise<AttachmentsSyncResult> {
    const document = this.options.read()
    const detection = await this.readDetection()

    if (!detection) {
      return { merged: 0, skipped: 0, ackedSeq: this.lastAckedSeq, reason: 'no detection file' }
    }

    const records = Array.isArray(detection.records) ? detection.records : []
    if (records.length === 0) {
      return { merged: 0, skipped: 0, ackedSeq: this.lastAckedSeq, reason: 'no records' }
    }

    // A record is only trustworthy for the profile and projection it was read
    // from. A mismatched revision means the profile changed under the game, so
    // the observation describes an inventory that no longer exists.
    if (detection.profileId !== document.activeProfileId) {
      return this.ack(detection, 'records belong to another profile')
    }

    if (asSeq(detection.inventoryRevision) !== document.revision) {
      return this.ack(detection, 'records belong to another inventory revision')
    }

    const profile = document.profiles.find(candidate => candidate.id === document.activeProfileId)
    if (!profile) {
      return this.ack(detection, 'active profile is missing')
    }

    const candidate = structuredClone(document) as ArmoryDocument
    const candidateProfile = candidate.profiles.find(item => item.id === candidate.activeProfileId)
    if (!candidateProfile) {
      return this.ack(detection, 'active profile is missing')
    }

    const mergedInstanceIds: string[] = []
    let skipped = 0
    let highestSeq = this.lastAckedSeq

    for (const raw of records) {
      if (!isRecord(raw)) {
        skipped += 1
        continue
      }

      const record = raw as DetectedRecord
      const seq = asSeq(record.seq)
      if (seq <= this.lastAckedSeq) continue
      highestSeq = Math.max(highestSeq, seq)

      if (record.complete !== true) {
        skipped += 1
        continue
      }

      // A case the player opened in CS2. The runtime rolled the drop, made it in
      // the local inventory and took the case and its key; the Armory has to
      // follow, or the next Apply would put the case back and lose the drop.
      if (record.kind === 'container_open') {
        const open = isRecord(record.container) ? (record.container as DetectedContainerOpen) : null
        if (!open) {
          skipped += 1
          continue
        }

        const dropInstanceId =
          typeof open.dropInstanceId === 'string' ? open.dropInstanceId.trim() : ''
        const definition = typeof open.definition === 'number' ? open.definition : 0
        const paintKit = typeof open.paintKit === 'number' ? open.paintKit : 0
        const definitionId = this.options.resolveDropDefinition?.(definition, paintKit) ?? null
        const createdAt = typeof open.createdAt === 'string' && Number.isFinite(Date.parse(open.createdAt))
          ? open.createdAt
          : new Date().toISOString()

        // One unit of the case and of the key, the way CS2 spends them.
        const consume = (kind: 'case' | 'key', value: unknown) => {
          const id = typeof value === 'string' ? value.trim() : ''
          if (!id) return

          const index = candidateProfile.items.findIndex(item => item.id === id && item.kind === kind)
          if (index < 0) return

          const item = candidateProfile.items[index]
          if (Number.isSafeInteger(item.quantity) && item.quantity > 1) {
            item.quantity -= 1
            item.updatedAt = new Date().toISOString()
          } else {
            candidateProfile.items.splice(index, 1)
          }
        }

        consume('case', open.caseInstanceId)
        consume('key', open.keyInstanceId)

        if (!dropInstanceId || !definitionId) {
          // The case and key are spent either way; the drop stays in the game as
          // a native item the catalogue cannot describe.
          skipped += 1
          continue
        }

        // A replayed record must not add the same drop twice.
        if (!candidateProfile.items.some(item => item.id === dropInstanceId)) {
          candidateProfile.items.push({
            id: dropInstanceId,
            definitionId,
            kind: 'skin',
            quantity: 1,
            customization: {
              float: typeof open.float === 'number' ? Math.min(1, Math.max(0, open.float)) : 0.001,
              seed: typeof open.seed === 'number' ? Math.round(open.seed) : 0,
              statTrak: open.statTrak === true ? { enabled: true, kills: 0 } : null,
              souvenir: open.souvenir === true,
              customName: null,
              ...(typeof open.tradableAfter === 'string' && Number.isFinite(Date.parse(open.tradableAfter))
                ? { tradableAfter: open.tradableAfter }
                : {}),
            },
            createdAt,
            updatedAt: new Date().toISOString(),
          })
          mergedInstanceIds.push(dropInstanceId)
        }

        continue
      }

      // A tool the runtime spent in the player's place (the Charm Detachment
      // Pack). The instance has to leave this profile, or the next Apply hands
      // the pack straight back and CS2's popup never sees it stay gone.
      if (record.kind === 'tool_consumed') {
        const spentId = typeof record.instanceId === 'string' ? record.instanceId.trim() : ''
        const baseId = spentId ? consumeProjectedUnit(candidateProfile, spentId) : null

        if (!baseId) {
          skipped += 1
          continue
        }

        mergedInstanceIds.push(baseId)
        continue
      }

      const instanceId = typeof record.instanceId === 'string' ? record.instanceId : ''
      const instance = instanceId
        ? candidateProfile.items.find(item => item.id === instanceId)
        : undefined

      if (!instance) {
        skipped += 1
        continue
      }

      if (instance.attachments?.origin === 'manual') {
        // Explicitly authored data is never replaced by an observation.
        skipped += 1
        continue
      }

      // The DLL reports the attributes only; provenance is the Bridge's to add.
      const observed: ItemAttachments = {
        ...(record.attachments as Omit<ItemAttachments, 'origin' | 'observedAt' | 'observedInventoryRevision'>),
        origin: 'native',
        observedAt: typeof record.observedAt === 'string' ? record.observedAt : new Date().toISOString(),
        observedInventoryRevision: document.revision,
      }

      const errors = validateAttachments(observed, `items[${instanceId}]`)
      if (errors.length > 0) {
        skipped += 1
        continue
      }

      const consumedToolId =
        typeof record.consumedToolInstanceId === 'string' ? record.consumedToolInstanceId : ''
      // A patch is applied to an agent the same way a sticker is applied to a
      // weapon, and the tool is used up the same way.
      const consumedToolKind =
        record.consumedToolKind === 'sticker' || record.consumedToolKind === 'charm' ||
        record.consumedToolKind === 'patch'
          ? record.consumedToolKind
          : null

      // The same detection record can be replayed if the Bridge stops after
      // committing the profile but before writing its acknowledgement. The
      // sourceInstanceId embedded in the attachment makes consumption idempotent.
      const sourceAlreadyRecorded = consumedToolId !== '' && (
        instance.attachments?.stickers.some(sticker => sticker.sourceInstanceId === consumedToolId) ||
        instance.attachments?.charm?.sourceInstanceId === consumedToolId
      )

      if (consumedToolId && consumedToolKind && !sourceAlreadyRecorded) {
        // Stacked tools are projected with a unit identity suffix (baseId#N),
        // while the Armory profile stores the stack under baseId with quantity.
        // Resolve only a numeric suffix whose unit falls within the current stack.
        let toolIndex = candidateProfile.items.findIndex(item => item.id === consumedToolId)

        if (toolIndex < 0) {
          const unitMatch = /^(.*)#(\d+)$/.exec(consumedToolId)
          if (unitMatch) {
            const unitIndex = Number(unitMatch[2])
            const baseIndex = candidateProfile.items.findIndex(item => item.id === unitMatch[1])
            const baseItem = baseIndex >= 0 ? candidateProfile.items[baseIndex] : undefined

            // Accept zero- or one-based unit numbering, but never an index
            // greater than the number of units in the stack.
            if (
              baseItem &&
              Number.isSafeInteger(unitIndex) &&
              Number.isSafeInteger(baseItem.quantity) &&
              baseItem.quantity > 0 &&
              unitIndex <= baseItem.quantity
            ) {
              toolIndex = baseIndex
            }
          }
        }

        const tool = toolIndex >= 0 ? candidateProfile.items[toolIndex] : undefined

        if (tool && tool.kind === consumedToolKind && Number.isSafeInteger(tool.quantity) && tool.quantity > 0) {
          if (tool.quantity === 1) {
            candidateProfile.items.splice(toolIndex, 1)
          } else {
            tool.quantity -= 1
            tool.updatedAt = new Date().toISOString()
          }
        } else {
          // Keep the attachment observation even if its source item is already
          // absent or inconsistent; never consume a different item by guess.
          skipped += 1
        }
      }

      instance.attachments = observed
      instance.updatedAt = new Date().toISOString()
      mergedInstanceIds.push(instanceId)
    }

    if (mergedInstanceIds.length === 0) {
      return this.ack({ seq: highestSeq }, 'nothing to merge')
    }

    candidateProfile.updatedAt = new Date().toISOString()

    try {
      await this.options.replace(document.revision, candidate)
    } catch (error) {
      // A concurrent write wins; the records stay pending and are retried with
      // the new revision, so no observation is lost or applied twice.
      console.error('Attachment merge deferred:', error instanceof Error ? error.message : error)
      return { merged: 0, skipped, ackedSeq: this.lastAckedSeq, reason: 'revision conflict' }
    }

    if (this.options.onMerged) {
      await this.options.onMerged(mergedInstanceIds)
    }

    return this.ack({ seq: highestSeq }, `merged ${mergedInstanceIds.length}`, mergedInstanceIds.length)
  }

  private async readDetection(): Promise<DetectionDocument | null> {
    try {
      const text = await readFile(this.options.detectionPath, 'utf8')
      const parsed: unknown = JSON.parse(text)
      return isRecord(parsed) ? (parsed as DetectionDocument) : null
    } catch {
      return null
    }
  }

  private async ack(
    detection: { seq?: unknown },
    reason: string,
    merged = 0,
  ): Promise<AttachmentsSyncResult> {
    const seq = asSeq(detection.seq)

    if (seq > this.lastAckedSeq) {
      this.lastAckedSeq = seq
      const temporaryPath = `${this.options.ackPath}.tmp`
      const payload = `${JSON.stringify({ ackedSeq: seq, updatedAt: new Date().toISOString() }, null, 2)}\n`

      try {
        await writeFile(temporaryPath, payload, 'utf8')
        await rename(temporaryPath, this.options.ackPath)
      } catch (error) {
        console.error('Attachment ack could not be written:', error instanceof Error ? error.message : error)
      }
    }

    return { merged, skipped: 0, ackedSeq: this.lastAckedSeq, reason }
  }
}
