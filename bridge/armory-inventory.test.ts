import test from 'node:test'
import assert from 'node:assert/strict'

import type { ArmoryDocument } from '../src/armory/contracts.ts'
import {
  buildArmoryCatalogue,
  projectArmoryInventory,
} from '../src/armory/armory-inventory.ts'

const catalogue = buildArmoryCatalogue([
  { id: 1, weapon: 'AK-47', name: 'Redline', type: 'Rifles', rarity: 'Classified', paintKit: 282, minFloat: 0, maxFloat: 0.8 },
  { id: 'skin-abc', weapon: 'Bayonet', name: 'Fade', type: 'Knives', rarity: 'Covert', paintIndex: 38, minFloat: 0, maxFloat: 0.08 },
])

const schema = [
  { definitionIndex: 7, compatiblePaintKitIds: [0, 282] },
  { definitionIndex: 500, compatiblePaintKitIds: [0, 38] },
  // A pin is its own definition; every patch is the one patch tool, and the
  // projection checks that definition against the live schema.
  { definitionIndex: 4609, compatiblePaintKitIds: [0] },
  { definitionIndex: 6115, compatiblePaintKitIds: [0] },
  // A case and a key are plain items of their own definitions, which CS2
  // unlocks itself.
  { definitionIndex: 4904, compatiblePaintKitIds: [0] },
  { definitionIndex: 1203, compatiblePaintKitIds: [0] },
]

const timestamp = '2026-11-06T00:00:00.000Z'

function armoryWith(items: ArmoryDocument['profiles'][number]['items']): ArmoryDocument {
  return {
    schemaVersion: 1,
    revision: 1,
    activeProfileId: 'profile-main',
    profiles: [{
      id: 'profile-main',
      name: 'Main',
      createdAt: timestamp,
      updatedAt: timestamp,
      items,
    }],
  }
}

function instance(overrides: Partial<ArmoryDocument['profiles'][number]['items'][number]> = {}) {
  return {
    id: 'instance-1',
    definitionId: 'cs2:skin:n1ssan-skins:1',
    kind: 'skin' as const,
    quantity: 1,
    customization: null as ArmoryDocument['profiles'][number]['items'][number]['customization'],
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides,
  }
}

test('projects owned skin instances into the inventory document', () => {
  const result = projectArmoryInventory(
    armoryWith([instance({
      customization: { float: 0.2, seed: 7, statTrak: null, customName: 'Redline #1' },
    })]),
    catalogue,
    schema,
  )

  assert.equal(result.document.items.length, 1)
  assert.deepEqual(result.document.items[0], {
    instanceId: 'instance-1',
    definitionId: 'cs2:skin:n1ssan-skins:1',
    definitionIndex: 7,
    paintKit: 282,
    float: 0.2,
    seed: 7,
    statTrak: false,
    quality: 4,
    rarity: 5,
    customName: 'Redline #1',
    kind: 'skin',
    // The runtime puts this in the item id so CS2 lists the newest item first.
    createdAtMs: Date.parse(timestamp),
  })
})

test('projects a Souvenir as quality 12 with StatTrak forced off', () => {
  const result = projectArmoryInventory(
    armoryWith([instance({
      customization: { float: 0.2, seed: 7, statTrak: { enabled: true, kills: 3 }, souvenir: true, customName: null },
    })]),
    catalogue,
    schema,
  )

  assert.equal(result.document.items.length, 1)
  assert.equal(result.document.items[0].quality, 12)
  assert.equal(result.document.items[0].statTrak, false)
})

test('never projects a Souvenir on a knife', () => {
  const result = projectArmoryInventory(
    armoryWith([instance({
      id: 'instance-knife',
      definitionId: 'cs2:skin:n1ssan-knives:skin-abc',
      customization: { float: 0.01, seed: 1, statTrak: null, souvenir: true, customName: null },
    })]),
    catalogue,
    schema,
  )

  assert.equal(result.document.items[0].quality, 3)
})

