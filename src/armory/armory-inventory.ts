import { toCatalogueDefinition, type CatalogueSourceRecord } from './catalogue-identity.ts'
import { caseDefinitionFromId, keyDefinitionFromId } from './containers.ts'
import { souvenirStickerKits } from './souvenir-roll.ts'
import type {
  ArmoryDocument,
  CatalogueDefinition,
  InventoryItemInstance,
} from './contracts.ts'
import type { LiveSchemaItem } from './runtime-config.ts'

/**
 * Inventory document consumed by the native runtime to recreate the active
 * Armory profile inside CS2's local inventory.
 *
 * This is independent of Loadout: it describes what the player owns, not what
 * is equipped.
 */
export type ArmoryInventoryItem = {
  instanceId: string
  definitionId: string
  definitionIndex: number
  paintKit: number
  float: number
  seed: number
  statTrak: boolean
  /** Kills saved on the instance; the runtime continues the counter from here. */
  statTrakKills?: number
  quality: number
  rarity: number
  customName: string | null
  kind:
    | 'skin' | 'sticker' | 'charm' | 'graffiti' | 'music_kit' | 'tool' | 'patch' | 'collectible'
    | 'case' | 'key'
  /**
   * When the Armory added this instance, in milliseconds. The runtime puts it
   * in the projected item id, because CS2 lists the inventory by id: this is
   * what keeps Armory items on top and a newly added one ahead of the rest.
   */
  createdAtMs?: number
  stickerKit?: number
  /** CS2 "music id" attribute of a music kit item. */
  musicKit?: number
  /** "sprays remaining" of an unsealed graffiti. */
  spraysRemaining?: number
  /** "spray tint id" (1-19) of a tinted graffiti; absent for a plain pattern. */
  sprayTint?: number
  keychain?: number
  keychainSeed?: number
  /** CS2's "items count": a Charm Detachment Pack's three detachments. */
  itemsCount?: number
  /** A named Storage Unit's label date (seconds), so CS2 offers "put in" at once. */
  modificationDate?: number
  /** A Sticker Slab's sealed sticker; the charm is invisible without it. */
  keychainSticker?: number
  /** CS2 attribute 75, "Tradable After", in seconds; absent when it has none. */
  tradableAfter?: number
  /** Stickers and charm, flattened: one fixed key per value. */
  [attachmentKey: string]: number | string | boolean | null | undefined
}

export type ArmoryInventoryDocument = {
  version: 3
  /** 1 = the runtime understands the flat sticker / charm keys below. */
  attachmentsVersion: 1
  generatedAt: string
  source: 'armory'
  profileId: string
  /** Profile revision this projection was built from. */
  inventoryRevision: number
  items: ArmoryInventoryItem[]
}

export type SkippedInventoryItem = {
  instanceId: string
  definitionId: string
  reason: string
}

export type ArmoryInventoryProjection = {
  document: ArmoryInventoryDocument
  skipped: SkippedInventoryItem[]
}

export type ArmoryCatalogueEntry = {
  definition: CatalogueDefinition
  weapon: string
  name: string
}

const RARITY_NUMBER: Record<string, number> = {
  'Consumer Grade': 1,
  'Base Grade': 1,
  'Industrial Grade': 2,
  'High Grade': 2,
  'Mil-Spec Grade': 3,
  'Mil-Spec': 3,
  'Remarkable': 3,
  'Restricted': 4,
  'Exotic': 4,
  'Classified': 5,
  'Extraordinary': 5,
  'Covert': 6,
  'Master': 6,
  'Contraband': 7,
}

