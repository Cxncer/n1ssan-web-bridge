import test from 'node:test'
import assert from 'node:assert/strict'

import type { ArmoryInventoryDocument, ArmoryInventoryItem } from '../src/armory/armory-inventory.ts'
import { projectedItemId } from '../src/armory/projected-item-id.ts'
import { mapStorageUnitContents, readStoredPairs } from '../src/armory/unit-contents.ts'

// Real rows from a live projection. The ids are the ones CS2 was given: a
// Storage Unit's contents are recorded by them, so they are the contract this
// mapping rests on.
const deagle = {
  instanceId: 'item-1795237416075-05529',
  definitionIndex: 1,
  paintKit: 231,
  float: 0.04716,
  seed: 33,
  statTrak: false,
  quality: 4,
  rarity: 5,
  kind: 'skin',
  createdAtMs: 1795237416075,
} as ArmoryInventoryItem

const unit = {
  instanceId: 'item-1796052191876-yhzl3',
  definitionIndex: 1201,
  paintKit: 0,
  float: 0.001,
  seed: 0,
  statTrak: false,
  quality: 4,
  rarity: 1,
  customName: 'Sticker',
  kind: 'tool',
  modificationDate: 1796052191,
  createdAtMs: 1796052191876,
} as ArmoryInventoryItem

const sticker = {
  instanceId: 'item-1795265983651-mz69l#1',
  definitionIndex: 1209,
  paintKit: 0,
  float: 0.001,
  seed: 0,
  statTrak: false,
  quality: 4,
  rarity: 4,
  kind: 'sticker',
  stickerKit: 2445,
  createdAtMs: 1795265983651,
} as ArmoryInventoryItem

function document(items: ArmoryInventoryItem[]): ArmoryInventoryDocument {
  return {
    version: 3,
    attachmentsVersion: 1,
    generatedAt: '2026-11-30T00:00:00.000Z',
    source: 'armory',
    profileId: 'profile-main',
    inventoryRevision: 1,
    items,
  }
}

test('reproduces the ids the runtime gave live items', () => {
  assert.equal(projectedItemId(deagle), '8077803824704175334')
  assert.equal(projectedItemId(unit), '8077807162025856232')
  assert.equal(projectedItemId(sticker), '8077803941716965918')
})

test('reads the stored pairs past 64-bit precision', () => {
  const text = `{
  "detachmentCharges": 6,
  "stored": [
    {"item": 8077806496178502351, "unit": 8077807162025856232}
  ]
}`

  assert.deepEqual(readStoredPairs(text), [
    { item: '8077806496178502351', unit: '8077807162025856232' },
  ])
})

test('maps a unit back onto the instances it holds', () => {
  const contents = mapStorageUnitContents(
    '{"stored": [{"item": 8077803941716965918, "unit": 8077807162025856232},' +
      '{"item": 8077803824704175334, "unit": 8077807162025856232},' +
      '{"item": 8077803824704175334, "unit": 8077800000000000000}]}',
    document([deagle, unit, sticker]),
  )

  assert.deepEqual(contents.units, [
    { instanceId: unit.instanceId, itemInstanceIds: [sticker.instanceId, deagle.instanceId] },
  ])
})

test('drops a pair whose item or unit left the profile', () => {
  const contents = mapStorageUnitContents(
    '{"stored": [{"item": 8077803824704175334, "unit": 8077800000000000000}]}',
    document([deagle, unit]),
  )

  assert.deepEqual(contents.units, [])
  assert.deepEqual(mapStorageUnitContents('{"stored": []}', null).units, [])
})
