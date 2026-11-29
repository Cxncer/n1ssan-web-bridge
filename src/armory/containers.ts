// Cases, souvenir packages and keys as Armory items.
//
// The Armory no longer opens a container: CS2 does, through its own Unlock
// button, on the items projected into the player's inventory. This module is the
// door between the two sides:
//
//   * `containerCatalogueRows()` - the cases and keys the Armory can add, as
//     ordinary catalogue rows, so they are added and projected like any item.
//   * `containerRuntimeDocument()` - the drop table of every container, written
//     next to `armory-inventory.json`; the DLL rolls the drop from it when the
//     Unlock button is pressed, exactly as a Game Coordinator would.
//
// The data is generated from ByMykel's feeds by
// `scripts/build-container-catalogue.mjs`.
import containerData from './container-catalogue.json' with { type: 'json' }

// The catalogue row shape, kept local on purpose: importing the Armory's UI
// catalogue module would pull the whole browser bundle into the Bridge build.
export type ContainerRow = {
  id: string
  weapon: string
  name: string
  type: string
  rarity: string
  color: string
  art: string
  description: string
  image?: string
  gameDefinitionId: number
  kind: 'case' | 'key'
}

export type ContainerDrop = {
  /** Weapon, knife or glove definition index. */
  definition: number
  paintKit: number
  /** 1-7, the grade the reel colours the tile with. */
  tier: number
  rarity: string
  minFloat: number
  maxFloat: number
  /** Whether this finish can come out StatTrak. */
  statTrak: boolean
}

export type ContainerCase = {
  definition: number
  name: string
  type: string
  image: string
  souvenir: boolean
  pool: ContainerDrop[]
  rare: ContainerDrop[]
}

export type ContainerKey = {
  definition: number
  name: string
  image: string
  description: string
}

type ContainerDocument = {
  source: string
  generatedAt: string
  cases: ContainerCase[]
  keys: ContainerKey[]
}

const catalogue = containerData as unknown as ContainerDocument

export const containerCases: ContainerCase[] = catalogue.cases
export const containerKeys: ContainerKey[] = catalogue.keys

/** Every definition the runtime should treat as a container. */
export function isContainerDefinition(definition: number): boolean {
  return catalogue.cases.some(entry => entry.definition === definition)
}

const CASE_PREFIX = 'cs2:case:bymykel-crates:'
const KEY_PREFIX = 'cs2:key:bymykel-keys:'

/** The case a canonical Armory definition id names: `crate-4904` -> 4904. */
export function caseDefinitionFromId(definitionId: string): number | null {
  const match = /(?:^|:)crate-(\d+)$/i.exec(decodeURIComponent(definitionId))
  if (!match) return null
  const definition = Number(match[1])
  return Number.isSafeInteger(definition) && definition > 0 && definition <= 65535 ? definition : null
}

/** The key a canonical Armory definition id names: `key-1203` -> 1203. */
export function keyDefinitionFromId(definitionId: string): number | null {
  const match = /(?:^|:)key-(\d+)$/i.exec(decodeURIComponent(definitionId))
  if (!match) return null
  const definition = Number(match[1])
  return Number.isSafeInteger(definition) && definition > 0 && definition <= 65535 ? definition : null
}

export function caseCatalogueId(definition: number): string {
  return `${CASE_PREFIX}crate-${definition}`
}

export function keyCatalogueId(definition: number): string {
  return `${KEY_PREFIX}key-${definition}`
}

const RARITY_LABEL: Record<number, string> = {
  1: 'Consumer Grade',
  2: 'Industrial Grade',
  3: 'Mil-Spec Grade',
  4: 'Restricted',
  5: 'Classified',
  6: 'Covert',
  7: 'Contraband',
}

/**
 * The rows the Armory catalogue shows. A case and a key are plain items of their
 * definition, so their card carries nothing but a name and a picture.
 */
export function containerCatalogueRows(): ContainerRow[] {
  const cases: ContainerRow[] = containerCases.map(entry => ({
    id: `crate-${entry.definition}`,
    weapon: entry.souvenir ? 'Souvenir Package' : 'Container',
    name: entry.name,
    type: entry.souvenir ? 'Souvenir' : 'Case',
    rarity: RARITY_LABEL[1],
    color: '#b0c3d9',
    art: 'CS',
    description: entry.souvenir
      ? 'A souvenir package: open it in CS2 for a Souvenir skin from its map.'
      : 'A container: open it in CS2 with its key, like a real case.',
    image: entry.image || undefined,
    gameDefinitionId: entry.definition,
    kind: 'case',
  }))

  const keys: ContainerRow[] = containerKeys.map(entry => ({
    id: `key-${entry.definition}`,
    weapon: 'Key',
    name: entry.name,
    type: 'Key',
    rarity: RARITY_LABEL[1],
    color: '#b0c3d9',
    art: 'KY',
    description: entry.description || 'A key: CS2 spends it when it unlocks a case.',
    image: entry.image || undefined,
    gameDefinitionId: entry.definition,
    kind: 'key',
  }))

  return [...cases, ...keys]
}

/**
 * The drop tables the DLL reads, one line per record.
 *
 * A line format on purpose: the native reader is a hand-rolled scanner (it
 * cannot carry a JSON parser), and every field here is a number or a name the
 * line's first token already describes.
 *
 *   c <definition> <souvenir 0|1> <pool count> <rare count> <name>
 *   p <definition> <paintKit> <tier> <minFloat> <maxFloat> <statTrak 0|1>
 *   r <definition> <paintKit> <tier> <minFloat> <maxFloat> <statTrak 0|1>
 *   k <definition> <name>
 *
 * Byte-identical across runs unless the generated catalogue changes: the native
 * watcher must not re-adopt it on every Apply.
 */
export function containerRuntimeLines(): string {
  const drop = (entry: ContainerDrop) =>
    `p ${entry.definition} ${entry.paintKit} ${entry.tier} ` +
    `${entry.minFloat.toFixed(6)} ${entry.maxFloat.toFixed(6)} ${entry.statTrak ? 1 : 0}`
  const rare = (entry: ContainerDrop) =>
    `r ${entry.definition} ${entry.paintKit} ${entry.tier} ` +
    `${entry.minFloat.toFixed(6)} ${entry.maxFloat.toFixed(6)} ${entry.statTrak ? 1 : 0}`

  const lines = [`# n1ssan containers 1 ${catalogue.generatedAt}`]

  for (const entry of catalogue.cases) {
    lines.push(`c ${entry.definition} ${entry.souvenir ? 1 : 0} ${entry.pool.length} ${entry.rare.length} ${entry.name.replace(/[\r\n]+/g, ' ')}`)
    lines.push(...entry.pool.map(drop))
    lines.push(...entry.rare.map(rare))
  }

  for (const entry of catalogue.keys) {
    lines.push(`k ${entry.definition} ${entry.name.replace(/[\r\n]+/g, ' ')}`)
  }

  return `${lines.join('\n')}\n`
}
