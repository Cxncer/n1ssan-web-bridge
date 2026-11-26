// Container opening (Phase 4): a case, a souvenir package or any other crate,
// rolled the way Lootline's unboxer rolls one.
//
// The catalogue is ByMykel's crates feed, and each crate names its own drop
// table: `contains` is the ordinary pool and `contains_rare` the rare special
// items (knives, gloves) a case holds behind the 0.26% slot. The tiers and their
// odds are Valve's published ones, which is what Lootline uses too:
//
//   Mil-Spec 79.92% · Restricted 15.98% · Classified 3.20% ·
//   Covert 0.64% · rare special 0.26%
//
// A drop is a real Armory instance: an existing catalogue skin, a float inside
// its own range, a pattern seed, StatTrak where a case can give it, Souvenir
// when it came out of a souvenir package, and a seven-day "Tradable After" date
// (CS2 attribute 75) like the item a real opening gives you.

import { catalogue, type Skin } from './ui/catalogue.ts'

type RawCrate = {
  id?: string
  name?: string
  type?: string | null
  def_index?: string | number | null
  image?: string | null
  contains?: RawDrop[]
  contains_rare?: RawDrop[]
}

type RawDrop = {
  id?: string
  name?: string
  paint_index?: string | number | null
  rarity?: { name?: string } | null
}

export type ArmoryCrate = {
  id: string
  name: string
  type: string
  image: string
  definitionIndex: number | null
  /** A souvenir package: its skins come out as Souvenirs. */
  souvenir: boolean
  pool: Skin[]
  rare: Skin[]
}

export type ContainerDrop = {
  skin: Skin
  float: number
  seed: number
  statTrak: boolean
  souvenir: boolean
  /** Attribute 75, "Tradable After": seven days from now, as a case gives. */
  tradableAfter: string
  rare: boolean
}

const TRADE_HOLD_MS = 7 * 24 * 60 * 60 * 1000

// Valve's tier odds, in the order a roll is compared against them.
const RARITY_ODDS: { match: RegExp; odds: number }[] = [
  { match: /covert/i, odds: 0.0064 },
  { match: /classified/i, odds: 0.032 },
  { match: /restricted/i, odds: 0.1598 },
  { match: /mil-spec|industrial|consumer|high grade|remarkable/i, odds: 0.7992 },
]

const RARE_SPECIAL_ODDS = 0.0026

/** The local catalogue row a crate's drop names, by id then by paint + name. */
function skinFor(drop: RawDrop): Skin | null {
  const byId = drop.id
    ? catalogue.find(skin => String(skin.id) === String(drop.id))
    : undefined
  if (byId) return byId

  const paint = drop.paint_index === null || drop.paint_index === undefined
    ? null
    : Number(drop.paint_index)
  const name = String(drop.name ?? '').split('|').at(-1)?.trim().toLowerCase()

  if (paint === null) {
    // A "★ Bayonet" style rare special entry has no paint: the knife's own
    // default model, which is an item the Armory does not inject.
    return null
  }

  return catalogue.find(skin =>
    Number(skin.paintKit) === paint &&
    (!name || String(skin.name).toLowerCase() === name)) ?? null
}

function poolOf(drops: RawDrop[] | undefined): Skin[] {
  const out: Skin[] = []

  for (const drop of drops ?? []) {
    const skin = skinFor(drop)
    if (skin) out.push(skin)
  }

  return out
}

/** Every crate that can actually be opened: one with a non-empty drop pool. */
export function buildCrateCatalog(crates: unknown): ArmoryCrate[] {
  if (!Array.isArray(crates)) return []

  const out: ArmoryCrate[] = []

  for (const raw of crates as RawCrate[]) {
    const pool = poolOf(raw.contains)

    if (pool.length === 0) continue

    const type = String(raw.type ?? '').trim()
    out.push({
      id: String(raw.id ?? raw.name ?? ''),
      name: String(raw.name ?? '').replace(/^(Operation |Gift Package)/i, '').trim(),
      type,
      image: String(raw.image ?? ''),
      definitionIndex: /^\d+$/.test(String(raw.def_index ?? '')) ? Number(raw.def_index) : null,
      souvenir: /souvenir/i.test(type) || /souvenir package/i.test(String(raw.name ?? '')),
      pool,
      rare: poolOf(raw.contains_rare),
    })
  }

  return out.sort((a, b) => a.name.localeCompare(b.name))
}

function pick<T>(list: T[], random: () => number): T | null {
  if (list.length === 0) return null

  const index = Math.min(list.length - 1, Math.max(0, Math.floor(random() * list.length)))
  return list[index] ?? null
}

function tierOf(skin: Skin): number {
  for (let index = 0; index < RARITY_ODDS.length; ++index) {
    if (RARITY_ODDS[index].match.test(skin.rarity ?? '')) return index
  }

  // A knife or glove in a case's ordinary pool: treated as the top tier.
  return 0
}

/**
 * One opening. `random` is injectable so the roll is testable; the Armory passes
 * Math.random. Null only for a crate with no openable pool.
 */
export function openCrate(
  crate: ArmoryCrate,
  random: () => number = Math.random,
  now: number = Date.now(),
): ContainerDrop | null {
  const roll = random()

  let pool = crate.pool
  let rare = false

  if (crate.rare.length > 0 && roll < RARE_SPECIAL_ODDS) {
    pool = crate.rare
    rare = true
  }

  const skin = pick(pool, random)

  if (!skin) return null

  // The float stays inside the finish's own range, so the drop can never be a
  // wear the skin cannot have.
  const min = typeof skin.minFloat === 'number' ? skin.minFloat : 0
  const max = typeof skin.maxFloat === 'number' ? skin.maxFloat : 1
  const span = Math.max(0, max - min)
  const float = Math.min(1, Math.max(0, min + span * random()))

  const weapon = !/knife|glove|agent/i.test(`${skin.type} ${skin.weapon}`)
  const souvenir = crate.souvenir && weapon

  return {
    skin,
    float: Number(float.toFixed(8)),
    seed: 1 + Math.floor(random() * 1000),
    // A Souvenir is never StatTrak; a case gives StatTrak about one time in ten.
    statTrak: weapon && !souvenir && random() < 0.1,
    souvenir,
    tradableAfter: new Date(now + TRADE_HOLD_MS).toISOString(),
    rare,
  }
}

/** The crate tier a drop belongs to, for the opening's result line. */
export function tierName(skin: Skin): string {
  return skin.rarity || 'Unknown Grade'
}

/** Tiers are ordered rare-first; keeps the result line honest about the slot. */
export function tierRank(skin: Skin): number {
  return tierOf(skin)
}