test('marks StatTrak instances with quality 9 and unusual knives with quality 3', () => {
  const result = projectArmoryInventory(
    armoryWith([
      instance({
        id: 'instance-st',
        customization: { float: 0.1, seed: 1, statTrak: { enabled: true, kills: 42 }, customName: null },
      }),
      instance({ id: 'instance-knife', definitionId: 'cs2:skin:n1ssan-knives:skin-abc' }),
    ]),
    catalogue,
    schema,
  )

  const statTrak = result.document.items.find(item => item.instanceId === 'instance-st')
  const knife = result.document.items.find(item => item.instanceId === 'instance-knife')

  assert.equal(statTrak?.quality, 9)
  assert.equal(statTrak?.statTrak, true)
  assert.equal(knife?.definitionIndex, 500)
  assert.equal(knife?.quality, 3)
})

test('projects a sticker entry and skips a stacked skin', () => {
  const result = projectArmoryInventory(
    armoryWith([
      instance({ id: 'sticker-1', kind: 'sticker', definitionId: 'cs2:sticker:bymykel-stickers:sticker-1' }),
      instance({ id: 'stack-1', quantity: 3 }),
    ]),
    catalogue,
    schema,
  )

  // The sticker becomes a real inventory item (CS2 consumes one per apply);
  // a stacked skin is still invalid.
  assert.equal(result.document.items.length, 1)
  assert.equal(result.document.items[0].instanceId, 'sticker-1')
  assert.equal(result.document.items[0].stickerKit, 1)
  assert.equal(result.skipped.length, 1)
  assert.equal(result.skipped[0].instanceId, 'stack-1')
})

test('skips paint kits the live schema marks incompatible', () => {
  const result = projectArmoryInventory(
    armoryWith([instance()]),
    catalogue,
    [{ definitionIndex: 7, compatiblePaintKitIds: [0] }],
  )

  assert.equal(result.document.items.length, 0)
  assert.match(result.skipped[0].reason, /not compatible/)
})

test('includes items when no live schema is available', () => {
  const result = projectArmoryInventory(armoryWith([instance()]), catalogue, null)

  assert.equal(result.document.items.length, 1)
})

test('projects stickers and a charm as flat runtime keys on the owning instance', () => {
  const document = armoryWith([
    instance({
      id: 'ak-stickered',
      attachments: {
        stickers: [
          { slot: 0, kitId: 1234, wear: 0.12, scale: 1, rotation: 15, offsetX: 0.25, offsetY: -0.1, schema: 3, sourceInstanceId: null },
          { slot: 3, kitId: 5678, wear: 0, scale: 1, rotation: 0, offsetX: 0, offsetY: 0, schema: null, sourceInstanceId: null },
        ],
        charm: { kitId: 5613, seed: 7, x: 0.01, y: -0.02, z: 0.03, stickerKitId: null, highlightId: 42, sourceInstanceId: null },
        origin: 'native',
        observedAt: timestamp,
        observedInventoryRevision: 1,
      },
    }),
  ])

  const projection = projectArmoryInventory(document, catalogue, schema)

  assert.equal(projection.document.version, 3)
  assert.equal(projection.document.inventoryRevision, document.revision)

  const item = projection.document.items[0]
  assert.equal(item.sticker0Kit, 1234)
  assert.equal(item.sticker0Wear, 0.12)
  assert.equal(item.sticker0Rotation, 15)
  assert.equal(item.sticker0OffsetX, 0.25)
  assert.equal(item.sticker0Schema, 3)
  assert.equal(item.sticker3Kit, 5678)
  // An absent schema attribute must stay absent, not become 0.
  assert.equal(item.sticker3Schema, undefined)
  assert.equal(item.charmKit, 5613)
  assert.equal(item.charmSeed, 7)
  assert.equal(item.charmHighlight, 42)
  assert.equal(item.charmSticker, undefined)
})

