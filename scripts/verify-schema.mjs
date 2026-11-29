// Every definition the Armory can project must exist in the schema CS2 ships,
// and every paint kit a container can roll must be one that definition accepts.
//
// A definition that leaves the schema does not crash anything: the item is
// created, CS2 has nothing to draw for it, and it vanishes from the grid with
// only a log line. This turns that into a red CI run.
//
//   node scripts/verify-schema.mjs
//
// Exit code 1 when anything is missing; prints the first few offenders.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')

const schema = JSON.parse(readFileSync(join(root, 'src/armory/n1ssan-cs2-schema.json'), 'utf8'))
const catalogue = JSON.parse(readFileSync(join(root, 'src/armory/container-catalogue.json'), 'utf8'))

const definitions = new Map()
for (const item of schema.itemDefinitions ?? []) definitions.set(item.definitionIndex, item)

const problems = []

if (definitions.size === 0) problems.push('the schema carries no itemDefinitions')

const needsPaintKit = (definition, paintKit, where) => {
  if (paintKit === 0) return
  const item = definitions.get(definition)
  if (!item) return
  const kits = item.compatiblePaintKitIds
  if (!Array.isArray(kits)) return
  if (!kits.includes(paintKit)) problems.push(`${where}: def ${definition} does not accept paint kit ${paintKit}`)
}

for (const entry of catalogue.cases ?? []) {
  if (!definitions.has(entry.definition)) {
    problems.push(`container ${entry.definition} (${entry.name}) is not in the schema`)
    continue
  }

  for (const drop of [...(entry.pool ?? []), ...(entry.rare ?? [])]) {
    if (!definitions.has(drop.definition)) {
      problems.push(`container ${entry.definition} drops def ${drop.definition}, which is not in the schema`)
      continue
    }

    needsPaintKit(drop.definition, drop.paintKit, `container ${entry.definition}`)
  }
}

if (problems.length > 0) {
  console.error(`verify-schema: ${problems.length} problem(s)`)
  for (const problem of problems.slice(0, 25)) console.error(`  ${problem}`)
  if (problems.length > 25) console.error(`  ... and ${problems.length - 25} more`)
  process.exit(1)
}

console.log(`verify-schema: ok (${definitions.size} definitions, ${(catalogue.cases ?? []).length} containers)`)
