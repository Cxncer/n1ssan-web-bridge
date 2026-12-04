// The id the native runtime gives a projected item.
//
// CS2 lists the inventory by item id, so the runtime derives one per instance
// from its creation time and a hash of the shape CS2 draws (`StableIdFor` in
// armory_inventory.cpp). A Storage Unit records what it holds by those ids, so
// the Armory has to compute the same numbers to say which of its items are
// inside a unit. Kept here, in one place, so the projection and that mapping
// can never drift apart.
import type { ArmoryInventoryItem } from './armory-inventory.ts'

const ARMORY_ID_BASE = 0x7000000000000000n
const CREATED_MASK = 0xFFFFFFFFFFFFFn
const FNV_OFFSET_BASIS = 1469598103934665603n
const FNV_PRIME = 1099511628211n
const MASK_64 = (1n << 64n) - 1n

/** The projected fields the runtime hashes; every other key is ignored. */
export type ProjectedIdShape = Pick<
  ArmoryInventoryItem,
  'instanceId' | 'definitionIndex' | 'quality' | 'rarity' | 'paintKit' | 'seed' | 'float' | 'createdAtMs'
> & Partial<Record<'stickerKit' | 'keychain' | 'keychainSeed' | 'keychainSticker', unknown>>

const scratch = new ArrayBuffer(4)
const scratchView = new DataView(scratch)
const encoder = new TextEncoder()

function hashBytes(hash: bigint, bytes: Uint8Array): bigint {
  let value = hash
  for (const byte of bytes) value = ((value ^ BigInt(byte)) * FNV_PRIME) & MASK_64
  return value
}

function hashInt32(hash: bigint, value: unknown): bigint {
  const number = Number(value)
  scratchView.setInt32(0, Number.isFinite(number) ? Math.trunc(number) | 0 : 0, true)
  return hashBytes(hash, new Uint8Array(scratch))
}

function hashUint16(hash: bigint, value: unknown): bigint {
  const number = Number(value)
  scratchView.setUint16(0, Number.isFinite(number) ? Math.trunc(number) & 0xffff : 0, true)
  return hashBytes(hash, new Uint8Array(scratch).slice(0, 2))
}

/** `StableIdFor`: creation time in the high bits, the shape's hash in the low 12. */
export function projectedItemId(item: ProjectedIdShape): string {
  let hash = hashBytes(FNV_OFFSET_BASIS, encoder.encode(item.instanceId))

  hash = hashUint16(hash, item.definitionIndex)
  hash = hashInt32(hash, item.quality ?? 4)
  hash = hashInt32(hash, item.rarity ?? 4)
  hash = hashInt32(hash, item.paintKit ?? 0)
  hash = hashInt32(hash, item.seed ?? 0)

  const wear = Number(item.float)
  scratchView.setFloat32(0, Math.fround(Number.isFinite(wear) ? wear : 0.001), true)
  hash = hashBytes(hash, new Uint8Array(scratch))

  hash = hashInt32(hash, item.stickerKit ?? 0)
  hash = hashInt32(hash, item.keychain ?? 0)
  hash = hashInt32(hash, item.keychainSeed ?? 0)
  hash = hashInt32(hash, item.keychainSticker ?? 0)

  const created = BigInt(Math.max(0, Math.trunc(Number(item.createdAtMs ?? 0)))) & CREATED_MASK
  return (ARMORY_ID_BASE | (created << 12n) | (hash & 0xFFFn)).toString()
}
