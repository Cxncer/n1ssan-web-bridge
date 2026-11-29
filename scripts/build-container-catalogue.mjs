// Builds `src/armory/container-catalogue.json`: every case, sticker capsule,
// souvenir package and key CS2 has, with the drop table each container carries.
//
// The Armory used to roll a container itself; CS2 does it now, through its own
// Unlock button, so the runtime needs the same data in the game: each pool entry
// is a weapon definition + paint kit the DLL can create as a real item, with the
// float range that finish allows and the grade it belongs to.
//
// Sources: ByMykel's crates / keys feeds (names, def_index, drop pools) and the
// catalogue already in this project (weapon and paint-kit identity).
//
//   node scripts/build-container-catalogue.mjs
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const API = 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en'

const readJson = async file => JSON.parse(await readFile(path.join(root, file), 'utf8'))

const normalize = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

// ByMykel's grade name -> the number the runtime gives the item (`rarity`).
const TIERS = [
  [/contraband/i, 7],
  [/covert|master/i, 6],
  [/classified|extraordinary/i, 5],
  [/restricted|exotic/i, 4],
  [/mil-spec|remarkable/i, 3],
  [/industrial|high grade/i, 2],
  [/consumer|base grade/i, 1],
]

const tierOf = name => TIERS.find(([match]) => match.test(name ?? ''))?.[1] ?? 1

const fetchJson = async name => {
  const response = await fetch(`${API}/${name}`)
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  return response.json()
}

const [skins, knives, definitionIndex, crates, keys] = await Promise.all([
  readJson('src/skins.json'),
  readJson('src/armory/ui/knife-skins.json'),
  readJson('src/armory/game-definition-index.json'),
  fetchJson('crates.json'),
  fetchJson('keys.json'),
])

const weapons = definitionIndex.weapons ?? {}

// Paint kit -> the finish it names. Both feeds give `weapon` as the game does
// ("Karambit", "Sport Gloves"), which is what the definition index is keyed by.
const finishes = new Map()
for (const row of [...skins, ...knives]) {
  const paint = Number(row.paintKit ?? row.paintIndex)
  if (!Number.isSafeInteger(paint) || paint <= 0) continue
  if (!finishes.has(paint)) finishes.set(paint, [])
  finishes.get(paint).push(row)
}

function resolveDrop(drop) {
  const paint = drop?.paint_index === null || drop?.paint_index === undefined
    ? null
    : Number(drop.paint_index)
  if (paint === null || !Number.isSafeInteger(paint) || paint <= 0) return null

  // A "★ Bayonet | Forest DDPAT" drop and the knife catalogue row name the same
  // finish; the star is the rarity badge, not part of the item.
  const finishName = String(drop.name ?? '').split('|').at(-1)?.trim().toLowerCase() ?? ''
  const weaponName = String(drop.name ?? '').split('|')[0]?.replace(/^★\s*/, '').trim() ?? ''

  const rows = finishes.get(paint) ?? []
  const row = rows.find(candidate =>
    normalize(candidate.name) === normalize(finishName) &&
    (!weaponName || normalize(candidate.weapon) === normalize(weaponName))) ?? rows[0]

  if (!row) return null

  const definition = weapons[normalize(String(row.weapon).replace(/^★\s*/, ''))]
  if (!Number.isSafeInteger(definition) || definition <= 0) return null

  return {
    definition,
    paintKit: paint,
    tier: tierOf(drop.rarity?.name),
    rarity: String(drop.rarity?.name ?? ''),
    minFloat: typeof row.minFloat === 'number' ? row.minFloat : 0,
    maxFloat: typeof row.maxFloat === 'number' ? row.maxFloat : 1,
    statTrak: !/knife|glove/i.test(String(row.type ?? '')),
  }
}

const poolOf = drops => {
  const seen = new Set()
  const out = []
  for (const drop of drops ?? []) {
    const entry = resolveDrop(drop)
    if (!entry) continue
    const key = `${entry.definition}:${entry.paintKit}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(entry)
  }
  return out
}

const cases = []
for (const crate of crates) {
  const definition = Number(crate.def_index)
  if (!Number.isSafeInteger(definition) || definition <= 0) continue

  // A Sealed Terminal is not unboxed: CS2 opens its own laptop for it, which is
  // an Uplink flow of its own and not a container the game unlocks.
  if (/terminal/i.test(String(crate.name ?? ''))) continue

  const pool = poolOf(crate.contains)
  if (pool.length === 0) continue

  cases.push({
    definition,
    name: String(crate.name ?? ''),
    type: String(crate.type ?? ''),
    image: String(crate.image ?? ''),
    souvenir: /souvenir/i.test(`${crate.type ?? ''} ${crate.name ?? ''}`),
    pool,
    rare: poolOf(crate.contains_rare),
  })
}

cases.sort((a, b) => a.name.localeCompare(b.name))

const keyRows = keys
  .map(key => ({
    definition: Number(key.def_index),
    name: String(key.name ?? ''),
    image: String(key.image ?? ''),
    description: String(key.description ?? ''),
  }))
  .filter(key => Number.isSafeInteger(key.definition) && key.definition > 0)
  .sort((a, b) => a.name.localeCompare(b.name))

const document = {
  source: 'ByMykel/CSGO-API',
  generatedAt: new Date().toISOString().slice(0, 10),
  cases,
  keys: keyRows,
}

const target = path.join(root, 'src/armory/container-catalogue.json')
await writeFile(target, `${JSON.stringify(document)}\n`, 'utf8')

const drops = cases.reduce((total, crate) => total + crate.pool.length + crate.rare.length, 0)
console.log(`containers: ${cases.length} cases, ${keyRows.length} keys, ${drops} drops -> ${path.relative(root, target)}`)