// CS2 base definitions used for the shared sticker / charm items. The kit id
// lives in the "sticker slot 0 id" / "keychain slot 0 id" attributes.
const DEF_STICKER = 1209
const DEF_KEYCHAIN = 1355
// Graffiti and music kits the Armory imports. Their kit id travels in
// "sticker slot 0 id" / "music id", exactly how Lootline writes them: the
// definition is the item type, the attribute is which pattern or anthem it is.
//
// Graffiti is projected UNSEALED (1349), not as the sealed 1348 a case gives
// out. Unsealing is a Game Coordinator action, so a locally injected sealed
// graffiti can never be opened - CS2 also only equips an unsealed one into its
// "spray0" slot. Lootline does the same: its unsealed drop is DEF_SPRAY_PAINT.
//
// Its identity is the pattern kit in "sticker slot 0 id" plus, for a tinted
// pattern, the colour in "spray tint id": CS2 builds the card's image from kit
// and tint, so a tinted graffiti without the tint lists with no preview.
const DEF_SPRAY_PAINT = 1349
const DEF_MUSIC_KIT = 1314
// CS2 has one patch tool for every patch; which patch it is lives in the
// "sticker slot 0 id" attribute (Lootline's NewItem.stickerKit:
// "stickers / patches / graffiti").
const DEF_PATCH = 4609
// Lootline's tools: the Storage Unit ("casket", 1201), a Name Tag (1200), the
// StatTrak Swap Tool (1324) and a Charm Detachment Pack (4950). They are plain
// items of their own definition; only the pack and a named unit carry anything
// extra.
const DEF_CHARM_DETACH_PACK = 4950
const CHARM_DETACHMENTS_PER_PACK = 3
// The four Tools-tab items, named by their canonical Armory definition id. The
// Bridge is never handed the browser's tool catalogue, so without this the
// projection had no definition index for a tool and skipped it as unsupported -
// which is why an added Storage Unit or Detachment Pack never reached CS2. The
// numbers are Lootline's own (unboxer.h 42-47) and match `catalogue.ts`.
const TOOL_DEFINITIONS: Record<string, number> = {
  'cs2:tool:external:tool-storage-unit': 1201,
  'cs2:tool:external:tool-name-tag': 1200,
  'cs2:tool:external:tool-stattrak-swap': 1324,
  'cs2:tool:external:tool-charm-detachment-pack': 4950,
}
// The charges CS2 gives a freshly unsealed graffiti.
const SPRAY_CHARGES = 50

/** Catalogue index keyed by canonical Armory definition ID. */
export function buildArmoryCatalogue(
  records: CatalogueSourceRecord[],
): Map<string, ArmoryCatalogueEntry> {
  const index = new Map<string, ArmoryCatalogueEntry>()

  for (const record of records) {
    const definition = toCatalogueDefinition({ ...record })
    index.set(definition.id, {
      definition,
      weapon: (record.weapon ?? '').trim(),
      name: record.name,
    })
  }

  return index
}

function clampFloat(value: number | null | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(1, Math.max(0, value))
}

function rarityNumber(rarity: string | null): number {
  if (!rarity) return 4
  return RARITY_NUMBER[rarity] ?? 4
}

/**
 * Attribute 75 "Tradable After" in seconds: CS2 shows the date on the item and
 * refuses to trade it before then. A drop carries it; anything added by hand
 * does not, because the Armory's items are not Valve's to hold.
 */
function tradableAfterSeconds(instance: InventoryItemInstance): number {
  const raw = instance.customization?.tradableAfter
  if (!raw) return 0
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? Math.max(1, Math.floor(ms / 1000)) : 0
}

/**
 * Flattens an instance's attachment state into the runtime document's fixed
 * keys. Kept flat on purpose: the native reader scans a single object per item.
 */
/**
 * Sticker kit / keychain id from a canonical definition id, for catalogue rows
 * the Bridge never receives. "cs2:sticker:bymykel-stickers:sticker-123" -> 123.
 */
// A Sticker Slab is a charm drawn from the sticker sealed inside it: CS2 shows
// the slab from that sealed sticker kit, and the charm itself is the display
// case (keychain 37). Slabs are named "sticker_slab-<sealed sticker kit>".
export function slabFromDefinitionId(definitionId: string): { sealedStickerKit: number } | null {
  const match = /(?:^|:)sticker_slab-(\d+)$/i.exec(decodeURIComponent(definitionId))
  if (!match) return null

  const sealedStickerKit = Number(match[1])
  return Number.isSafeInteger(sealedStickerKit) && sealedStickerKit > 0 ? { sealedStickerKit } : null
}

/**
 * A graffiti's pattern kit and colour variant from a canonical definition id.
 * ByMykel's graffiti ids are "graffiti-<pattern kit>" for a plain pattern and
 * "graffiti-<pattern kit>_<tint>" for one of the 19 colour variants, and that
 * tint number is exactly CS2's "spray tint id".
 */
export function graffitiFromDefinitionId(
  definitionId: string,
): { kit: number; tint: number } | null {
  const tail = definitionId.slice(definitionId.lastIndexOf(':') + 1)
  if (!tail) return null

  const match = /^graffiti-(\d+)(?:_(\d+))?$/i.exec(decodeURIComponent(tail))
  if (!match) return null

  const kit = Number(match[1])
  if (!Number.isSafeInteger(kit) || kit <= 0) return null

  const tint = match[2] ? Number(match[2]) : 0
  return { kit, tint: Number.isSafeInteger(tint) && tint > 0 ? tint : 0 }
}

