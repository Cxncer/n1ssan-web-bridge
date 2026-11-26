// Regenerates src/armory/souvenir-stickers.ts from ByMykel's sticker feed.
//
// A Souvenir package's skin carries four gold stickers: the event's organizer
// logo, two of its teams, and one player's autograph (Lootline's
// `Cases::RollSouvenirStickers`, cases.cpp:1503). ByMykel's stickers.json has no
// tournament id fields, but every gold sticker is an item whose internal name
// ends in `_gold`, and the event is the last `|` segment of its display name,
// so the same grouping can be rebuilt from it.
//
//   node scripts/build-souvenir-stickers.mjs

import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const FEED = 'https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/stickers.json'
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'armory', 'souvenir-stickers.ts')

const eventOf = name => String(name).split('|').at(-1).trim()
const teamOf = name => {
  const segment = String(name).split('|')[1] ?? ''
  return segment.replace(/\(Gold\)/gi, '').trim()
}

const response = await fetch(FEED)
if (!response.ok) throw new Error(`stickers.json: HTTP ${response.status}`)

const stickers = await response.json()
const gold = stickers.filter(item => String(item.original?.name ?? '').endsWith('_gold'))

const byEvent = new Map()
for (const sticker of gold) {
  const event = eventOf(sticker.name)
  if (!byEvent.has(event)) byEvent.set(event, [])
  byEvent.get(event).push(sticker)
}

const events = []
for (const [name, list] of byEvent) {
  const organizer = list.find(item => item.type === 'Event')
  const teams = list
    .filter(item => item.type === 'Team')
    .map(item => ({ name: teamOf(item.name), kit: Number(item.def_index) }))
    .filter(team => team.name && Number.isInteger(team.kit) && team.kit > 0)
  const autographs = list
    .filter(item => item.type === 'Autograph')
    .map(item => Number(item.def_index))
    .filter(kit => Number.isInteger(kit) && kit > 0)

  if (!organizer || teams.length < 2) continue    // a map or a team-only sticker

  events.push({ name, organizer: Number(organizer.def_index), teams, autographs })
}

events.sort((a, b) => a.name.localeCompare(b.name))

const header = `// Generated from ByMykel/CSGO-API stickers.json (en). Every gold (souvenir)
// tournament sticker of each Major, grouped by its event: the organizer logo,
// the competing teams and the event's player autographs. Regenerate with
// \`node scripts/build-souvenir-stickers.mjs\`; do not edit by hand.
`

const body = `export type SouvenirEvent = {
  name: string
  organizer: number
  teams: { name: string; kit: number }[]
  autographs: number[]
}

export const SOUVENIR_EVENTS: SouvenirEvent[] = ${JSON.stringify(events, null, 1)}
`

await writeFile(OUT, header + body)
console.log(`souvenir-stickers.ts: ${events.length} events`)
