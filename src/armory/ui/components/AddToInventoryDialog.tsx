// The Armory's "Add to inventory" catalogue dialog.
//
// It owns everything about browsing the catalogue (tab, search, picker level,
// how many results are shown) and hands a chosen item back to the Armory, which
// decides whether that opens the float/StatTrak form or the stack quantity form.
// Keeping it here means the dialog can be changed without touching the screens
// that embed it.
import { useEffect, useMemo, useState } from 'react'
import AddtoInvSkinCard from './AddtoInvSkinCard'
import { SearchSuggestions, readRecentSearches, rememberSearch } from '../../../shared/components/SearchSuggestions'
import {
  catalogue,
  getCategory,
  isDefaultModel,
  knifeCatalogue,
  rarestFirst,
  skinCatalogue,
  toolsCatalogue,
  type BaseWeapon,
  type ItemKind,
  type Skin,
} from '../catalogue'
import StickerFilter, { type FilterFacet, type FilterTab } from './StickerFilter'
import { containerCatalogueRows } from '../../containers'
import { StatePanel } from '../../../shared/components/StatePanel'

// How many cards the catalogue draws at once. Stickers alone number over eleven
// thousand, so the list grows a page at a time instead of rendering all of them.
const PAGE_SIZE = 60

type PickerLevel = 'root' | 'models' | 'finishes'
type SkinGroup = 'weapons' | 'knives' | 'gloves' | 'agents'
// The Sticker Slab is its own catalogue tab, next to Stickers; its items are
// charms in game.
const FACET_TITLES: Record<string, string> = {
  rarity: 'Rarity',
  crate: 'Crate',
  collection: 'Collections',
  type: 'Type',
  effect: 'Effect',
  // A graffiti's colour variant (the 19 items_game spray tints).
  tint: 'Tint',
  tournament: 'Tournament',
  phase: 'Phase',
}

const FACET_ORDER = ['rarity', 'crate', 'collection', 'type', 'effect', 'tint', 'tournament', 'phase']

type TabId = ItemKind | 'slab'
type Tab = { id: TabId; label: string }

// What a card says under its name: a sticker's finish when it has a special one
// (Foil, Holo, Gold, Glitter, Lenticular, Embroidered), otherwise its category.
const cardLabel = (skin: Skin) => {
  if ((skin.sealedStickerKit ?? 0) > 0) return 'Sticker Slab'
  if (skin.kind === 'sticker' && skin.variant && skin.variant !== 'Other') return skin.variant
  if (skin.kind === 'graffiti') return 'Graffiti'
  if (skin.kind === 'music_kit') return 'Music Kit'
  return getCategory(skin)
}

const TABS: readonly Tab[] = [
  { id: 'skin', label: 'Skins' },
  { id: 'sticker', label: 'Stickers' },
  { id: 'slab', label: 'Sticker Slab' },
  { id: 'charm', label: 'Charms' },
  { id: 'graffiti', label: 'Graffiti' },
  { id: 'music_kit', label: 'Music Kits' },
  // Agent patches, and the collectibles CS2 also owns: pins, coins, service
  // medals and trophies. Each is one item definition of its own.
  { id: 'patch', label: 'Patches' },
  { id: 'collectible', label: 'Collectibles' },
  // Lootline's Tools tab: the Storage Unit, a Name Tag, the StatTrak Swap Tool
  // and a Charm Detachment Pack, each one a plain item of its own definition.
  { id: 'tool', label: 'Tools' },
  // Cases and their keys: added like any other item, opened by CS2 itself.
  { id: 'case', label: 'Cases' },
  { id: 'key', label: 'Keys' },
]

export type AddToInventoryDialogProps = {
  onClose: () => void
  // The Armory handles the item: skins open the configure form, stickers and
  // charms open the quantity form.
  onSelect: (skin: Skin) => void
  specialItems: Skin[]
  specialLoading: boolean
  specialError: string
  slabItems: Skin[]
  slabLoading: boolean
  slabError: string
  // The filter values every catalogue item carries, keyed by item id.
  facetsById: Record<string, Record<string, string[]>>
  /** Hidden while the configure / stack dialog is open in front of it. */
  hidden?: boolean
  baseWeapons: BaseWeapon[]
  baseWeaponsLoading: boolean
  rickshawPreview: string
  agentFallbackImage: string
}