/**
 * The number behind a patch or collectible instance id. The Bridge is never
 * handed the browser's patch or collectible catalogue, and ByMykel's id carries
 * the same number as its `def_index` ("cs2:patch:bymykel-patches:patch-5109" ->
 * 5109), so the projection can make the item without the catalogue - the way a
 * sticker's kit id is read back. For a patch that number is its patch kit, not
 * an item definition.
 */
export function flatItemNumberFromDefinitionId(definitionId: string): number | null {
  const tail = definitionId.slice(definitionId.lastIndexOf(':') + 1)
  if (!tail) return null

  const match = /^(?:patch|collectible)-(\d+)$/i.exec(decodeURIComponent(tail))
  if (!match) return null

  const index = Number(match[1])
  return Number.isSafeInteger(index) && index > 0 && index <= 65535 ? index : null
}

export function kitFromDefinitionId(definitionId: string): number | null {
  const tail = definitionId.slice(definitionId.lastIndexOf(':') + 1)
  if (!tail) return null

  const match = /(?:sticker|charm|keychain|graffiti|music[-_ ]?kit)-?(\d+)$/i.exec(decodeURIComponent(tail))
  if (!match) return null

  const kit = Number(match[1])
  return Number.isSafeInteger(kit) && kit > 0 ? kit : null
}

function attachmentFields(instance: InventoryItemInstance): Record<string, number> {
  const fields: Record<string, number> = {}
  const attachments = instance.attachments
  if (!attachments) return fields

  for (const sticker of attachments.stickers) {
    const slot = sticker.slot
    fields[`sticker${slot}Kit`] = sticker.kitId
    fields[`sticker${slot}Wear`] = sticker.wear
    fields[`sticker${slot}Scale`] = sticker.scale
    fields[`sticker${slot}Rotation`] = sticker.rotation
    fields[`sticker${slot}OffsetX`] = sticker.offsetX
    fields[`sticker${slot}OffsetY`] = sticker.offsetY
    if (sticker.schema !== null) fields[`sticker${slot}Schema`] = sticker.schema
  }

  const charm = attachments.charm
  if (charm) {
    fields.charmKit = charm.kitId
    fields.charmSeed = charm.seed
    fields.charmX = charm.x
    fields.charmY = charm.y
    fields.charmZ = charm.z
    if (charm.stickerKitId !== null) fields.charmSticker = charm.stickerKitId
    if (charm.highlightId !== null) fields.charmHighlight = charm.highlightId
  }

  return fields
}

/**
 * The gold stickers a Souvenir carries, in its first free sticker slots. A
 * sticker the player already applied in CS2 owns its slot and is never
 * replaced; spare slots stay empty when there are not four.
 */
function souvenirAttachmentFields(instance: InventoryItemInstance): Record<string, number> {
  const fields: Record<string, number> = {}
  const kits = souvenirStickerKits(instance.id)
  if (kits.length === 0) return fields

  const taken = new Set((instance.attachments?.stickers ?? []).map(sticker => sticker.slot))
  let slot = 0

  for (const kit of kits) {
    while (slot < 4 && taken.has(slot)) slot += 1
    if (slot >= 4) break
    if (!Number.isSafeInteger(kit) || kit <= 0) continue

    fields[`sticker${slot}Kit`] = kit
    fields[`sticker${slot}Wear`] = 0
    fields[`sticker${slot}Scale`] = 1
    fields[`sticker${slot}Rotation`] = 0
    fields[`sticker${slot}OffsetX`] = 0
    fields[`sticker${slot}OffsetY`] = 0
    taken.add(slot)
    slot += 1
  }

  return fields
}

