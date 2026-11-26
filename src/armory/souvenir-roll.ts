import { SOUVENIR_EVENTS } from './souvenir-stickers.ts'

/**
 * The four gold stickers a Souvenir carries, in slot order: the organizer's
 * logo, two of the event's teams, and one of its players' autographs
 * (Lootline's `Cases::RollSouvenirStickers`, cases.cpp:1503).
 *
 * The roll is deterministic on the instance id, so applying the inventory again
 * keeps the same stickers on the same gun. The Armory has no event picker: the
 * event is drawn from the gold-sticker catalogue, the way the game draws it
 * from a package.
 */
export function souvenirStickerKits(instanceId: string): number[] {
  if (!instanceId || SOUVENIR_EVENTS.length === 0) return []

  let seed = Fnv1a(instanceId)
  const event = SOUVENIR_EVENTS[seed % SOUVENIR_EVENTS.length]

  seed = Next(seed)
  const first = seed % event.teams.length

  seed = Next(seed)
  let second = seed % (event.teams.length - 1)
  if (second >= first) second += 1

  const kits = [event.organizer, event.teams[first].kit, event.teams[second].kit]

  if (event.autographs.length > 0) {
    seed = Next(seed)
    kits.push(event.autographs[seed % event.autographs.length])
  }

  return kits
}

/** 32-bit FNV-1a: stable across runs and platforms. */
function Fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash
}

/** xorshift32, so consecutive picks do not correlate. */
function Next(seed: number): number {
  let x = seed >>> 0 || 0x9e3779b9
  x ^= x << 13
  x >>>= 0
  x ^= x >>> 17
  x ^= x << 5
  return x >>> 0
}