export default function AddToInventoryDialog({
  onClose,
  onSelect,
  specialItems,
  specialLoading,
  specialError,
  slabItems,
  slabLoading,
  slabError,
  facetsById,
  hidden = false,
  baseWeapons,
  baseWeaponsLoading,
  rickshawPreview,
  agentFallbackImage,
}: AddToInventoryDialogProps) {
  const [category, setCategory] = useState<TabId>('skin')
  // Filter state handed over by the floating filter beside the dialog.
  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const [search, setSearch] = useState('')
  const [pickerLevel, setPickerLevel] = useState<PickerLevel>('root')
  const [skinGroup, setSkinGroup] = useState<SkinGroup>('weapons')
  const [skinWeapon, setSkinWeapon] = useState('')
  const [recent, setRecent] = useState(() => readRecentSearches('catalogue-skin'))
  const [shown, setShown] = useState(PAGE_SIZE)

  const searchKey = `catalogue-${category}`
  const query = search.trim().toLowerCase()

  // The panel offers, and the list matches on, the values the items themselves
  // carry: rarity names, crate and collection names, type, effect, tournament
  // and phase. An option therefore always filters something.
  const valuesFor = (skin: Skin) => facetsById[String(skin.id)] ?? {}

  const matchesFilters = (skin: Skin) => {
    const values = valuesFor(skin)

    for (const [key, selected] of Object.entries(filters)) {
      if (selected.length === 0) continue
      if (!(values[key] ?? []).some(value => selected.includes(value))) return false
    }

    return true
  }

  const facetSource = useMemo<Skin[]>(() => {
    if (category === 'slab') return slabItems
    if (category === 'tool') return toolsCatalogue
    if (category === 'case' || category === 'key')
      return containerCatalogueRows().filter(item => item.kind === category)
    if (category !== 'skin') return specialItems.filter(item => item.kind === category)

    if (skinGroup === 'knives') return knifeCatalogue
    if (skinGroup === 'gloves') return catalogue.filter(skin => getCategory(skin) === 'Gloves')
    if (skinGroup === 'agents') return catalogue.filter(skin => getCategory(skin) === 'Agents')
    return skinCatalogue.filter(skin => getCategory(skin) !== 'Knives' && getCategory(skin) !== 'Gloves')
  }, [category, skinGroup, specialItems, slabItems])

  const filterFacets = useMemo<FilterFacet[]>(() => {
    const buckets = new Map<string, Set<string>>()

    for (const skin of facetSource) {
      for (const [key, values] of Object.entries(valuesFor(skin))) {
        if (!FACET_TITLES[key]) continue
        let bucket = buckets.get(key)
        if (!bucket) buckets.set(key, bucket = new Set<string>())
        for (const value of values) if (value) bucket.add(value)
      }
    }

    return FACET_ORDER
      .filter(id => (buckets.get(id)?.size ?? 0) > 0)
      .map(id => ({
        id,
        title: FACET_TITLES[id],
        options: [...(buckets.get(id) as Set<string>)].sort((a, b) => a.localeCompare(b))
          .map(label => ({ id: label, label })),
      }))
  }, [facetSource, facetsById])

  const resetPicker = () => {
    setSearch('')
    setPickerLevel('root')
    setSkinWeapon('')
    setSkinGroup('weapons')
  }

  const pickTab = (id: TabId) => {
    setCategory(id)
    setRecent(readRecentSearches(`catalogue-${id}`))
    resetPicker()
  }

  const pickSearch = (value: string) => {
    setSearch(value)
    setRecent(rememberSearch(searchKey, value))
  }

  // A new filter, tab or weapon starts the list from the first page again.
  useEffect(() => {
    setShown(PAGE_SIZE)
  }, [category, search, pickerLevel, skinGroup, skinWeapon])

  const weaponTiles = useMemo(() => {
    const supported = new Set(['Pistols', 'Rifles', 'SMGs', 'Heavy'])
    const order: Record<string, number> = { Pistols: 0, SMGs: 1, Heavy: 1, Rifles: 2 }
    return baseWeapons
      .filter(weapon => supported.has(weapon.category?.name ?? ''))
      .filter(weapon => !query || weapon.name.toLowerCase().includes(query))
      .sort((a, b) =>
        (order[a.category?.name ?? ''] ?? 99) - (order[b.category?.name ?? ''] ?? 99) ||
        a.name.localeCompare(b.name))
  }, [baseWeapons, query])

  const glovePreview = baseWeapons.find(weapon => weapon.name === 'Default CT Gloves')
    ?? baseWeapons.find(weapon => weapon.name === 'Default T Gloves')
    ?? baseWeapons.find(weapon => weapon.category?.name === 'Gloves')

  // Every knife model the game knows, minus the stock knives: "Default Knife",
  // "Default T Knife" and "Default CT Knife" are what a player already owns, not
  // a knife type that can be chosen here.
  const knifeModels = useMemo(() => {
    return baseWeapons
      .filter(weapon => weapon.category?.name === 'Knives')
      .filter(weapon => !isDefaultModel(weapon))
      .map(weapon => ({
        id: weapon.id,
        weapon: weapon.name,
        name: weapon.name,
        type: 'Knives',
        rarity: 'Base Grade',
        color: '#b0c3d9',
        art: 'KN',
        description: '',
        image: weapon.image,
      } satisfies Skin))
      .filter(weapon => !query || weapon.weapon.toLowerCase().includes(query))
      .sort((a, b) => a.weapon.localeCompare(b.weapon))
  }, [baseWeapons, query])

  const gloveModels = useMemo(() => {
    const models = new Map<string, Skin>()
    for (const skin of catalogue.filter(item => getCategory(item) === 'Gloves'))
      if (!models.has(skin.weapon)) models.set(skin.weapon, skin)
    return [...models.values()]
      .filter(skin => !query || skin.weapon.toLowerCase().includes(query))
      .sort((a, b) => a.weapon.localeCompare(b.weapon))
  }, [query])

  const finishes = useMemo(() => {
    const source = skinGroup === 'knives'
      ? knifeCatalogue
      : skinGroup === 'gloves'
        ? catalogue.filter(skin => getCategory(skin) === 'Gloves')
        : skinGroup === 'agents'
          ? catalogue.filter(skin => getCategory(skin) === 'Agents')
          : skinCatalogue.filter(skin => getCategory(skin) !== 'Knives' && getCategory(skin) !== 'Gloves')
    return source
      .filter(skin =>
        (skinGroup === 'agents' || skin.weapon === skinWeapon) &&
        (!query || `${skin.weapon} ${skin.name} ${skin.rarity}`.toLowerCase().includes(query)) &&
        matchesFilters(skin))
      .sort(rarestFirst)
  }, [skinGroup, skinWeapon, query, filters, facetsById])

  // Stickers and charms come from the catalogue the Armory fetches, already
  // ordered rarest first: all eleven thousand of them.
  const stackItems = useMemo(() => {
    const matches = (item: Skin) =>
      (!query || `${item.weapon} ${item.name} ${item.type} ${item.rarity}`.toLowerCase().includes(query)) &&
      matchesFilters(item)

    // The Sticker Slab has its own catalogue and its own tab; the tools are the
    // four cards Lootline offers in its Tools tab.
    if (category === 'slab') return slabItems.filter(matches).sort(rarestFirst)
    if (category === 'tool') return toolsCatalogue.filter(matches)
    if (category === 'case' || category === 'key')
      return containerCatalogueRows().filter(item => item.kind === category && matches(item))

    return specialItems
      .filter(item => item.kind === category)
      .filter(matches)
      .sort(rarestFirst)
  }, [specialItems, slabItems, category, query, filters])


  const suggestionValues = useMemo(() => {
    if (category !== 'skin') return stackItems.map(item => item.name)
    if (pickerLevel === 'root') return [...weaponTiles.map(weapon => weapon.name), 'Knives', 'Gloves', 'Agents']
    if (pickerLevel === 'models') return (skinGroup === 'knives' ? knifeModels : gloveModels).map(model => model.weapon)
    return finishes.map(skin => `${skin.weapon} | ${skin.name}`)
  }, [category, stackItems, pickerLevel, weaponTiles, skinGroup, knifeModels, gloveModels, finishes])

  // What the current tab actually lists, before the page limit.
  const results: Skin[] = category === 'skin' ? finishes : stackItems
  const page = results.slice(0, shown)
  const remaining = results.length - page.length
  const models = skinGroup === 'knives' ? knifeModels : gloveModels

  // The tools, cases and keys are static cards, so nothing is fetched for them.
  const loading = category === 'tool' || category === 'case' || category === 'key'
    ? false
    : category === 'slab' ? slabLoading : specialLoading
  const error = category === 'slab' ? slabError : specialError
  const filterTab: FilterTab = category === 'skin'
    ? 'skins'
    : category === 'slab'
      ? 'slab'
      : category === 'graffiti'
        ? 'graffiti'
        : category === 'music_kit'
          ? 'music'
          : 'stickers'

  const placeholder = category !== 'skin'
    ? category === 'sticker'
      ? 'Search stickers, teams, tournaments...'
      : category === 'slab'
        ? 'Search sticker slabs, teams, tournaments...'
        : category === 'graffiti'
          ? 'Search graffiti patterns, crates...'
          : category === 'music_kit'
            ? 'Search music kits...'
            : category === 'patch'
              ? 'Search patches, agents...'
              : category === 'collectible'
                ? 'Search pins, coins, medals...'
            : category === 'tool'
              ? 'Search tools...'
              : category === 'case'
                ? 'Search cases, souvenir packages...'
                : category === 'key'
                  ? 'Search keys...'
                  : 'Search charms...'
    : pickerLevel === 'root'
      ? 'Search weapons...'
      : pickerLevel === 'models'
        ? `Search ${skinGroup}...`
        : 'Search finishes...'

  const tabCount = (id: TabId) => {
    if (id === 'skin') return skinCatalogue.length
    if (id === 'slab') return slabItems.length
    if (id === 'tool') return toolsCatalogue.length
    if (id === 'case' || id === 'key')
      return containerCatalogueRows().filter(item => item.kind === id).length
    if (id === 'sticker') return specialItems.filter(item => item.kind === 'sticker').length

    return specialItems.filter(item => item.kind === id).length
  }

  const loadingLabel = category === 'slab'
    ? 'sticker slab'
    : category === 'music_kit'
      ? 'music kit'
      : category === 'graffiti'
        ? 'graffiti'
        : category

  const grid = (items: Skin[]) => (
    <div className="ob-add-skin-grid">
      {items.map(skin => (
        <AddtoInvSkinCard
          key={skin.id}
          itemName={skin.weapon ? `${skin.weapon} | ${skin.name}` : skin.name}
          itemType={cardLabel(skin)}
          rarity={skin.rarity}
          imageUrl={skin.image ?? ''}
          onClick={() => onSelect(skin)}
        />
      ))}
    </div>
  )

  return (
    <div className="ob-add-with-filter" style={hidden ? { display: 'none' } : undefined}>
    <section className="ob-dialog ob-add-dialog">
      <div className="dialog-head">
        <div><div className="ob-kicker">CATALOGUE</div><h2>Add to <span>inventory.</span></h2></div>
        <button className="dialog-close" onClick={onClose}>×</button>
      </div>

      <div className="add-category-tabs">
        {TABS.map(tab => (
          <button key={tab.id} className={category === tab.id ? 'active' : ''} onClick={() => pickTab(tab.id)}>
            {tab.label}<small>{tabCount(tab.id)}</small>
          </button>
        ))}
      </div>

      <div className="search-suggestions-anchor ob-search-anchor dialog-search-anchor">
        <label className="ob-search dialog-search">
          <span>⌕</span>
          <input
            autoFocus
            value={search}
            onChange={event => setSearch(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') setRecent(rememberSearch(searchKey, search)) }}
            placeholder={placeholder}
          />
        </label>
        <SearchSuggestions query={search} values={suggestionValues} recent={recent} onPick={pickSearch} />
      </div>

      <div className="ob-add-scroll">
        {category === 'skin' ? <>
          {pickerLevel !== 'root' && <div className="catalogue-breadcrumb">
            <button onClick={() => {
              setSearch('')
              if (pickerLevel === 'finishes' && skinGroup !== 'weapons' && skinGroup !== 'agents') {
                setPickerLevel('models')
              } else {
                setPickerLevel('root')
                setSkinWeapon('')
                setSkinGroup('weapons')
              }
            }}>← Back</button>
            <span>{pickerLevel === 'models'
              ? skinGroup === 'knives' ? 'Knives' : skinGroup === 'agents' ? 'Agents' : 'Gloves'
              : skinGroup === 'agents' ? 'Agents' : skinWeapon}</span>
          </div>}

          {pickerLevel === 'root' && (baseWeaponsLoading
            ? <StatePanel kind="loading">Loading default weapon previews…</StatePanel>
            : weaponTiles.length || !query
              ? <div className="catalogue-weapon-grid">
                <button className="catalogue-weapon-card catalogue-special-card" onClick={() => { setSkinGroup('knives'); setPickerLevel('models'); setSearch('') }}>
                  <div className="catalogue-weapon-art">{knifeModels[0]?.image && <img src={knifeModels[0].image} alt="" loading="lazy" />}</div>
                  <strong>Knives</strong><small>Choose a knife type</small>
                </button>
                <button className="catalogue-weapon-card catalogue-special-card" onClick={() => { setSkinGroup('gloves'); setPickerLevel('models'); setSearch('') }}>
                  <div className="catalogue-weapon-art">{glovePreview?.image && <img src={glovePreview.image} alt="" loading="lazy" />}</div>
                  <strong>Gloves</strong><small>Choose a glove type</small>
                </button>
                <button className="catalogue-weapon-card catalogue-special-card" onClick={() => { setSkinGroup('agents'); setPickerLevel('finishes'); setSearch('') }}>
                  <div className="catalogue-weapon-art"><img src={rickshawPreview || agentFallbackImage} alt="" loading="lazy" /></div>
                  <strong>Agents</strong><small>Choose an agent</small>
                </button>
                {weaponTiles.map(weapon => (
                  <button key={weapon.id} className="catalogue-weapon-card" onClick={() => { setSkinGroup('weapons'); setSkinWeapon(weapon.name); setPickerLevel('finishes'); setSearch('') }}>
                    <div className="catalogue-weapon-art">{weapon.image && <img src={weapon.image} alt="" loading="lazy" />}</div>
                    <strong>{weapon.name}</strong>
                    <small>{weapon.category?.name === 'SMGs' || weapon.category?.name === 'Heavy' ? 'Mid-Tier' : weapon.category?.name}</small>
                  </button>
                ))}
              </div>
              : <StatePanel kind="empty">No matching weapons found.</StatePanel>)}

          {pickerLevel === 'models' && <div className="catalogue-weapon-grid">
            {models.map(model => (
              <button key={model.weapon} className="catalogue-weapon-card" onClick={() => { setSkinWeapon(model.weapon); setPickerLevel('finishes'); setSearch('') }}>
                <div className="catalogue-weapon-art">{model.image && <img src={model.image} alt="" loading="lazy" />}</div>
                <strong>{model.weapon}</strong>
              </button>
            ))}
          </div>}

          {pickerLevel === 'finishes' && (page.length
            ? grid(page)
            : <StatePanel kind="empty">No finishes found for {skinWeapon}.</StatePanel>)}
        </> : loading
          ? <StatePanel kind="loading">Loading {loadingLabel} catalogue…</StatePanel>
          : error && !page.length
            ? <StatePanel kind="error">{error}</StatePanel>
            : page.length
              ? grid(page)
              : <StatePanel kind="empty">No matching items found.</StatePanel>}
      </div>

      {(category !== 'skin' || pickerLevel === 'finishes') && <div className="dialog-foot ob-add-foot">
        <span>
          {results.length
            ? `Showing ${page.length.toLocaleString()} of ${results.length.toLocaleString()}`
            : 'Nothing to show'}
          {category === 'skin' ? '' : ' · imported into inventory only · attach from a weapon’s detail panel.'}
        </span>
        {remaining > 0 && <button className="ob-button secondary" onClick={() => setShown(count => count + PAGE_SIZE)}>
          Load {Math.min(PAGE_SIZE, remaining).toLocaleString()} more
        </button>}
      </div>}

    </section>

    {/* The filter floats beside the dialog, top aligned, 20px to its right. */}
    <div className="ob-add-filter">
      <StickerFilter activeTab={filterTab} facets={filterFacets} onFilterChange={setFilters} />
    </div>
    </div>
  )
}
