// Shared Armory catalogue: the skin list, the category rules and the colour
// helpers. Both the Armory screen and the Add to inventory dialog read from
// here so they can never disagree about what an item is called or how rare it is.
import skinData from '../../skins.json'
import knifeData from './knife-skins.json'

export type ItemKind =
  | 'skin'
  | 'sticker'
  | 'charm'
  | 'graffiti'
  | 'music_kit'
  | 'tool'
  | 'patch'
  | 'collectible'
  | 'case'
  | 'key'

export type Skin = {
  id: number | string
  weapon: string
  name: string
  type: string
  rarity: string
  color: string
  art: string
  description: string
  image?: string
  minFloat?: number | null
  maxFloat?: number | null
  kind?: ItemKind
  phase?: string
  patternId?: string
  paintIndex?: string
  paintKit?: number | string | null
  gameDefinitionId?: number | null
  stickerKitId?: number | null
  keychainId?: number | null
  // CS2 "music id" of a music kit; its item definition is 1314.
  musicKitId?: number | null
  // A Sticker Slab seals exactly one sticker; CS2 draws the slab from it.
  sealedStickerKit?: number | null
  // The values the filter panel offers for this item, keyed by category
  // (rarity, crate, collection, type, effect, tournament, phase).
  facets?: Record<string, string[]>
  // Raw ByMykel attributes the catalogue filter matches on.
  rarityId?: string
  filterCrates?: string[]
  filterCollections?: string[]
  filterType?: string
  filterEffect?: string
  filterTournament?: string
  // A sticker's finish (Foil, Holo, Gold, Glitter, Lenticular, Embroidered).
  // The Armory shows it where the card would otherwise just say "Sticker".
  variant?: string
  legacyOnly?: boolean
}

export type BaseWeapon = {
  id: string
  name: string
  image?: string
  category?: { name?: string }
  def_index?: number
}

// Lootline's Tools tab, copied item for item: a Storage Unit (the "casket",
// definition 1201), a Name Tag (1200), the StatTrak Swap Tool (1324) and a Charm
// Detachment Pack (4950, three detachments). Lootline adds each one as an
// ordinary item of that definition, so nothing here is a container: CS2 keeps
// what the player puts inside a Storage Unit itself.
export const DEF_STORAGE_UNIT = 1201
export const DEF_NAME_TAG_TOOL = 1200
export const DEF_STATTRAK_SWAP = 1324
export const DEF_CHARM_DETACH_PACK = 4950

// No fetched catalogue carries a tool, so each one brings its own artwork from
// `public/tools/`. The cards draw `image`, and an empty one is a broken tile.
// The pictures are the game's own tool renders (`assets/cs2_*.png`, copied in
// unchanged), so a tool card looks like the item CS2 shows in the inventory.
const tool = (id: string, name: string, definition: number, image: string, description: string): Skin => ({
  id,
  // The cards label a stacked item as "weapon | name"; a tool's family is Tool,
  // so it reads "Tool | Storage Unit" instead of repeating the name.
  weapon: 'Tool',
  name,
  type: 'Tool',
  rarity: 'Consumer Grade',
  color: '#b0c3d9',
  art: 'TL',
  image,
  description,
  gameDefinitionId: definition,
  kind: 'tool',
})

export const toolsCatalogue: Skin[] = [
  tool('tool-storage-unit', 'Storage Unit', DEF_STORAGE_UNIT, '/tools/storage-unit.png',
    'Give it a name on the right, then put items in and take them out in CS2, like a real one.'),
  tool('tool-name-tag', 'Name Tag', DEF_NAME_TAG_TOOL, '/tools/name-tag.png',
    'Names one item; CS2 shows the name on the item and in the inspect screen.'),
  tool('tool-stattrak-swap', 'StatTrak Swap Tool', DEF_STATTRAK_SWAP, '/tools/stattrak-swap.png',
    "Swaps two StatTrak items' kill counts, like CS2's own tool."),
  tool('tool-charm-detachment-pack', 'Charm Detachment Pack', DEF_CHARM_DETACH_PACK, '/tools/charm-detachment-pack.png',
    'Three Charm Detachments: each one takes a charm off a weapon.'),
]

// The Storage Unit is the one tool with a label of its own.
export const isStorageUnit = (skin: Skin) => skin.kind === 'tool' && skin.gameDefinitionId === DEF_STORAGE_UNIT

export const catalogue = skinData as Skin[]
export const knifeCatalogue = knifeData as Skin[]