export function projectArmoryInventory(
  armory: ArmoryDocument,
  catalogue: Map<string, ArmoryCatalogueEntry>,
  schemaItems: LiveSchemaItem[] | null,
): ArmoryInventoryProjection {
  const profile = armory.profiles.find(item => item.id === armory.activeProfileId)
  const schemaIndex = new Map<number, LiveSchemaItem>()

  for (const item of schemaItems ?? []) {
    if (typeof item.definitionIndex === 'number') schemaIndex.set(item.definitionIndex, item)
  }

  const items: ArmoryInventoryItem[] = []
  const skipped: SkippedInventoryItem[] = []

  for (const instance of profile?.items ?? []) {
    // Skins are individual instances. A stacked sticker or charm is still one
    // item per unit in the game's inventory, so it is projected as that many
    // instances — CS2 consumes one when the player applies it.
    const copies = instance.kind === 'skin' ? 1 : Math.max(1, Math.floor(instance.quantity))

    if (instance.kind === 'skin' && instance.quantity !== 1) {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: 'stacked skins are not supported',
      })
      continue
    }

    const entry = catalogue.get(instance.definitionId)

    // Graffiti and music kits are stocked like stickers: one game item per
    // unit. The Armory catalogue for them lives in the browser, so the kit id
    // is read back out of the canonical instance id when the Bridge has no
    // catalogue entry of its own.
    if (instance.kind === 'graffiti' || instance.kind === 'music_kit') {
      // A tinted graffiti's id carries its colour too; the kit id is resolved
      // the same way for both, the tint only makes the card match the pattern.
      const spray = instance.kind === 'graffiti'
        ? graffitiFromDefinitionId(instance.definitionId)
        : null

      const kit = (instance.kind === 'graffiti'
        ? entry?.definition.stickerKitId ?? spray?.kit
        : entry?.definition.musicKitId) ?? kitFromDefinitionId(instance.definitionId)

      if (!kit) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: instance.kind === 'graffiti'
            ? 'no graffiti kit ID could be resolved'
            : 'no music kit ID could be resolved',
        })
        continue
      }

      for (let copy = 0; copy < copies; ++copy) {
        items.push({
          instanceId: copies > 1 ? `${instance.id}#${copy}` : instance.id,
          definitionId: instance.definitionId,
          definitionIndex: instance.kind === 'graffiti' ? DEF_SPRAY_PAINT : DEF_MUSIC_KIT,
          paintKit: 0,
          float: 0.001,
          seed: 0,
          statTrak: false,
          quality: 4,
          rarity: rarityNumber(entry?.definition.rarity ?? null),
          customName: null,
          kind: instance.kind,
          ...(instance.kind === 'graffiti'
            ? {
              stickerKit: kit,
              spraysRemaining: SPRAY_CHARGES,
              ...(spray && spray.tint > 0 ? { sprayTint: spray.tint } : {}),
            }
            : { musicKit: kit }),
        })
      }
      continue
    }

    if (instance.kind === 'sticker' || instance.kind === 'charm') {
      // Sticker and charm catalogues live in the browser and never reach the
      // Bridge, so the kit id also comes from the canonical instance id
      // ("cs2:sticker:bymykel-stickers:sticker-123").
      const slab = instance.kind === 'charm' ? slabFromDefinitionId(instance.definitionId) : null

      const kit = (instance.kind === 'sticker'
        ? entry?.definition.stickerKitId
        : slab ? 37 : entry?.definition.keychainId) ?? kitFromDefinitionId(instance.definitionId)

      if (!kit) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: instance.kind === 'sticker'
            ? 'no sticker kit ID could be resolved'
            : 'no keychain ID could be resolved',
        })
        continue
      }

      // A slab's sealed sticker comes from its definition id, or from the
      // catalogue entry when the Bridge happens to know it.
      const sealedStickerKit = slab?.sealedStickerKit ?? entry?.definition.sealedStickerKit ?? 0

      const charmSeed = typeof instance.customization?.seed === 'number'
        ? instance.customization.seed
        : 0

      for (let copy = 0; copy < copies; ++copy) {
        items.push({
          instanceId: copies > 1 ? `${instance.id}#${copy}` : instance.id,
          definitionId: instance.definitionId,
          definitionIndex: instance.kind === 'sticker' ? DEF_STICKER : DEF_KEYCHAIN,
          paintKit: 0,
          float: 0.001,
          seed: 0,
          statTrak: false,
          quality: 4,
          rarity: rarityNumber(entry?.definition.rarity ?? null),
          customName: null,
          kind: instance.kind,
          ...(instance.kind === 'sticker'
            ? { stickerKit: kit }
            : {
              keychain: kit,
              keychainSeed: charmSeed,
              // A Sticker Slab is drawn from the sticker sealed inside it, and the
              // slab's own catalogue entry is what names that sticker.
              ...(sealedStickerKit > 0 ? { keychainSticker: sealedStickerKit } : {}),
            }),
        })
      }
      continue
    }

    // A tool is a game item of its own definition, exactly as Lootline adds
    // it: a Storage Unit, a Name Tag, the StatTrak Swap Tool or a Charm
    // Detachment Pack. Nothing is linked to anything else - CS2 keeps what is
    // put inside a Storage Unit - so the item projects from its definition alone.
    if (instance.kind === 'tool') {
      const definitionIndex = entry?.definition.gameDefinitionId ?? TOOL_DEFINITIONS[instance.definitionId]

      if (!definitionIndex) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: 'no CS2 definition index could be resolved',
        })
        continue
      }

      const customName = instance.customization?.customName?.trim() || null
      // Lootline dates a named unit the moment it is named, because CS2 asks
      // for a name until the unit carries a modification date (without one the
      // game offers neither "put in" nor "look inside"). The instance's own
      // createdAt is that moment, kept stable across projections.
      const named = definitionIndex === 1201 && !!customName
      const createdAt = instance.createdAt ? Date.parse(instance.createdAt) : Number.NaN

      // A tool stack is one game item per unit, exactly like a sticker stack:
      // an account can hold many Storage Units (up to 100), and a quantity of
      // two must reach CS2 as two units instead of one. Each extra copy gets a
      // numbered id ("instance#1", "instance#2") so it has an identity of its
      // own, while the plain instance id stays on the first copy - that is the
      // id a unit's stored contents name, so keeping it is what stops an added
      // unit from replacing the one that already holds items.
      for (let copy = 0; copy < copies; ++copy) {
        items.push({
          instanceId: copy === 0 ? instance.id : `${instance.id}#${copy}`,
          definitionId: instance.definitionId,
          definitionIndex,
          paintKit: 0,
          float: 0.001,
          seed: 0,
          statTrak: false,
          quality: 4,
          rarity: 1,
          customName,
          kind: 'tool',
          ...(definitionIndex === DEF_CHARM_DETACH_PACK
            ? { itemsCount: CHARM_DETACHMENTS_PER_PACK }
            : {}),
          ...(named && Number.isFinite(createdAt)
            ? { modificationDate: Math.max(1, Math.floor(createdAt / 1000)) }
            : {}),
        })
      }
      continue
    }

    // A case or a key is one game item of its own definition: CS2's own Unlock
    // button opens the case, and the runtime rolls what comes out of it. The
    // Armory only has to hand the two items to the game.
    if (instance.kind === 'case' || instance.kind === 'key') {
      const definitionIndex = entry?.definition.gameDefinitionId ??
        (instance.kind === 'case'
          ? caseDefinitionFromId(instance.definitionId)
          : keyDefinitionFromId(instance.definitionId))

      if (!definitionIndex) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: 'no CS2 definition index could be resolved',
        })
        continue
      }

      if (schemaItems && !schemaIndex.has(definitionIndex)) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: `definition ${definitionIndex} is not in the live CS2 schema`,
        })
        continue
      }

      for (let copy = 0; copy < copies; ++copy) {
        items.push({
          instanceId: copies > 1 ? `${instance.id}#${copy}` : instance.id,
          definitionId: instance.definitionId,
          definitionIndex,
          paintKit: 0,
          float: 0.001,
          seed: 0,
          statTrak: false,
          quality: 4,
          rarity: rarityNumber(entry?.definition.rarity ?? null),
          customName: null,
          kind: instance.kind,
        })
      }
      continue
    }

    // A pin, coin, medal or trophy (a collectible) IS its item definition. A
    // patch is not: CS2 has ONE #CSGO_Tool_Patch for every patch and names which
    // one in "sticker slot 0 id", exactly like a sticker. ByMykel's def_index for
    // a patch is that kit id (4551 is patch_boss in the sticker-kit table), so
    // projecting it as a definition creates whatever unrelated item holds that
    // number - 4551 is a coin.
    if (instance.kind === 'patch' || instance.kind === 'collectible') {
      // The Bridge catalogue only carries skins and knives: the number comes out
      // of the instance id, the way a sticker's kit id does. Without it every
      // added patch and pin was skipped as unsupported.
      const number = entry?.definition.gameDefinitionId ??
        flatItemNumberFromDefinitionId(instance.definitionId)
      const patchKit = instance.kind === 'patch' ? flatItemNumberFromDefinitionId(instance.definitionId) : null
      const definitionIndex = instance.kind === 'patch' ? DEF_PATCH : number

      if (instance.kind === 'patch' && !patchKit) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: 'no patch kit ID could be resolved',
        })
        continue
      }

      if (!definitionIndex) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: 'no CS2 definition index could be resolved',
        })
        continue
      }

      if (schemaItems && !schemaIndex.has(definitionIndex)) {
        skipped.push({
          instanceId: instance.id,
          definitionId: instance.definitionId,
          reason: `definition ${definitionIndex} is not in the live CS2 schema`,
        })
        continue
      }

      for (let copy = 0; copy < copies; ++copy) {
        items.push({
          instanceId: copies > 1 ? `${instance.id}#${copy}` : instance.id,
          definitionId: instance.definitionId,
          definitionIndex,
          paintKit: 0,
          float: 0.001,
          seed: 0,
          statTrak: false,
          quality: 4,
          rarity: rarityNumber(entry?.definition.rarity ?? null),
          customName: null,
          kind: instance.kind,
          // A patch's identity: the same "sticker slot 0 id" a sticker carries.
          ...(patchKit ? { stickerKit: patchKit } : {}),
        })
      }
      continue
    }

    if (!entry) {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: 'catalogue definition not found',
      })
      continue
    }

    if (instance.kind !== 'skin') {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: `kind '${instance.kind}' is not written to the game inventory yet`,
      })
      continue
    }

    const definitionIndex = entry.definition.gameDefinitionId
    const paintKit = entry.definition.paintKitId ?? 0

    if (!definitionIndex) {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: 'no CS2 definition index could be resolved',
      })
      continue
    }

    const schemaItem = schemaIndex.get(definitionIndex)

    if (schemaItems && !schemaItem) {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: `definition ${definitionIndex} is not in the live CS2 schema`,
      })
      continue
    }

    if (paintKit !== 0 && schemaItem && Array.isArray(schemaItem.compatiblePaintKitIds) &&
        !schemaItem.compatiblePaintKitIds.includes(paintKit)) {
      skipped.push({
        instanceId: instance.id,
        definitionId: instance.definitionId,
        reason: `paint kit ${paintKit} is not compatible with definition ${definitionIndex}`,
      })
      continue
    }

    const customization = instance.customization
    // A Souvenir is quality 12 and never StatTrak. Knives and gloves have no
    // Souvenir quality (Lootline's GetBaseQuality wins for anything but a
    // weapon), so the flag is ignored there.
    const souvenir = customization?.souvenir === true && definitionIndex < 500
    const statTrak = !souvenir && customization?.statTrak?.enabled === true

    items.push({
      instanceId: instance.id,
      definitionId: instance.definitionId,
      definitionIndex,
      paintKit,
      float: clampFloat(customization?.float ?? entry.definition.minFloat, 0.001),
      seed: typeof customization?.seed === 'number' ? customization.seed : 0,
      statTrak,
      ...(statTrak
        ? { statTrakKills: Math.max(0, Math.trunc(customization?.statTrak?.kills ?? 0)) }
        : {}),
      quality: souvenir ? 12 : statTrak ? 9 : definitionIndex >= 500 ? 3 : 4,
      rarity: rarityNumber(entry.definition.rarity),
      customName: customization?.customName?.trim() || null,
      kind: 'skin',
      ...attachmentFields(instance),
      ...(souvenir ? souvenirAttachmentFields(instance) : {}),
      ...(tradableAfterSeconds(instance) > 0
        ? { tradableAfter: tradableAfterSeconds(instance) }
        : {}),
    })
  }

  // Every item carries the moment its instance was added. CS2 orders the
  // inventory by item id, newest first, so the runtime derives an id from this
  // (Lootline's own ids are `ID_BASE + time` for exactly that reason).
  const createdAtByInstance = new Map<string, number>()
  for (const instance of profile?.items ?? []) {
    const ms = instance.createdAt ? Date.parse(instance.createdAt) : Number.NaN
    if (Number.isFinite(ms)) createdAtByInstance.set(instance.id, ms)
  }

  for (const item of items) {
    const baseId = item.instanceId.split('#')[0]
    const createdAtMs = createdAtByInstance.get(baseId)
    if (createdAtMs !== undefined) item.createdAtMs = createdAtMs
  }

  return {
    document: {
      version: 3,
      attachmentsVersion: 1,
      generatedAt: new Date().toISOString(),
      source: 'armory',
      profileId: armory.activeProfileId,
      inventoryRevision: armory.revision,
      items,
    },
    skipped,
  }
}
