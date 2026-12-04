// What each Storage Unit holds.
//
// CS2 keeps the contents; the native runtime records them in its tool state
// (`n1ssan-tools.json`) as `{"item": <projected id>, "unit": <projected id>}`
// pairs. Those ids are 64-bit, past what a JSON number can hold exactly, so
// the file is read as text and the digits are kept as strings.
import type { ArmoryInventoryDocument } from './armory-inventory.ts'
import { projectedItemId } from './projected-item-id.ts'

export type StorageUnitContents = {
  units: { instanceId: string; itemInstanceIds: string[] }[]
}

const STORED_ENTRY = /\{\s*"item"\s*:\s*(\d+)\s*,\s*"unit"\s*:\s*(\d+)\s*\}/g

/** The item → unit pairs the runtime saved, as decimal id strings. */
export function readStoredPairs(text: string): { item: string; unit: string }[] {
  const pairs: { item: string; unit: string }[] = []

  for (const match of text.matchAll(STORED_ENTRY)) {
    const item = match[1]
    const unit = match[2]
    if (item && unit) pairs.push({ item, unit })
  }

  return pairs
}

/**
 * Maps the runtime's stored pairs back onto the Armory's instances. A pair
 * whose ids are not in the projection is dropped: the profile no longer carries
 * it, which is exactly when the unit no longer holds it either.
 */
export function mapStorageUnitContents(
  stateText: string,
  document: ArmoryInventoryDocument | null,
): StorageUnitContents {
  if (!document || !Array.isArray(document.items)) return { units: [] }

  const instanceById = new Map(document.items.map(item => [projectedItemId(item), item.instanceId]))
  const units = new Map<string, string[]>()

  for (const pair of readStoredPairs(stateText)) {
    const unit = instanceById.get(pair.unit)
    const item = instanceById.get(pair.item)
    if (!unit || !item) continue

    const contents = units.get(unit)
    if (contents) contents.push(item)
    else units.set(unit, [item])
  }

  return {
    units: [...units].map(([instanceId, itemInstanceIds]) => ({ instanceId, itemInstanceIds })),
  }
}