export const getCategory = (skin: Skin) => {
  const type = (skin.type || '').toLowerCase()
  const weapon = (skin.weapon || '').toLowerCase()
  // A case and a key are containers CS2 itself opens, not finish variations.
  if (skin.kind === 'case') return 'Cases'
  if (skin.kind === 'key') return 'Keys'
  if (type.includes('tool')) return 'Tools'
  if (type.includes('sticker slab')) return 'Charms'
  if (type.includes('sticker')) return 'Stickers'
  if (type.includes('graffiti') || type.includes('spray')) return 'Graffiti'
  if (type.includes('music kit')) return 'Music Kits'
  if (type.includes('charm') || type.includes('keychain')) return 'Charms'
  // Patches and collectibles (pins, coins, medals, trophies) are stock items of
  // their own definitions, not finish variations.
  if (type.includes('patch')) return 'Patches'
  if (type.includes('collectible') || type.includes('pin') || type.includes('coin') ||
      type.includes('medal') || type.includes('trophy')) return 'Collectibles'
  if (type.includes('glove') || weapon.includes('glove')) return 'Gloves'
  if (type.includes('knife') || type.includes('kniv') || type.includes('melee') || weapon.includes('knife') || weapon.includes('karambit') || weapon.includes('bayonet') || weapon.includes('dagger')) return 'Knives'
  if (type.includes('agent')) return 'Agents'
  if (type.includes('sniper') || ['awp', 'ssg 08', 'g3sg1', 'scar-20'].includes(weapon)) return 'Snipers'
  if (type.includes('pistol') || ['glock-18', 'usp-s', 'p2000', 'p250', 'tec-9', 'five-seven', 'cz75-auto', 'desert eagle', 'r8 revolver', 'dual berettas'].includes(weapon)) return 'Pistols'
  if (type.includes('smg') || type.includes('machine gun') || type.includes('shotgun') || ['mac-10', 'mp7', 'mp5-sd', 'mp9', 'ump-45', 'p90', 'pp-bizon', 'nova', 'xm1014', 'mag-7', 'sawed-off', 'm249', 'negev'].includes(weapon)) return 'Mid-Tier'
  if (type.includes('rifle') || ['ak-47', 'm4a4', 'm4a1-s', 'famas', 'galil ar', 'aug', 'sg 553'].includes(weapon)) return 'Rifles'
  return 'Other'
}

export const legacyKnifeCatalogue = catalogue
  .filter(s => getCategory(s) === 'Knives')
  .map(s => ({ ...s, legacyOnly: true }))

export const skinCatalogue = [
  ...catalogue.filter(s => getCategory(s) !== 'Knives'),
  ...knifeCatalogue,
]

export const rarityClass = (value: string) =>
  value.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')

export const isAgent = (skin: Skin) => getCategory(skin) === 'Agents'

export const rarityRank = (value: string) =>
  ({
    'Consumer Grade': 1,
    'Base Grade': 1,
    'Industrial Grade': 2,
    'High Grade': 2,
    'Mil-Spec Grade': 3,
    'Remarkable': 3,
    'Restricted': 4,
    'Exotic': 4,
    'Classified': 5,
    'Extraordinary': 5,
    'Covert': 6,
    'Master': 6,
    'Contraband': 7,
  } as Record<string, number>)[value] ?? 0

// CS2's own rarity colours. Each item family renames the same tiers:
// weapon skins Consumer..Covert, stickers/charms High Grade..Extraordinary and
// agents Distinguished..Master all share these values, and Contraband is the
// orange of the Howl / Howling Dawn. Knives and gloves are the gold rare special
// tier regardless of the grade name stored with them.
const RARITY_COLORS: Record<string, string> = {
  'Consumer Grade': '#b0c3d9', 'Base Grade': '#b0c3d9',
  'Industrial Grade': '#5e98d9',
  'Mil-Spec Grade': '#4b69ff', 'High Grade': '#4b69ff', 'Distinguished': '#4b69ff',
  'Restricted': '#8847ff', 'Remarkable': '#8847ff', 'Exceptional': '#8847ff',
  'Classified': '#d32ce6', 'Exotic': '#d32ce6', 'Superior': '#d32ce6',
  'Covert': '#eb4b4b', 'Extraordinary': '#eb4b4b', 'Master': '#eb4b4b',
  'Contraband': '#e4ae39',
}

const RARE_SPECIAL_COLOR = '#e4ae39'

export const rarityTextColor = (skin: Skin) => {
  const category = getCategory(skin)
  if (category === 'Knives' || category === 'Gloves') return RARE_SPECIAL_COLOR
  return RARITY_COLORS[skin.rarity] ?? '#9fb3a6'
}

export const rarestFirst = (a: Skin, b: Skin) =>
  rarityRank(b.rarity) - rarityRank(a.rarity) || a.name.localeCompare(b.name)

// CS2's base-weapon catalogue lists the stock items every player owns: the CT
// and T "Knife" entries (base_weapon-weapon_knife / weapon_knife_t) and anything
// named "Default ...". They are not skins and cannot be chosen as a knife type,
// so the catalogue never offers them.
const DEFAULT_MODEL_IDS = new Set(['base_weapon-weapon_knife', 'base_weapon-weapon_knife_t'])

export const isDefaultModel = (weapon: BaseWeapon) => {
  const name = String(weapon.name ?? '').trim()
  if (DEFAULT_MODEL_IDS.has(String(weapon.id ?? ''))) return true
  if (/^default\b/i.test(name)) return true
  return /^knife$/i.test(name)
}