test('projects a stacked sticker as one inventory instance per unit', () => {
  const document = armoryWith([
    {
      id: 'sticker-stack',
      definitionId: 'cs2:sticker:bymykel-stickers:sticker-123',
      kind: 'sticker',
      quantity: 3,
      customization: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ])

  // The Bridge never receives the sticker catalogue; the kit comes from the id.
  const projection = projectArmoryInventory(document, buildArmoryCatalogue([]), null)
  const ids = projection.document.items.map(item => item.instanceId)

  assert.equal(projection.document.items.length, 3)
  assert.deepEqual(ids, ['sticker-stack#0', 'sticker-stack#1', 'sticker-stack#2'])
  assert.equal(projection.document.items[0].stickerKit, 123)
})

test("projects Lootline's tools as plain items of their own definition", () => {
  // The Bridge has no tool catalogue of its own: its records are the skin,
  // sticker and charm feeds. The definitions have to come out of the projection
  // itself, or every tool is skipped as unsupported.
  const noToolCatalogue = buildArmoryCatalogue([])
  const withoutCatalogue = projectArmoryInventory(
    armoryWith([
      instance({
        id: 'unit-bare',
        kind: 'tool',
        definitionId: 'cs2:tool:external:tool-storage-unit',
        customization: { float: null, seed: null, statTrak: null, customName: 'Bare' },
      }),
      instance({ id: 'pack-bare', kind: 'tool', definitionId: 'cs2:tool:external:tool-charm-detachment-pack' }),
    ]),
    noToolCatalogue,
    schema,
  )
  const bareUnit = withoutCatalogue.document.items.find(item => item.instanceId === 'unit-bare')
  const barePack = withoutCatalogue.document.items.find(item => item.instanceId === 'pack-bare')
  assert.equal(withoutCatalogue.skipped.length, 0)
  assert.equal(bareUnit?.definitionIndex, 1201)
  assert.equal(bareUnit?.customName, 'Bare')
  assert.equal(barePack?.definitionIndex, 4950)
  assert.equal(barePack?.itemsCount, 3)

  const toolCatalogue = buildArmoryCatalogue([
    { id: 'tool-storage-unit', name: 'Storage Unit', type: 'Tool', rarity: 'Consumer Grade', gameDefinitionId: 1201, kind: 'tool' },
    { id: 'tool-charm-detachment-pack', name: 'Charm Detachment Pack', type: 'Tool', rarity: 'Consumer Grade', gameDefinitionId: 4950, kind: 'tool' },
  ])

  const result = projectArmoryInventory(
    armoryWith([
      instance({
        id: 'unit-1',
        kind: 'tool',
        definitionId: 'cs2:tool:external:tool-storage-unit',
        customization: { float: null, seed: null, statTrak: null, customName: 'Sticker Vault' },
      }),
      instance({ id: 'pack-1', kind: 'tool', definitionId: 'cs2:tool:external:tool-charm-detachment-pack' }),
    ]),
    toolCatalogue,
    schema,
  )

  const unit = result.document.items.find(item => item.instanceId === 'unit-1')
  const pack = result.document.items.find(item => item.instanceId === 'pack-1')

  assert.equal(unit?.definitionIndex, 1201)
  assert.equal(unit?.kind, 'tool')
  // The unit's label is its custom name: CS2 draws the name from
  // m_szCustomName, so the projection has to carry it.
  assert.equal(unit?.customName, 'Sticker Vault')
  // Lootline dates a named unit so CS2 offers "put in" without asking for a
  // name first; the instance's own createdAt is that date.
  assert.equal(unit?.modificationDate, Math.floor(Date.parse(timestamp) / 1000))
  // Nothing is stored by the Bridge: CS2 owns what is put inside a unit.
  assert.equal(unit?.itemsCount, undefined)
  assert.equal(pack?.definitionIndex, 4950)
  // A Charm Detachment Pack holds three detachments.
  assert.equal(pack?.itemsCount, 3)
})

test('projects a tool stack as one game item per unit', () => {
  // An account can hold up to a hundred Storage Units, so a quantity of three
  // has to reach CS2 as three units. Each copy gets its own id - the runtime
  // numbers stacked tools "instance#N" - while the first copy keeps the plain
  // instance id, because a unit's stored contents name that id.
  const result = projectArmoryInventory(
    armoryWith([
      instance({
        id: 'unit-stack',
        kind: 'tool',
        definitionId: 'cs2:tool:external:tool-storage-unit',
        quantity: 3,
        customization: { float: null, seed: null, statTrak: null, customName: 'Vault' },
      }),
    ]),
    buildArmoryCatalogue([]),
    schema,
  )

  const units = result.document.items.filter(item => item.definitionIndex === 1201)
  assert.deepEqual(units.map(item => item.instanceId), ['unit-stack', 'unit-stack#1', 'unit-stack#2'])
  assert.equal(units.every(item => item.customName === 'Vault'), true)
  // Every copy is the same labelled unit, so each carries the label date that
  // makes CS2 offer "put in" straight away.
  assert.equal(units.every(item => item.modificationDate === Math.floor(Date.parse(timestamp) / 1000)), true)
  assert.equal(new Set(result.document.items.map(item => item.instanceId)).size, 3)
})

test('projects patches and collectibles without the browser catalogue', () => {
  // The Bridge catalogue only carries skins and knives. ByMykel's id number is
  // the CS2 definition index, so an added patch or pin reaches the game from
  // the instance id alone - these used to be skipped as unsupported.
  const result = projectArmoryInventory(
    armoryWith([
      instance({
        id: 'patch-1',
        kind: 'patch',
        definitionId: 'cs2:patch:bymykel-patches:patch-5109',
      }),
      instance({
        id: 'pin-1',
        kind: 'collectible',
        definitionId: 'cs2:collectible:bymykel-collectibles:collectible-6115',
      }),
    ]),
    buildArmoryCatalogue([]),
    schema,
  )

  assert.equal(result.skipped.length, 0)

  const patch = result.document.items.find(item => item.instanceId === 'patch-1')
  const pin = result.document.items.find(item => item.instanceId === 'pin-1')

  // A patch is the one #CSGO_Tool_Patch carrying its patch kit in "sticker
  // slot 0 id"; ByMykel's def_index for a patch is that kit, not a definition.
  assert.equal(patch?.definitionIndex, 4609)
  assert.equal(patch?.stickerKit, 5109)
  assert.equal(patch?.kind, 'patch')
  assert.equal(patch?.paintKit, 0)
  assert.equal(patch?.quality, 4)
  assert.equal(pin?.definitionIndex, 6115)
  assert.equal(pin?.kind, 'collectible')
  assert.equal(pin?.stickerKit, undefined)
  assert.equal(pin?.quality, 4)
})

test('skips a collectible whose definition the live schema does not list', () => {
  const result = projectArmoryInventory(
    armoryWith([
      instance({ id: 'pin-missing', kind: 'collectible', definitionId: 'cs2:collectible:bymykel-collectibles:collectible-9999' }),
    ]),
    buildArmoryCatalogue([]),
    schema,
  )

  assert.equal(result.document.items.length, 0)
  assert.match(result.skipped[0].reason, /not in the live CS2 schema/)
})

test('projects cases and keys as their own item definitions', () => {
  // The Armory no longer opens a container: it puts the case and the key in the
  // inventory and CS2's own Unlock button does the rest.
  const result = projectArmoryInventory(
    armoryWith([
      instance({ id: 'case-1', kind: 'case', definitionId: 'cs2:case:bymykel-crates:crate-4904' }),
      instance({ id: 'key-1', kind: 'key', definitionId: 'cs2:key:bymykel-keys:key-1203' }),
    ]),
    buildArmoryCatalogue([]),
    schema,
  )

  assert.equal(result.skipped.length, 0)

  const caseItem = result.document.items.find(item => item.instanceId === 'case-1')
  const keyItem = result.document.items.find(item => item.instanceId === 'key-1')

  assert.equal(caseItem?.definitionIndex, 4904)
  assert.equal(caseItem?.kind, 'case')
  assert.equal(caseItem?.paintKit, 0)
  assert.equal(keyItem?.definitionIndex, 1203)
  assert.equal(keyItem?.kind, 'key')
})
