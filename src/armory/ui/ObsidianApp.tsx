import { useEffect, useMemo, useRef, useState } from 'react'
import {
  fromArmoryDocument,
  toArmoryDocument,
  type ObsidianInventoryItem,
  type ObsidianInventoryProfile,
} from '../obsidian-adapter'
import { migrateLegacyInventory } from '../migrate-legacy'
import { ArmoryBridgeError, applyArmoryToGame, readArmoryDocument, readArmoryHistory, readArmoryStorage, revertArmoryDocument, writeArmoryDocument } from '../bridge-client'
import { catalogueDefinitionId, toCatalogueDefinition } from '../catalogue-identity'
import '../../shared/obsidian.css'
import rickshawImage from '../../../assets/images/Rickshaw-clay.jpg'
import n1ssanLogo from '../../../assets/icons/n1ssan-icon-white.png'
import { BackToTop } from '../../shared/components/BackToTop'
// Rada is the administrator-only observation section: Home → Armory → Rada, with
// Diagnostics nested inside it. Rendered only for the 'rada' page; its data comes
// from the Bridge's /radar routes, which answer 401 without an administrator
// session, so nothing here can expose Rada by itself.
import RadaPanel from './RadaPanel'
import { AppVersion } from '../../shared/components/AppVersion'
import { LoadingPill } from '../../shared/components/LoadingPill'
import { rememberSearch } from '../../shared/components/SearchSuggestions'
import { fetchDiagnostics, conditionTone, reinjectRuntime, restartBridge, restartGame, type DiagnosticsDocument } from '../../shared/diagnostics'
import { fetchOnlineStatus, type OnlineStatus } from '../../shared/online'
import { StatePanel } from '../../shared/components/StatePanel'
import { ArmoryStatePanel } from './components/ArmoryStatePanel'
import { fetchFeatures, saveFeatures, DEFAULT_FEATURES, type FeatureFlags } from '../../shared/features'
import { markArmoryInitiated } from '../../shared/initiate'
import { ExtraFeaCard } from './components/ExtraFeaCard'
import AddToInventoryDialog from './components/AddToInventoryDialog'
import AddtoInvSkinCard from './components/AddtoInvSkinCard'
import { DreamScene } from './components/DreamScene'
import { Fireflies } from './components/Fireflies'
import { ProfileCard } from './components/ProfileCard'
import { containerCatalogueRows } from '../containers'
import {
  getCategory,
  isAgent,
  legacyKnifeCatalogue,
  rarityClass,
  rarityRank,
  rarityTextColor,
  skinCatalogue,
  isStorageUnit,
  toolsCatalogue,
  DEF_STATTRAK_SWAP,
  type BaseWeapon,
  type Skin,
} from './catalogue'


type InventoryItem = ObsidianInventoryItem
type InventoryProfile = ObsidianInventoryProfile
const makeId = () => `item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
const normalizeItem = (item: InventoryItem): InventoryItem => ({ ...item, kind: item.kind ?? 'skin', definitionId: catalogueDefinitionId(item.kind ?? 'skin', item.definitionId), quantity: Math.max(1, Number(item.quantity) || 1), float: item.float ?? '', seed: item.seed ?? '', stattrak: item.stattrak ?? false, stattrakKills: item.stattrakKills ?? 0, souvenir: item.souvenir ?? false, customName: item.customName ?? '' })
const normalizeItems = (items: InventoryItem[]) => { const normalized = items.map(normalizeItem), merged: InventoryItem[] = []; for (const item of normalized) { if (item.kind === 'skin') { merged.push(item); continue } const existing = merged.find(x => x.kind === item.kind && x.definitionId === item.definitionId && (x.seed ?? '') === (item.seed ?? '')); if (existing) existing.quantity = (existing.quantity ?? 1) + (item.quantity ?? 1); else merged.push(item) } return merged }
const profileId = () => `profile-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
const STORAGE_KEY = 'n1ssan-obsidian-preview-v1'
// A Storage Unit holds up to 1000 items (the native runtime's CASKET_CAPACITY).
const STORAGE_UNIT_CAPACITY = 1000
// What the catalogue's card calls an item: a weapon skin keeps its category,
// everything else its own kind.
const cardTypeLabel = (item: InventoryItem, skin: Skin) => {
  const kind = item.kind ?? 'skin'
  if (kind === 'skin') return getCategory(skin)
  return kind === 'sticker' ? 'Sticker' : kind === 'charm' ? 'Charm' : kind === 'graffiti' ? 'Graffiti' : kind === 'music_kit' ? 'Music Kit' : kind === 'patch' ? 'Patch' : kind === 'collectible' ? 'Collectible' : kind === 'case' ? 'Case' : kind === 'key' ? 'Key' : 'Tool'
}

type ArmoryLinkState = {
  state: 'connecting' | 'connected' | 'disconnected'
  reason: string
}

const ARMORY_LINK_POLL_MS = 5000

// The header badge reflects what the game and the DLL actually report:
//   connected    - CS2 is running, the DLL is heartbeating, and its (fresh)
//                  armory document has slots painting Armory items
//   connecting   - CS2 is up but the skins are not loaded (yet)
//   disconnected - no live runtime: CS2 crashed or closed, or the DLL failed
function classifyArmoryLink(document: DiagnosticsDocument | null): ArmoryLinkState {
  if (!document) return { state: 'connecting', reason: 'Bridge unreachable; retrying' }

  const dll = document.sources.find(source => source.id === 'dll')
  if (dll?.condition === 'STALE')
    return { state: 'disconnected', reason: 'CS2 stopped reporting - crashed or closed' }
  if (dll?.condition === 'FAILED')
    return { state: 'disconnected', reason: 'The native runtime is not running' }

  const armory = document.armory
  if (!armory || armory.slots.length === 0)
    return { state: 'connecting', reason: 'CS2 is up; waiting for slot state' }

  const generatedMs = Date.parse(armory.generatedAt)
  if (!Number.isFinite(generatedMs) || Date.now() - generatedMs > ARMORY_LINK_POLL_MS * 6)
    return { state: 'connecting', reason: 'CS2 is up; waiting for slot state' }

  const painted = armory.slots.filter(
    slot => slot.state === 'native' || slot.state === 'saved-slot').length
  if (painted === 0)
    return { state: 'connecting', reason: 'No Armory item mounted in any slot yet' }
  return { state: 'connected', reason: `${painted} slot(s) painting Armory items` }
}

export default function ObsidianApp() {
  useEffect(() => {
    document.title = 'Armory - n1ssan'
    const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]') ?? document.createElement('link')
    icon.rel = 'icon'
    icon.type = 'image/png'
    if (!icon.isConnected) document.head.appendChild(icon)

    const logo = new Image()
    logo.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 64
      const context = canvas.getContext('2d')
      if (!context) {
        icon.href = n1ssanLogo
        return
      }
      context.clearRect(0, 0, 64, 64)
      context.drawImage(logo, 9, 9, 46, 46)
      icon.href = canvas.toDataURL('image/png')
    }
    logo.onerror = () => {
      icon.href = n1ssanLogo
    }
    logo.src = n1ssanLogo
  }, [])
  const [profiles, setProfiles] = useState<InventoryProfile[]>([])
  const [activeId, setActiveId] = useState('')
  const appliedIdRef = useRef('')
  const [items, setItems] = useState<InventoryItem[]>([])
  const [booting, setBooting] = useState(true)
  const [armoryError, setArmoryError] = useState('')
  const [armorySaveError, setArmorySaveError] = useState<{ message: string; conflict: boolean } | null>(null)
  // The header badge tracks what the game and the DLL actually report, not
  // whether the startup fetch happened to succeed once (see classifyArmoryLink).
  const [armoryLink, setArmoryLink] = useState<ArmoryLinkState>({ state: 'connecting', reason: 'Waiting for the Bridge' })
  const [armoryApplying, setArmoryApplying] = useState(false)
  const revisionRef = useRef(0)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const saveTimerRef = useRef<number | null>(null)
  const writeBlockedRef = useRef(false)
  const [category, setCategory] = useState('All items')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState('Recently Added')
  const [dialog, setDialog] = useState<'add' | 'detail' | 'storage' | 'profiles' | 'diagnostics' | 'customize' | 'quantity' | 'swap' | null>(null)
  const [page, setPage] = useState<'home' | 'inventory' | 'rada'>('home')
  const [pendingSkin, setPendingSkin] = useState<Skin | null>(null)
  const [pendingQuantity, setPendingQuantity] = useState(1)
  // A charm's pattern is picked here, before it enters the inventory.
  const [pendingCharmSeed, setPendingCharmSeed] = useState('0')
  const [pendingFloat, setPendingFloat] = useState('0.00000')
  const [pendingSeed, setPendingSeed] = useState('1')
  const [pendingStatTrak, setPendingStatTrak] = useState(false)
  const [pendingSouvenir, setPendingSouvenir] = useState(false)
  const [pendingName, setPendingName] = useState('')
  const [selectedInstance, setSelectedInstance] = useState<string | null>(null)
  // What each Storage Unit holds, keyed by the unit's instance id. The contents
  // live in CS2, so the Bridge's copy of the runtime's record is read here.
  const [storageContents, setStorageContents] = useState<Record<string, string[]>>({})
  const [storageLoading, setStorageLoading] = useState(false)
  // The unit a stored item's details were opened from, so they can go back to
  // the grid they came from instead of closing it.
  const [storageReturnUnit, setStorageReturnUnit] = useState<string | null>(null)
  const [profileName, setProfileName] = useState('')
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null)
  const [editingProfileName, setEditingProfileName] = useState('')
  const [notice, setNotice] = useState('')
  const [specialItems, setSpecialItems] = useState<Skin[]>([])
  // Sticker Slabs are their own catalogue, straight from ByMykel.
  const [slabItems, setSlabItems] = useState<Skin[]>([])
  const [slabLoading, setSlabLoading] = useState(false)
  const [slabError, setSlabError] = useState('')
  // The weapon-skin catalogue the filter needs: collections, crates and phase
  // only exist in ByMykel's skins feed, not in the flat one bundled here.
  const [skinFeed, setSkinFeed] = useState<any[]>([])

  useEffect(() => {
    let cancelled = false
    fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/skins.json')
      .then(response => (response.ok ? response.json() : []))
      .then(entries => { if (!cancelled && Array.isArray(entries)) setSkinFeed(entries) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])
  const [baseWeapons, setBaseWeapons] = useState<BaseWeapon[]>([])
  const [baseWeaponsLoading, setBaseWeaponsLoading] = useState(true)
  const [specialLoading, setSpecialLoading] = useState(false)
  const [rickshawPreview, setRickshawPreview] = useState('')
  const [specialError, setSpecialError] = useState('')
  const [diagnostics, setDiagnostics] = useState<DiagnosticsDocument | null>(null)
  // Extra feature toggles: the Bridge owns them, the native runtime reads them.
  const [features, setFeatures] = useState<FeatureFlags | null>(null)
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false)
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false)
  const [onlineStatus, setOnlineStatus] = useState<OnlineStatus | null>(null)
  const [controlBusy, setControlBusy] = useState<string | null>(null)
  const [controlMessage, setControlMessage] = useState('')

  // The diagnostics panel reads the Bridge's consolidated document (DLL status
  // record + Bridge state + loader result) instead of showing placeholder rows.
  useEffect(() => {
    if (dialog !== 'diagnostics') return
    let cancelled = false
    setDiagnosticsLoading(true)
    fetchDiagnostics()
      .then(document => { if (!cancelled) setDiagnostics(document) })
      .finally(() => { if (!cancelled) setDiagnosticsLoading(false) })
    return () => { cancelled = true }
  }, [dialog])

  useEffect(() => {
    let cancelled = false
    fetchFeatures()
      .then(flags => { if (!cancelled) setFeatures(flags) })
      .catch(() => { if (!cancelled) setFeatures(DEFAULT_FEATURES) })
    return () => { cancelled = true }
  }, [])

  // Online players come from the native Online module through the Bridge. The
  // list refreshes while the page is open; a closed match shows the last view.
  useEffect(() => {
    let cancelled = false
    const tick = () => {
      fetchOnlineStatus().then(status => { if (!cancelled) setOnlineStatus(status) }).catch(() => {})
    }
    tick()
    const timer = window.setInterval(tick, 5000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  const changeFeatures = (next: FeatureFlags) => {
    setFeatures(next)
    saveFeatures(next).catch(error => {
      console.warn('Extra feature save deferred:', error)
      setNotice('Auto accept could not be saved to the Bridge')
    })
  }

  const refreshDiagnostics = () => {
    setDiagnosticsLoading(true)
    fetchDiagnostics()
      .then(document => setDiagnostics(document))
      .finally(() => setDiagnosticsLoading(false))
  }

  const runControl = async (action: 'reinject' | 'restart-bridge' | 'restart-game', label: string) => {
    if (action === 'restart-game' && !window.confirm('Restart Counter-Strike 2 through Steam and inject n1ssan again? The current match will close.')) return
    setControlBusy(action)
    setControlMessage(label + '…')
    try {
      const message = action === 'reinject'
        ? await reinjectRuntime()
        : action === 'restart-bridge'
          ? await restartBridge()
          : await restartGame()
      setControlMessage(message)
      const delay = action === 'restart-bridge' ? 4000 : 1500
      if (action !== 'restart-game') {
        window.setTimeout(() => { fetchDiagnostics().then(setDiagnostics).catch(() => {}) }, delay)
      }
    } catch (error) {
      setControlMessage(error instanceof Error ? error.message : 'Action failed')
    } finally {
      setControlBusy(null)
    }
  }

  // The badge polls the Bridge's diagnostics (DLL heartbeat + armory slot
  // document) so a crash or a slow load is visible without opening the panel.
  useEffect(() => {
    let cancelled = false
    const tick = () => {
      fetchDiagnostics()
        .then(document => { if (!cancelled) setArmoryLink(classifyArmoryLink(document)) })
        .catch(() => {
          if (!cancelled) setArmoryLink({ state: 'connecting', reason: 'Bridge unreachable; retrying' })
        })
    }
    tick()
    const timer = window.setInterval(tick, ARMORY_LINK_POLL_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [])

  const allCatalogue = useMemo(() => [...skinCatalogue, ...legacyKnifeCatalogue, ...specialItems, ...slabItems, ...toolsCatalogue, ...containerCatalogueRows()], [specialItems, slabItems])
  // ByMykel entries are keyed by weapon + pattern, which is how the flat skin
  // catalogue stores its own rows ("weapon" and "name").
  const skinFeedIndex = useMemo(() => {
    const index = new Map<string, { collections: string[]; crates: string[]; phase: string; rarity: string }>()
    for (const entry of skinFeed) {
      const weapon = String(entry?.weapon?.name ?? '').trim()
      const pattern = String(entry?.pattern?.name ?? '').trim()
      if (!weapon || !pattern) continue
      index.set(
        `${weapon}${pattern}`.toLowerCase().replace(/[^a-z0-9]/g, ''),
        {
          collections: (entry.collections ?? []).map((item: any) => String(item.name ?? '')).filter(Boolean),
          crates: (entry.crates ?? []).map((item: any) => String(item.name ?? '')).filter(Boolean),
          phase: String(entry.phase ?? '').trim(),
          rarity: String(entry.rarity?.name ?? '').trim(),
        },
      )
    }
    return index
  }, [skinFeed])

  // Every item the dialogs can show, with the values the filter offers.
  const facetsById = useMemo(() => {
    const out: Record<string, Record<string, string[]>> = {}

    for (const skin of [...skinCatalogue, ...legacyKnifeCatalogue]) {
      const feed = skinFeedIndex.get(`${skin.weapon}${skin.name}`.toLowerCase().replace(/[^a-z0-9]/g, ''))
      const phases = feed?.phase ? [feed.phase] : (skin.phase ? [skin.phase] : [])
      out[String(skin.id)] = {
        rarity: skin.rarity ? [skin.rarity] : [],
        collection: feed?.collections ?? [],
        crate: feed?.crates ?? [],
        phase: phases,
      }
    }

    for (const skin of [...specialItems, ...slabItems]) {
      if (skin.facets) out[String(skin.id)] = skin.facets
    }

    return out
  }, [skinFeedIndex, specialItems, slabItems])

  const catalogueById = useMemo(() => new Map(allCatalogue.map(skin => [toCatalogueDefinition(skin).id, skin] as const)), [allCatalogue])
  const owned = useMemo(() => items.map(item => ({ item, skin: catalogueById.get(catalogueDefinitionId(item.kind ?? 'skin', item.definitionId)) })).filter((entry): entry is { item: InventoryItem; skin: Skin } => !!entry.skin), [items, catalogueById])
  const kitLabels = useMemo(() => {
    const labels = new Map<string, string>()
    for (const skin of specialItems) {
      if (skin.kind === 'sticker' && skin.stickerKitId) labels.set(`sticker:${skin.stickerKitId}`, skin.name)
      if (skin.kind === 'charm' && skin.keychainId) labels.set(`charm:${skin.keychainId}`, skin.name)
    }
    return labels
  }, [specialItems])
  const labelForKit = (kind: 'sticker' | 'charm', kitId: number) => kitLabels.get(`${kind}:${kitId}`) ?? `Kit ${kitId}`
  const imageForKit = (kind: 'sticker' | 'charm', kitId: number) => specialItems.find(skin =>
    kind === 'sticker'
      ? skin.kind === 'sticker' && skin.stickerKitId === kitId
      : skin.kind === 'charm' && skin.keychainId === kitId
  )?.image
  const byInstance = useMemo(() => new Map(owned.map(entry => [entry.item.instanceId, entry] as const)), [owned])
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const result = owned.filter(({ skin }) => {
      if (q && !`${skin.weapon} ${skin.name} ${skin.rarity}`.toLowerCase().includes(q)) return false
      return category === 'All items' || getCategory(skin) === category
    })
    if (sort === 'Recently Added') result.reverse()
    if (sort === 'Name A–Z') result.sort((a,b) => a.skin.weapon.localeCompare(b.skin.weapon) || a.skin.name.localeCompare(b.skin.name))
    if (sort === 'Float: Lowest') result.sort((a,b) => Number(a.item.float) - Number(b.item.float))
    if (sort === 'Rarity: Highest') result.sort((a,b) => { const categoryRank = (skin: Skin) => getCategory(skin) === 'Knives' ? 3 : getCategory(skin) === 'Gloves' ? 2 : 1; return categoryRank(b.skin) - categoryRank(a.skin) || rarityRank(b.skin.rarity) - rarityRank(a.skin.rarity) || a.skin.name.localeCompare(b.skin.name) })
    return result
  }, [owned, search, category, sort])
  const selected = owned.find(x => x.item.instanceId === selectedInstance)
  const storageUnit = selected && isStorageUnit(selected.skin) ? selected : undefined
  // One card per stored item; a stack's copies each project as their own item
  // ("instance#1", "instance#2"), so the suffix is dropped to find the instance.
  const storageEntries = useMemo(() => {
    if (!storageUnit) return [] as { item: InventoryItem; skin: Skin }[]
    const entries: { item: InventoryItem; skin: Skin }[] = []
    for (const id of storageContents[storageUnit.item.instanceId] ?? []) {
      const entry = byInstance.get(id.split('#')[0])
      if (entry) entries.push(entry)
    }
    return entries
  }, [storageUnit, storageContents, byInstance])
  const counts = ['Rifles','Pistols','Knives','Gloves','Agents','Stickers','Charms','Graffiti','Music Kits','Patches','Collectibles','Cases','Keys','Tools'].map(label => ({ label, count: owned.filter(x => getCategory(x.skin) === label).reduce((n,x) => n + (x.item.quantity ?? 1), 0) }))
  const totalUnits = items.reduce((n,item) => n + (item.quantity ?? 1), 0)
  const applyArmoryDocument = (document: Parameters<typeof fromArmoryDocument>[0]) => {
    const view = fromArmoryDocument(document)
    const nextProfiles = view.profiles.map(profile => ({
      ...profile,
      items: normalizeItems(profile.items),
    }))
    const active = nextProfiles.find(profile => profile.id === view.activeId) ?? nextProfiles[0]
    revisionRef.current = document.revision
    setProfiles(nextProfiles)
    setActiveId(active.id)
    appliedIdRef.current = active.id
    setItems(active.items.map(item => ({ ...item })))
  }

  // A validation failure names the offending fields in `details`; without them
  // the banner only ever said "validation failed" and the fix was guesswork.
  const saveErrorMessage = (error: unknown) => {
    const message = error instanceof Error ? error.message : 'Armory could not save your changes.'
    const details = error instanceof ArmoryBridgeError ? error.details : []
    return details.length > 0 ? `${message} (${details.join('; ')})` : message
  }

  const persistSnapshot = (nextProfiles: InventoryProfile[], nextActiveId: string) => {
    if (writeBlockedRef.current) return
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    const snapshot = nextProfiles.map(profile => ({
      ...profile,
      items: profile.items.map(item => ({ ...item })),
    }))

    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      saveQueueRef.current = saveQueueRef.current.then(async () => {
        if (writeBlockedRef.current) return
        const document = toArmoryDocument(snapshot, appliedIdRef.current || nextActiveId, revisionRef.current)
        const saved = await writeArmoryDocument(document, revisionRef.current)
        revisionRef.current = saved.revision
        setArmorySaveError(null)
      }).catch(error => {
        writeBlockedRef.current = true
        setArmorySaveError({
          message: saveErrorMessage(error),
          conflict: error instanceof ArmoryBridgeError && error.status === 409,
        })
      })
    }, 250)
  }

  const flushArmorySave = async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null

      const snapshot = profiles.map(profile => ({
        ...profile,
        items: profile.items.map(item => ({ ...item })),
      }))

      saveQueueRef.current = saveQueueRef.current.then(async () => {
        if (writeBlockedRef.current) return
        const document = toArmoryDocument(snapshot, appliedIdRef.current || activeId, revisionRef.current)
        const saved = await writeArmoryDocument(document, revisionRef.current)
        revisionRef.current = saved.revision
        setArmorySaveError(null)
      }).catch(error => {
        writeBlockedRef.current = true
        setArmorySaveError({
          message: saveErrorMessage(error),
          conflict: error instanceof ArmoryBridgeError && error.status === 409,
        })
      })
    }

    await saveQueueRef.current
    if (writeBlockedRef.current) {
      throw new Error('Armory changes could not be saved. Resolve the save warning before applying.')
    }
  }

  const undoArmoryChange = async () => {
    try {
      // History[0] is the document as it stood before the most recent save.
      const history = await readArmoryHistory()
      const previous = history[0]
      if (!previous) return
      const when = new Date(previous.savedAt).toLocaleString()
      if (!window.confirm(`Restore the inventory from revision ${previous.revision} (${when})?`)) return
      await revertArmoryDocument(previous.revision)
      window.location.reload()
    } catch (error) {
      setArmorySaveError({
        message: error instanceof Error ? error.message : 'Undo failed',
        conflict: false,
      })
    }
  }

  const applyArmory = async () => {
    if (armoryApplying || armorySaveError) return
    setArmoryApplying(true)
    try {
      // Flush the debounce queue first so the DLL receives the latest profile,
      // not the last snapshot that happened to finish saving.
      await flushArmorySave()
      // Commit the selected profile only when the user explicitly applies it.
      const selectedDocument = toArmoryDocument(profiles, activeId, revisionRef.current)
      const committed = await writeArmoryDocument(selectedDocument, revisionRef.current)
      revisionRef.current = committed.revision
      appliedIdRef.current = activeId
      const result = await applyArmoryToGame()
      const skipped = result.runtime.skipped
      setNotice(
        skipped > 0
          ? `Applied ${result.runtime.itemCount} Armory items to CS2; ${skipped} unsupported items were skipped.`
          : `Applied ${result.runtime.itemCount} Armory items to CS2.`,
      )
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Armory could not be applied to CS2.')
    } finally {
      setArmoryApplying(false)
    }
  }

  const updateItems = (next: InventoryItem[]) => {
    const updatedAt = new Date().toISOString()
    const timestampedItems = next.map(item => {
      const previous = items.find(existing => existing.instanceId === item.instanceId)
      const comparable = (value: InventoryItem) => JSON.stringify({
        ...value,
        createdAt: undefined,
        updatedAt: undefined,
      })
      const changed = !previous || comparable(previous) !== comparable(item)
      return {
        ...item,
        createdAt: item.createdAt ?? previous?.createdAt ?? updatedAt,
        updatedAt: changed ? updatedAt : item.updatedAt ?? previous?.updatedAt ?? updatedAt,
      }
    })
    const nextProfiles = profiles.map(profile => profile.id === activeId
      ? { ...profile, items: timestampedItems, updatedAt }
      : profile)
    setItems(timestampedItems)
    setProfiles(nextProfiles)
    persistSnapshot(nextProfiles, activeId)
  }
  const switchProfile = (id: string) => {
    const next = profiles.find(profile => profile.id === id)
    if (!next) return
    setActiveId(id)
    setItems(next.items.map(item => ({ ...item })))
    setNotice(`Selected “${next.name}” · click Apply to CS2 to import it`)
  }
  const saveProfile = () => {
    const name = profileName.trim()
    if (!name) return
    const now = new Date().toISOString()
    const next = {
      id: profileId(),
      name,
      // A new inventory profile starts empty; switching profiles or saving over
      // an existing one is how items are carried between them.
      items: [] as InventoryItem[],
      createdAt: now,
      updatedAt: now,
    }
    const nextProfiles = [...profiles, next]
    setProfiles(nextProfiles)
    setActiveId(next.id)
    setItems(next.items)
    persistSnapshot(nextProfiles, next.id)
    setProfileName('')
    setNotice('Empty inventory profile created')
  }
  const beginRenameProfile = (profile: InventoryProfile) => {
    setEditingProfileId(profile.id)
    setEditingProfileName(profile.name)
  }
  const saveProfileRename = (id: string) => {
    const name = editingProfileName.trim()
    if (!name) return
    const nextProfiles = profiles.map(profile => profile.id === id
      ? { ...profile, name, updatedAt: new Date().toISOString() }
      : profile)
    setProfiles(nextProfiles)
    persistSnapshot(nextProfiles, activeId)
    setEditingProfileId(null)
    setEditingProfileName('')
    setNotice('Profile renamed')
  }
  const deleteProfile = (id: string) => {
    if (profiles.length < 2) { setNotice('Keep at least one inventory profile'); return }
    const nextProfiles = profiles.filter(profile => profile.id !== id)
    const nextActiveId = id === activeId ? nextProfiles[0].id : activeId
    if (id === appliedIdRef.current) appliedIdRef.current = nextProfiles[0].id
    setProfiles(nextProfiles)
    if (id === activeId) {
      setActiveId(nextActiveId)
      setItems(nextProfiles[0].items.map(item => ({ ...item })))
    }
    persistSnapshot(nextProfiles, nextActiveId)
  }
  const addSkin = (skin: Skin, quantity = 1, custom?: { float: string; seed: string; stattrak: boolean; souvenir?: boolean; customName: string; tradableAfter?: string }) => {
    const kind = skin.kind ?? 'skin'
    const definitionId = toCatalogueDefinition(skin).id

    if (kind === 'tool') {
      // Lootline adds a tool as its own item every time, and names a Storage
      // Unit right there; tools never merge into one stack.
      updateItems([...items, { instanceId: makeId(), definitionId, kind, quantity, float: '', seed: '', stattrak: false, customName: custom?.customName ?? '' }])
    } else if (kind !== 'skin') {
      const stackSeed = String(custom?.seed ?? '')
      const existing = items.find(item => item.kind === kind && item.definitionId === definitionId &&
        (String(item.seed ?? '').trim() || '') === (stackSeed.trim() || ''))
      const next = existing
        ? items.map(item => item.instanceId === existing.instanceId ? { ...item, quantity: (item.quantity ?? 1) + quantity } : item)
        : [...items, { instanceId: makeId(), definitionId, kind, quantity, float: '', seed: String(custom?.seed ?? ''), stattrak: false, customName: '' }]
      updateItems(next)
    } else {
      updateItems([...items, { instanceId: makeId(), definitionId, kind, quantity: 1, float: custom?.float ?? '', seed: custom?.seed ?? '', stattrak: custom?.stattrak ?? false, souvenir: custom?.souvenir ?? false, customName: custom?.customName ?? '', ...(custom?.tradableAfter ? { tradableAfter: custom.tradableAfter } : {}) }])
    }

    // The catalogue stays open (and on the same tab) so several items can be
    // added in a row without reopening it.
    setPendingSkin(null)
    // A container drop keeps the container open, so a case can be opened again.
    setDialog('add')
    setNotice(`${skin.weapon} · ${skin.name}${kind === 'skin' ? '' : ` ×${quantity}`} added to inventory`)
  }

  const chooseCatalogueItem = (skin: Skin) => { const kind = skin.kind ?? 'skin'; if (kind !== 'skin') { setPendingSkin(skin); setPendingQuantity(1); setPendingCharmSeed('0'); setPendingName(''); setDialog('quantity'); return } if (isAgent(skin)) { addSkin(skin); return } setPendingSkin(skin); setPendingFloat(Number(skin.minFloat ?? 0).toFixed(5)); setPendingSeed('1'); setPendingStatTrak(false); setPendingSouvenir(false); setPendingName(''); setDialog('customize') }
  const removeInventoryItem = (item: InventoryItem) => { updateItems(items.filter(x => x.instanceId !== item.instanceId)); setNotice('Item removed from inventory') }
  const updateSelected = (patch: Partial<InventoryItem>) => {
    if (!selected) return
    updateItems(items.map(item => item.instanceId === selected.item.instanceId ? { ...item, ...patch } : item))
  }
  // Lootline's StatTrak Swap Tool: two StatTrak items exchange their kill
  // counts, and the tool is used up. The counts live in the Armory profile and
  // reach the game through the projection, so nothing has to happen in CS2.
  const statTrakTool = items.find(item => (item.kind ?? 'skin') === 'tool' &&
    catalogueById.get(catalogueDefinitionId('tool', item.definitionId))?.gameDefinitionId === DEF_STATTRAK_SWAP)

  const swapStatTrak = (targetId: string) => {
    if (!selected) return
    const target = items.find(item => item.instanceId === targetId)
    if (!target || !statTrakTool) { setNotice('A StatTrak Swap Tool is needed'); return }

    const fromKills = Number(selected.item.stattrakKills ?? 0)
    const toKills = Number(target.stattrakKills ?? 0)
    const remainingTool = (statTrakTool.quantity ?? 1) - 1

    updateItems(items
      .map(item => item.instanceId === selected.item.instanceId
        ? { ...item, stattrakKills: toKills }
        : item.instanceId === target.instanceId
          ? { ...item, stattrakKills: fromKills }
          : item.instanceId === statTrakTool.instanceId && remainingTool > 0
            ? { ...item, quantity: remainingTool }
            : item)
      .filter(item => item.instanceId !== statTrakTool.instanceId || remainingTool > 0))

    setDialog('detail')
    setNotice(`StatTrak counts swapped with ${target.customName.trim() || 'the other item'} · tool used`)
  }

  const removeSelected = () => {
    if (!selected) return
    updateItems(items.filter(item => item.instanceId !== selected.item.instanceId)); setSelectedInstance(null); setStorageReturnUnit(null); setDialog(null); setNotice('Item removed from inventory')
  }
  // The unit's card asks for its contents when it opens: what CS2 put inside is
  // the runtime's record, not the profile's.
  useEffect(() => {
    if (dialog !== 'storage') return
    let cancelled = false
    setStorageLoading(true)
    readArmoryStorage()
      .then(contents => {
        if (cancelled) return
        const next: Record<string, string[]> = {}
        for (const unit of contents.units) next[unit.instanceId] = unit.itemInstanceIds
        setStorageContents(next)
      })
      .catch(() => { if (!cancelled) setNotice('Could not read what the Storage Unit holds') })
      .finally(() => { if (!cancelled) setStorageLoading(false) })
    return () => { cancelled = true }
  }, [dialog])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    let cancelled = false
    setBaseWeaponsLoading(true)
    fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/base_weapons.json')
      .then(response => { if (!response.ok) throw new Error('Base weapon catalogue unavailable'); return response.json() as Promise<BaseWeapon[]> })
      .then(entries => { if (!cancelled) setBaseWeapons(entries) })
      .catch(error => { if (!cancelled) console.warn('Base weapon previews could not be loaded:', error) })
      .finally(() => { if (!cancelled) setBaseWeaponsLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    setSpecialLoading(true)
    setSlabLoading(true)
    Promise.all([
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/stickers.json').then(r => { if (!r.ok) throw new Error('Sticker catalogue unavailable'); return r.json() }),
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/keychains.json').then(r => { if (!r.ok) throw new Error('Charm catalogue unavailable'); return r.json() }),
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/sticker_slabs.json').then(r => (r.ok ? r.json() : [])).catch(() => []),
      // Graffiti and music kits are catalogues of their own, like stickers.
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/graffiti.json').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/music_kits.json').then(r => (r.ok ? r.json() : [])).catch(() => []),
      // Only for the Agents card preview; a failure must not break the other catalogues.
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/agents.json').then(r => (r.ok ? r.json() : [])).catch(() => []),
      // Agent patches, and the collectibles (pins, coins, service medals,
      // trophies) CS2 owns one definition per item for.
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/patches.json').then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('https://raw.githubusercontent.com/ByMykel/CSGO-API/main/public/api/en/collectibles.json').then(r => (r.ok ? r.json() : [])).catch(() => [])
    ]).then(([stickers, charms, slabs, graffiti, musicKits, agents, patches, collectibles]) => {
      if (cancelled) return
      const mapItems = (entries: any[], kind: 'sticker' | 'charm'): Skin[] => entries.map(entry => {
        const rarity: string = entry.rarity?.name ?? 'Unknown Grade'
        const crates: string[] = (entry.crates ?? []).map((crate: any) => String(crate.name ?? '')).filter(Boolean)
        const collections: string[] = (entry.collections ?? []).map((collection: any) => String(collection.name ?? '')).filter(Boolean)
        const type: string = String(entry.type ?? '').trim()
        const effect: string = String(entry.effect ?? '').trim()
        const tournament: string = String(entry.tournament?.name ?? '').trim()
        return {
          id: `${kind}:${entry.id}`, kind, weapon: kind === 'sticker' ? 'Sticker' : 'Charm',
          name: String(entry.name ?? '').replace(/^(Sticker|Charm)\s*\|\s*/i, ''),
          type: kind === 'sticker' ? 'Stickers' : 'Charms', rarity,
          color: entry.rarity?.color ?? '#8c9b90', art: kind === 'sticker' ? 'ST' : 'CH',
          description: entry.description ?? '', image: entry.image,
          // The sticker's finish, straight from the catalogue: the Armory shows
          // "Holo" or "Foil" on the card instead of a generic Sticker label.
          variant: kind === 'sticker' ? effect : '',
          stickerKitId: kind === 'sticker' ? (/^\d+$/.test(String(entry.def_index ?? '')) ? Number(entry.def_index) : null) : null,
          keychainId: kind === 'charm' ? (/^\d+$/.test(String(entry.def_index ?? '')) ? Number(entry.def_index) : null) : null,
          // What the filter panel offers and matches on for this item.
          facets: {
            rarity: rarity ? [rarity] : [],
            crate: crates,
            collection: collections,
            type: type ? [type] : [],
            effect: effect ? [effect] : [],
            tournament: tournament ? [tournament] : [],
          },
        }
      })
      // Graffiti and music kits are stocked like stickers: one item per unit,
      // with the spray pattern / anthem id in the same shape the runtime
      // projects into the game inventory.
      const mapKitItems = (entries: any[], kind: 'graffiti' | 'music_kit'): Skin[] =>
        (Array.isArray(entries) ? entries : []).map(entry => {
          const rarity: string = entry.rarity?.name ?? 'Unknown Grade'
          const crates: string[] = (entry.crates ?? []).map((crate: any) => String(crate.name ?? '')).filter(Boolean)
          const collections: string[] = (entry.collections ?? []).map((collection: any) => String(collection.name ?? '')).filter(Boolean)
          const tint: string = String(entry.tint?.name ?? entry.tint ?? '').trim()
          const defIndex = /^\d+$/.test(String(entry.def_index ?? '')) ? Number(entry.def_index) : null

          return {
            id: `${kind}:${entry.id}`, kind,
            weapon: kind === 'graffiti' ? 'Graffiti' : 'Music Kit',
            name: String(entry.name ?? '')
              .replace(/^(Sealed )?Graffiti\s*\|\s*/i, '')
              .replace(/^Music Kit\s*\|\s*/i, ''),
            type: kind === 'graffiti' ? 'Graffiti' : 'Music Kits', rarity,
            color: entry.rarity?.color ?? '#8c9b90',
            art: kind === 'graffiti' ? 'GR' : 'MK',
            description: entry.description ?? '', image: entry.image,
            stickerKitId: kind === 'graffiti' ? defIndex : null,
            musicKitId: kind === 'music_kit' ? defIndex : null,
            facets: {
              rarity: rarity ? [rarity] : [],
              crate: crates,
              collection: collections,
              type: [kind === 'graffiti' ? 'Graffiti' : 'Music Kit'],
              ...(tint ? { tint: [tint] } : {}),
            },
          }
        })

      // Patches and collectibles ARE their item definition: CS2 has one
      // definition per patch, pin, coin, medal and trophy, so def_index is the
      // item the runtime has to create - not a kit id in an attribute.
      const mapFlatItems = (entries: any[], kind: 'patch' | 'collectible'): Skin[] =>
        (Array.isArray(entries) ? entries : []).map(entry => {
          const rarity: string = entry.rarity?.name ?? 'Base Grade'
          const type: string = String(entry.type ?? '').trim()
          const definitionIndex = /^\d+$/.test(String(entry.def_index ?? '')) ? Number(entry.def_index) : null

          return {
            id: `${kind}:${entry.id}`, kind,
            weapon: kind === 'patch' ? 'Patch' : 'Collectible',
            name: String(entry.name ?? '').replace(/^Patch\s*\|\s*/i, ''),
            type: type || (kind === 'patch' ? 'Patches' : 'Collectibles'),
            rarity, color: entry.rarity?.color ?? '#8c9b90',
            art: kind === 'patch' ? 'PA' : 'CO',
            description: String(entry.description ?? '').replace(/<[^>]+>/g, ' ').trim(),
            image: entry.image,
            gameDefinitionId: definitionIndex,
            facets: {
              rarity: rarity ? [rarity] : [],
              type: [type || (kind === 'patch' ? 'Patch' : 'Collectible')],
            },
          }
        })

      setSpecialItems([
        ...mapItems(stickers, 'sticker'),
        ...mapItems(charms, 'charm'),
        ...mapKitItems(graffiti, 'graffiti'),
        ...mapKitItems(musicKits, 'music_kit'),
        ...mapFlatItems(patches, 'patch'),
        ...mapFlatItems(collectibles, 'collectible'),
      ])

      // A Sticker Slab is one sticker sealed in a display case. CS2 draws the slab
      // from the sticker sealed inside it, which the catalogue names in def_index,
      // so that number travels as the sealed sticker kit. The item itself is a
      // charm (keychain kc_sticker_display_case), exactly like a real slab.
      const slabCatalogue: Skin[] = (Array.isArray(slabs) ? slabs : []).map((entry: any) => {
        const sealed = /^\d+$/.test(String(entry.def_index ?? '')) ? Number(entry.def_index) : 0
        const rarity: string = entry.rarity?.name ?? 'Base Grade'
        const crates: string[] = (entry.crates ?? []).map((crate: any) => String(crate.name ?? '')).filter(Boolean)
        const collections: string[] = (entry.collections ?? []).map((collection: any) => String(collection.name ?? '')).filter(Boolean)
        const type: string = String(entry.type ?? '').trim()
        const effect: string = String(entry.effect ?? '').trim()
        const tournament: string = String(entry.tournament?.name ?? '').trim()
        return {
          id: `sticker_slab-${sealed}`, kind: 'charm', weapon: 'Sticker Slab',
          name: String(entry.name ?? '').replace(/^Sticker Slab\s*\|\s*/i, ''),
          type: 'Sticker Slab', rarity, color: entry.rarity?.color ?? '#b0c3d9', art: 'SL',
          description: entry.description ?? '', image: entry.image,
          keychainId: 37,
          sealedStickerKit: sealed > 0 ? sealed : null,
          facets: {
            rarity: rarity ? [rarity] : [],
            crate: crates,
            collection: collections,
            type: type ? [type] : [],
            effect: effect ? [effect] : [],
            tournament: tournament ? [tournament] : [],
          },
        }
      })
      setSlabItems(slabCatalogue.filter(item => (item.sealedStickerKit ?? 0) > 0))
      setSlabError('')
      // The Agents card shows Lt. Commander Rickshaw, taken from the same
      // ByMykel catalogue as stickers and charms.
      const agentList: { name?: string; image?: string }[] = Array.isArray(agents) ? agents : []
      // The catalogue spells the agent "Ricksaw"; accept both spellings.
      const rickshaw = agentList.find(entry => /lt\.?\s*commander\s+ricks[ah]w/i.test(String(entry.name ?? '')))
        ?? agentList.find(entry => /ricks[ah]w/i.test(String(entry.name ?? '')))
      if (rickshaw?.image) setRickshawPreview(String(rickshaw.image))
      setSpecialError('')
    }).catch(() => { if (!cancelled) setSpecialError('Sticker, charm and slab catalogues could not be reached. Check your connection and retry.') })
      .finally(() => { if (!cancelled) { setSpecialLoading(false); setSlabLoading(false) } })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false

    const connect = async () => {
      try {
        let document = await readArmoryDocument()

        const isPristine = document.revision === 0 &&
          document.profiles.length === 1 &&
          document.profiles[0].items.length === 0

        if (isPristine) {
          const legacy = window.localStorage.getItem(STORAGE_KEY)
          if (legacy) {
            try {
              const parsed: unknown = JSON.parse(legacy)
              if (Array.isArray(parsed) && parsed.length > 0) {
                const migrated = migrateLegacyInventory(
                  parsed,
                  window.localStorage.getItem(`${STORAGE_KEY}:active`),
                )
                try {
                  document = await writeArmoryDocument(migrated, document.revision)
                  window.localStorage.setItem(`${STORAGE_KEY}:armory-migrated`, new Date().toISOString())
                } catch (migrationError) {
                  if (migrationError instanceof ArmoryBridgeError && migrationError.status === 409) {
                    document = await readArmoryDocument()
                  } else {
                    throw migrationError
                  }
                }
              }
            } catch (migrationError) {
              if (migrationError instanceof SyntaxError) {
                console.warn('Legacy Obsidian inventory was not valid JSON; leaving it untouched.')
              } else {
                throw migrationError
              }
            }
          }
        }

        if (cancelled) return
        applyArmoryDocument(document)
        setBooting(false)
      } catch (error) {
        if (cancelled) return
        setArmoryError(error instanceof Error ? error.message : 'Could not connect to the n1ssan Bridge.')
        setBooting(false)
      }
    }

    void connect()
    return () => { cancelled = true }
  }, [])


  const flushArmorySaveRef = useRef(flushArmorySave)
  flushArmorySaveRef.current = flushArmorySave

  useEffect(() => {
    const events = new EventSource('http://127.0.0.1:3210/armory/events')
    const onAttachmentsUpdated: EventListener = async (event: Event) => {
      try {
        await flushArmorySaveRef.current()
        const message = event as MessageEvent<string>
        const payload = JSON.parse(message.data) as { profileId?: string; merged?: number }
        const document = await readArmoryDocument()
        const profileId = typeof payload.profileId === 'string' ? payload.profileId : document.activeProfileId
        const incoming = fromArmoryDocument(document).profiles.find(profile => profile.id === profileId)
        if (!incoming) return
        const incomingById = new Map(incoming.items.map(item => [item.instanceId, item]))
        setProfiles(current => current.map(profile => profile.id !== profileId ? profile : {
          ...profile,
          items: profile.items.map(item => {
            const observed = incomingById.get(item.instanceId)
            return observed ? { ...item, attachments: observed.attachments, updatedAt: observed.updatedAt } : item
          }),
          updatedAt: incoming.updatedAt,
        }))
        if (activeId === profileId) {
          setItems(current => current.map(item => {
            const observed = incomingById.get(item.instanceId)
            return observed ? { ...item, attachments: observed.attachments, updatedAt: observed.updatedAt } : item
          }))
        }
        revisionRef.current = document.revision
        const count = Math.max(1, Number(payload.merged) || 1)
        setNotice(count + ' weapon attachment update' + (count === 1 ? '' : 's') + ' received from CS2')
      } catch (error) {
        console.warn('Live Armory attachment refresh deferred:', error)
      }
    }
    events.addEventListener('attachments-updated', onAttachmentsUpdated)
    return () => {
      events.removeEventListener('attachments-updated', onAttachmentsUpdated)
      events.close()
    }
  }, [activeId])

  useEffect(() => () => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
  }, [])

  if (booting) return <div className="ob-boot-screen"><AppVersion /><LoadingPill /></div>
  if (armoryError) return <div className="ob-boot-screen ob-boot-error"><AppVersion /><span className="ob-mark">n.</span><strong>ARMORY CONNECTION INTERRUPTED</strong><small>{armoryError}</small><button className="ob-button shimmer-button" onClick={() => window.location.reload()}>Retry connection</button></div>

  return <div className="obsidian-shell obsidian-shell-redesign dream-shell">
    <AppVersion />

    <header className="topbar">
      <a
        className="brand"
        href="#home"
        onClick={event => { event.preventDefault(); setPage('home') }}
        aria-label="n1ssan home"
      >
        <span className="brand-mark"><img src={n1ssanLogo} alt="" width={19} height={19} draggable={false} /></span>
        <span className="brand-name">n1ssan</span>
        <span className="brand-sub">CS2&nbsp;/&nbsp;LORE</span>
      </a>
      <nav className="nav glass" aria-label="Sections">
        <button className={`tab${page === 'home' ? ' is-active' : ''}`} aria-current={page === 'home' ? 'page' : undefined} onClick={() => setPage('home')}>Home</button>
        <button className={`tab${page === 'inventory' ? ' is-active' : ''}`} aria-current={page === 'inventory' ? 'page' : undefined} onClick={() => setPage('inventory')}>Armory</button>
        <button className={`tab${page === 'rada' ? ' is-active' : ''}`} aria-current={page === 'rada' ? 'page' : undefined} onClick={() => setPage('rada')}>Rada</button>
      </nav>
      <div className="top-actions">
        <span
          className={`online glass${armorySaveError ? ' is-blocked' : armoryLink.state === 'connected' ? ' is-connected' : ''}`}
          title={armorySaveError?.message ?? armoryLink.reason}
        >
          <span className="online-dot" />
          {armorySaveError ? 'Save blocked' : armoryLink.state === 'disconnected' ? 'Disconnected' : armoryLink.state === 'connected' ? 'Connected' : 'Connecting'}
        </span>
        <ProfileCard name="Cxncer" badge="Hobbyist" bio="KDMH" githubUrl="https://github.com/Cxncer" />
      </div>
    </header>

    {armorySaveError && <div className="armory-save-banner" role="alert">
      <div><strong>{armorySaveError.conflict ? 'Armory revision conflict' : 'Armory save interrupted'}</strong><span>{armorySaveError.message}</span></div>
      {armorySaveError.conflict
        ? <button className="btn btn-solid btn-small" onClick={() => window.location.reload()}>Reload latest inventory</button>
        : <button className="btn btn-solid btn-small" onClick={() => { writeBlockedRef.current = false; setArmorySaveError(null); persistSnapshot(profiles, activeId) }}>Retry save</button>}
    </div>}

    {page === 'home' && <>
      <DreamScene />
      <Fireflies active />
    </>}

    {page === 'rada' ? <main className="rada-page"><RadaPanel /></main>
    : page === 'home' ? <main className="home-page panel-home">
      <div className="home-copy">
        <p className="eyebrow reveal"><span className="spark">✦</span> Counter-Strike 2 · personal armory</p>
        <h1 className="hero-title reveal">
          <span className="title-line">Every CS2 skin.</span>
          <span className="title-line em">In a click.</span>
        </h1>
        <div className="cta-row reveal">
          <button className="btn btn-solid" onClick={() => { void markArmoryInitiated(); setPage('inventory') }}>
            Open Armory <span className="arrow">↗</span>
          </button>
        </div>
      </div>
      <div className="meta-row reveal">
        <div className="meta"><span className="meta-k">Items</span><span className="meta-v">{totalUnits} piece{totalUnits === 1 ? '' : 's'}</span></div>
        <div className="meta"><span className="meta-k">Profile</span><span className="meta-v">{profiles.find(p => p.id === activeId)?.name ?? 'No profile'}</span></div>
        <div className="meta"><span className="meta-k">Link</span><span className="meta-v">{armoryLink.state === 'connected' ? 'Connected' : armoryLink.state === 'disconnected' ? 'Disconnected' : 'Connecting'}</span></div>
      </div>
    </main>
    : <main className="armory-page">
      <div className="armory-overview">
        <div className="overview-total">
          <span className="micro">Items in inventory</span>
          <b>{String(totalUnits).padStart(2, '0')}</b>
          <small>Across your collection</small>
        </div>
        <div className="overview-grid">
          {counts.map(count => (
            <div className="overview-stat" key={count.label}>
              <strong>{String(count.count).padStart(2, '0')}</strong>
              <small>{count.label}</small>
            </div>
          ))}
        </div>
      </div>

      <div className="armory-inner">
        <aside className="armory-intro">
          <p className="armory-eyebrow"><span className="spark">✦</span> Collection · your case</p>
          <h1 className="armory-title">Your <em>Armory</em></h1>
          <p className="armory-lede">{totalUnits} piece{totalUnits === 1 ? '' : 's'} under a white case. Every skin, sticker and charm in this profile.</p>

          <div className="armory-profile">
            <span className="avatar">{(profiles.find(p => p.id === activeId)?.name ?? 'n').trim().charAt(0).toUpperCase() || 'N'}</span>
            <div className="profile-copy">
              <span className="meta-k">Inventory profile</span>
              <span className="meta-v">{profiles.find(p => p.id === activeId)?.name ?? 'No profile'}</span>
            </div>
            <button className="profile-switch" onClick={() => setDialog('profiles')}>Manage</button>
          </div>

          <div className="armory-actions">
            <button className="btn btn-solid" onClick={applyArmory} disabled={armoryApplying || !!armorySaveError || totalUnits === 0}>
              {armoryApplying ? 'Applying…' : 'Apply to CS2'} <span className="arrow">↗</span>
            </button>
            <button className="btn btn-glass" onClick={undoArmoryChange} disabled={armoryApplying || !!armorySaveError}>Undo last change</button>
          </div>

          <p className="armory-status"><span className="status-dot" />{armoryLink.reason}</p>

          {features && <div className="ob-extra-features">
            <ExtraFeaCard initial={features} onToggleChange={changeFeatures} />
            <div className="ob-online-players">
              <div className="ob-online-head">
                <span>Online Players</span>
                <small>{onlineStatus?.status || 'Not connected'}</small>
              </div>
              {onlineStatus && onlineStatus.peers.length > 0
                ? <ul>
                    {onlineStatus.peers.map(peer => (
                      <li key={peer.steamId}>
                        <span className="ob-online-name">{peer.name || `SteamID ${peer.steamId}`}</span>
                        <em className={peer.answered ? 'is-n1ssan' : ''}>
                          {peer.answered ? `n1ssan · ${peer.skins} skin${peer.skins === 1 ? '' : 's'}` : 'other player'}
                        </em>
                      </li>
                    ))}
                  </ul>
                : <p>No players detected. Join a match with other n1ssan players.</p>}
            </div>
          </div>}
        </aside>

        <section className="armory-main">
          <div className="armory-case">
            <div className="case-head">
              <span className="micro">On the shelf</span>
              <span className="micro dim">{visible.length} / {owned.length} pieces</span>
            </div>

            <div className="armory-toolbar">
              <label className="search">
                <span aria-hidden="true">⌕</span>
                <input
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  onKeyDown={event => { if (event.key === 'Enter') rememberSearch('inventory', search) }}
                  placeholder="Search your inventory…"
                  aria-label="Search your inventory"
                  autoComplete="off"
                />
              </label>
              <div className="armory-sort">
                <span className="micro">Sort</span>
                <select aria-label="Sort the shelf" value={sort} onChange={event => setSort(event.target.value)}>
                  <option value="Recently Added">Recently added</option>
                  <option value="Name A–Z">Name A–Z</option>
                  <option value="Float: Lowest">Float: lowest</option>
                  <option value="Rarity: Highest">Rarity: highest</option>
                </select>
              </div>
              <button className="btn btn-solid btn-small" onClick={() => setDialog('add')}>Add item <span className="arrow">↗</span></button>
            </div>

            <div className="armory-filters" role="group" aria-label="Filter by category">
              {['All items', 'Rifles', 'Pistols', 'Mid-Tier', 'Snipers', 'Knives', 'Gloves', 'Agents', 'Stickers', 'Charms', 'Graffiti', 'Music Kits', 'Patches', 'Collectibles', 'Tools'].map(label => (
                <button
                  key={label}
                  className={category === label ? 'is-active' : undefined}
                  onClick={() => setCategory(label)}
                >
                  {label}
                  <small>{label === 'All items' ? totalUnits : owned.filter(entry => getCategory(entry.skin) === label).reduce((sum, entry) => sum + (entry.item.quantity ?? 1), 0)}</small>
                </button>
              ))}
            </div>

            {visible.length ? <div className="armory-grid">{visible.map(({ item, skin }) => {
              const itemKind = item.kind ?? 'skin'
              const categoryLabel = getCategory(skin)
              const tint = rarityTextColor(skin)
              const openItem = () => { setStorageReturnUnit(null); setSelectedInstance(item.instanceId); setDialog(isStorageUnit(skin) ? 'storage' : 'detail') }
              const removeItem = (event: { stopPropagation: () => void }) => { event.stopPropagation(); removeInventoryItem(item) }

              if (itemKind !== 'skin') {
                const cardType = itemKind === 'sticker' ? 'Sticker' : itemKind === 'charm' ? 'Charm' : itemKind === 'graffiti' ? 'Graffiti' : itemKind === 'music_kit' ? 'Music Kit' : itemKind === 'patch' ? 'Patch' : itemKind === 'collectible' ? 'Collectible' : itemKind === 'case' ? 'Case' : itemKind === 'key' ? 'Key' : 'Tool'
                return <article
                  key={item.instanceId}
                  className="inv-card"
                  tabIndex={0}
                  role="button"
                  aria-label={skin.name}
                  onClick={openItem}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openItem() } }}
                >
                  <button className="skin-remove" aria-label={`Remove ${skin.name}`} onClick={removeItem}>×</button>
                  <h4>{skin.name}</h4>
                  <div className="inv-sub">
                    <span className="inv-rarity" style={{ color: tint }}>{skin.rarity}</span>
                    <span className="inv-qty">{(item.quantity ?? 1) > 1 ? `×${item.quantity}` : ''}</span>
                  </div>
                  <div className="inv-art">{skin.image && <img src={skin.image} alt="" loading="lazy" draggable={false} />}</div>
                  <span className="inv-type">{cardType}</span>
                </article>
              }

              const stickerChips = (item.attachments?.stickers ?? []).slice(0, 5).map(sticker => imageForKit('sticker', sticker.kitId)).filter((image): image is string => !!image)
              const charmChip = item.attachments?.charm ? imageForKit('charm', item.attachments.charm.kitId) : undefined
              const floatValue = !isAgent(skin) && item.float.trim() ? Number(item.float) : null
              const wear = floatValue === null ? ''
                : floatValue <= 0.07 ? 'FN' : floatValue <= 0.15 ? 'MW' : floatValue <= 0.38 ? 'FT' : floatValue <= 0.45 ? 'WW' : 'BS'

              return <article
                key={item.instanceId}
                className="skin-card"
                style={{ '--tint': tint, '--tint-soft': `${tint}33` } as React.CSSProperties}
                tabIndex={0}
                role="button"
                aria-label={`${skin.weapon} ${skin.name}`}
                onClick={openItem}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openItem() } }}
              >
                <button className="skin-remove" aria-label={`Remove ${skin.name}`} onClick={removeItem}>×</button>
                <div className="skin-top">
                  <h3 className="skin-name">{skin.weapon} <em>{skin.name}</em></h3>
                  <span className="skin-rarity" style={{ color: tint }}>
                    {skin.rarity} · {item.stattrak ? 'StatTrak' : item.souvenir ? 'Souvenir' : categoryLabel}
                  </span>
                  {item.customName.trim() && <span className="skin-tagline">{item.customName}</span>}
                </div>
                <div className="skin-art">
                  {skin.image && <img src={skin.image} alt="" draggable={false} loading="lazy" />}
                  {(stickerChips.length > 0 || charmChip) && <div className="skin-chips">
                    {stickerChips.map((image, index) => <span className="skin-chip" key={`sticker-${index}`}><img src={image} alt="" /></span>)}
                    {charmChip && <span className="skin-chip is-charm"><img src={charmChip} alt="" /></span>}
                  </div>}
                </div>
                <div className="skin-foot">
                  <span>Float <b>{floatValue === null ? '—' : item.float}</b></span>
                  {wear && <span className="skin-wear">{wear}</span>}
                </div>
              </article>
            })}</div> : <StatePanel
              kind="empty"
              title="Nothing on this shelf"
              action={<button className="btn btn-solid btn-small" onClick={() => { setCategory('All items'); setSearch('') }}>Clear filters</button>}
            >Try another filter, or add an item from the catalogue.</StatePanel>}

            <div className="case-foot">
              <span>Skin cards carry float and seed. Small cards hold stickers, charms and tools.</span>
              <span className="micro dim">N1SSAN / ARMORY</span>
            </div>
          </div>
        </section>
      </div>
    </main>}

    {notice && <div className="ob-notification-stack" role="status" aria-live="polite"><div className="ob-notification-icon">✓</div><div className="ob-notification-copy"><strong>Inventory updated</strong><span>{notice}</span></div><button aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button><i className="ob-notification-timer" /></div>}

    {dialog && <div className="ob-overlay" onMouseDown={e => { if (e.target === e.currentTarget) setDialog(null) }}>
      {(dialog === 'add' || dialog === 'customize' || dialog === 'quantity') && <AddToInventoryDialog
        onClose={() => setDialog(null)}
        onSelect={chooseCatalogueItem}
        specialItems={specialItems}
        specialLoading={specialLoading}
        specialError={specialError}
        slabItems={slabItems}
        slabLoading={slabLoading}
        slabError={slabError}
        facetsById={facetsById}
        // Kept mounted (so the tab, search and scroll survive) but out of
        // sight while the configure / stack dialog is in front.
        hidden={dialog !== 'add'}
        baseWeapons={baseWeapons}
        baseWeaponsLoading={baseWeaponsLoading}
        rickshawPreview={rickshawPreview}
        agentFallbackImage={rickshawImage}
      />}
      {dialog === 'customize' && pendingSkin && <section className="ob-dialog ob-customize-dialog"><div className="dialog-head"><div><div className="ob-kicker">NEW INVENTORY INSTANCE</div><h2>Configure <span>item.</span></h2><p>Set the finish details before importing it into your armory.</p></div><button className="dialog-close" onClick={() => setDialog('add')}>×</button></div><div className="detail-preview"><div className="detail-preview-art">{pendingSkin.image && <img src={pendingSkin.image} alt=""/>}</div><div><small>{pendingSkin.weapon}</small><h3>{pendingSkin.name}</h3><span><b style={{ color: rarityTextColor(pendingSkin) }}>{pendingSkin.rarity}</b> · {getCategory(pendingSkin)}</span></div></div><div className="ob-fields customize-fields"><label className="field-wide float-field">FLOAT VALUE <div className="float-slider-wrap"><div className="float-slider-value"><span>{Number(pendingFloat).toFixed(5)}</span><b>{Number(pendingFloat) <= 0.07 ? 'FN' : Number(pendingFloat) <= 0.15 ? 'MW' : Number(pendingFloat) <= 0.38 ? 'FT' : Number(pendingFloat) <= 0.45 ? 'WW' : 'BS'}</b></div><input className="float-slider" type="range" min={pendingSkin.minFloat ?? 0} max={pendingSkin.maxFloat ?? 1} step="0.00001" value={Math.min(pendingSkin.maxFloat ?? 1, Math.max(pendingSkin.minFloat ?? 0, Number(pendingFloat) || 0))} style={{ background: `linear-gradient(90deg, ${Number(pendingFloat) <= 0.07 ? '#65a9e8' : Number(pendingFloat) <= 0.15 ? '#62b987' : Number(pendingFloat) <= 0.38 ? '#b6bd55' : Number(pendingFloat) <= 0.45 ? '#d99a48' : '#d65d5d'} 0%, ${Number(pendingFloat) <= 0.07 ? '#65a9e8' : Number(pendingFloat) <= 0.15 ? '#62b987' : Number(pendingFloat) <= 0.38 ? '#b6bd55' : Number(pendingFloat) <= 0.45 ? '#d99a48' : '#d65d5d'} ${((Number(pendingFloat) - (pendingSkin.minFloat ?? 0)) / ((pendingSkin.maxFloat ?? 1) - (pendingSkin.minFloat ?? 0) || 1)) * 100}%, #303030 ${((Number(pendingFloat) - (pendingSkin.minFloat ?? 0)) / ((pendingSkin.maxFloat ?? 1) - (pendingSkin.minFloat ?? 0) || 1)) * 100}%, #303030 100%)` }} onChange={e => setPendingFloat(Number(e.target.value).toFixed(5))}/><div className="slider-marks"><span>{(pendingSkin.minFloat ?? 0).toFixed(2)}</span><span>{((pendingSkin.minFloat ?? 0) + ((pendingSkin.maxFloat ?? 1) - (pendingSkin.minFloat ?? 0)) * 0.25).toFixed(2)}</span><span>{((pendingSkin.minFloat ?? 0) + ((pendingSkin.maxFloat ?? 1) - (pendingSkin.minFloat ?? 0)) * 0.5).toFixed(2)}</span><span>{((pendingSkin.minFloat ?? 0) + ((pendingSkin.maxFloat ?? 1) - (pendingSkin.minFloat ?? 0)) * 0.75).toFixed(2)}</span><span>{(pendingSkin.maxFloat ?? 1).toFixed(2)}</span></div></div><input className="custom-float-input" value={pendingFloat} onChange={e => setPendingFloat(e.target.value)} inputMode="decimal" placeholder="Custom float (0.00000–1.00000)"/></label><label>PAINT SEED<input value={pendingSeed} onChange={e => setPendingSeed(String(Math.min(1000, Number(e.target.value.replace(/[^0-9]/g,'')) || 0)))} inputMode="numeric" maxLength={4} placeholder="0–1000"/>{getCategory(pendingSkin) === 'Knives' && pendingSkin.name === 'Case Hardened' && <small className="seed-hint">Use a seed from 0–1000. Blue Gem is a Case Hardened pattern variant determined by the paint seed.</small>}</label>{getCategory(pendingSkin) !== 'Gloves' && <div className="field-label">STATTRAK™ <button type="button" className={`stattrak-toggle ${pendingStatTrak ? 'enabled' : ''}`} aria-pressed={pendingStatTrak} onClick={() => { setPendingSouvenir(false); setPendingStatTrak(v => !v) }}><span className="st-toggle-track"><i/></span></button></div>}
{getCategory(pendingSkin) !== 'Gloves' && getCategory(pendingSkin) !== 'Knives' && <div className="field-label">SOUVENIR <button type="button" className={`stattrak-toggle ${pendingSouvenir ? 'enabled' : ''}`} aria-pressed={pendingSouvenir} onClick={() => { setPendingSouvenir(v => !v); setPendingStatTrak(false) }}><span className="st-toggle-track"><i/></span></button></div>}
<label className="field-wide">NAME TAG<input value={pendingName} onChange={e => setPendingName(e.target.value)} placeholder="Optional name tag..." maxLength={20}/></label></div><div className="dialog-actions"><button className="ob-button secondary" onClick={() => setDialog('add')}>Back to catalogue</button><button className="ob-button shimmer-button" onClick={() => { const min = pendingSkin.minFloat ?? 0, max = pendingSkin.maxFloat ?? 1, value = Number(pendingFloat); if (!Number.isFinite(value) || value < min || value > max) { setNotice(`Float must be between ${min.toFixed(5)} and ${max.toFixed(5)}`); return } addSkin(pendingSkin, 1, { float: value.toFixed(5), seed: pendingSeed, stattrak: getCategory(pendingSkin) !== 'Gloves' && pendingStatTrak, souvenir: pendingSouvenir, customName: pendingName.trim() }) }}>Add to inventory <span>＋</span></button></div></section>}
      {dialog === 'quantity' && pendingSkin && <section className="ob-dialog ob-quantity-dialog"><div className="dialog-head"><div><div className="ob-kicker">STACK QUANTITY</div><h2>Add <span>{pendingSkin.kind === 'charm' ? 'charm.' : pendingSkin.kind === 'graffiti' ? 'graffiti.' : pendingSkin.kind === 'music_kit' ? 'music kit.' : pendingSkin.kind === 'tool' ? 'tools.' : pendingSkin.kind === 'case' ? 'a case.' : pendingSkin.kind === 'key' ? 'keys.' : 'stickers.'}</span></h2><p>How many copies would you like to import?</p></div><button className="dialog-close" onClick={() => setDialog('add')}>×</button></div><div className="quantity-item-preview"><div className="catalogue-thumb">{pendingSkin.image && <img src={pendingSkin.image} alt=""/>}</div><div><strong>{pendingSkin.name}</strong><small><span style={{ color: rarityTextColor(pendingSkin) }}>{pendingSkin.rarity}</span> · {pendingSkin.kind}</small></div></div><div className="quantity-control"><button onClick={() => setPendingQuantity(n => Math.max(1,n-1))} aria-label="Decrease quantity">−</button><input type="number" min="1" max="999" value={pendingQuantity} onChange={e => setPendingQuantity(Math.max(1,Math.min(999,Number(e.target.value)||1)))}/><button onClick={() => setPendingQuantity(n => Math.min(999,n+1))} aria-label="Increase quantity">＋</button></div>{isStorageUnit(pendingSkin) && <div className="ob-fields"><label className="field-wide">NAME<input value={pendingName} onChange={e => setPendingName(e.target.value)} placeholder="Name the Storage Unit..." maxLength={40} /><small className="seed-hint">Name it here, as Lootline does, and CS2 offers "put in" straight away.</small></label></div>}{pendingSkin.kind === 'charm' && (pendingSkin.sealedStickerKit ?? 0) === 0 && <div className="ob-fields ob-charm-pattern"><label className="field-wide">CHARM PATTERN / SEED<input value={pendingCharmSeed} onChange={e => setPendingCharmSeed(String(Math.min(1000, Number(e.target.value.replace(/[^0-9]/g,'')) || 0)))} inputMode="numeric" maxLength={4} placeholder="0–1000" /><small className="seed-hint">Pick the pattern seed now; it is applied to the charm when you attach it.</small></label></div>}<div className="dialog-actions"><button className="ob-button secondary" onClick={() => setDialog('add')}>Back</button><button className="ob-button shimmer-button" onClick={() => addSkin(pendingSkin, pendingQuantity, { float: '', seed: pendingCharmSeed, stattrak: false, customName: pendingSkin.kind === 'tool' ? pendingName.trim() : '' })}>Add ×{pendingQuantity} to inventory</button></div></section>}
      {dialog === 'storage' && storageUnit && <section className="ob-dialog ob-detail-dialog ob-storage-dialog">
        <div className="dialog-head">
          <div><div className="ob-kicker">STORAGE UNIT</div><h2>{storageUnit.item.customName.trim() || 'Storage Unit'}<span>.</span></h2><p>{storageEntries.length.toLocaleString()} stored · {Math.max(0, STORAGE_UNIT_CAPACITY - storageEntries.length).toLocaleString()} slots free · put in and take out in CS2</p></div>
          <button className="dialog-close" onClick={() => setDialog(null)}>×</button>
        </div>
        <div className="detail-preview">
          <div className="detail-preview-art">{storageUnit.skin.image && <img src={storageUnit.skin.image} alt="" />}</div>
          <div><small>{storageUnit.skin.weapon}</small><h3>{storageUnit.skin.name}</h3><span className="detail-rarity-line"><b className="detail-rarity">{storageEntries.length.toLocaleString()} ITEM{storageEntries.length === 1 ? '' : 'S'}</b><i>·</i>Storage Unit</span></div>
        </div>
        {storageLoading
          ? <div className="catalogue-state">Reading the unit’s contents…</div>
          : storageEntries.length
            ? <div className="ob-add-skin-grid">{storageEntries.map((entry, index) => (
                <AddtoInvSkinCard
                  key={`${entry.item.instanceId}-${index}`}
                  itemName={entry.skin.weapon ? `${entry.skin.weapon} | ${entry.skin.name}` : entry.skin.name}
                  itemType={cardTypeLabel(entry.item, entry.skin)}
                  rarity={entry.skin.rarity}
                  imageUrl={entry.skin.image ?? ''}
                  onClick={() => { setStorageReturnUnit(storageUnit.item.instanceId); setSelectedInstance(entry.item.instanceId); setDialog('detail') }}
                />
              ))}</div>
            : <div className="ob-storage-empty">Nothing inside this unit yet.<span>Put items in from CS2’s Storage Unit screen and they show up here.</span></div>}
        <div className="dialog-actions">
          <button className="ob-button secondary" onClick={() => { setStorageReturnUnit(storageUnit.item.instanceId); setDialog('detail') }}>Item details</button>
          <button className="ob-button shimmer-button" onClick={() => setDialog(null)}>Done</button>
        </div>
      </section>}
      {dialog === 'detail' && selected && <section className="ob-dialog ob-detail-dialog"><div className="dialog-head"><div><h2>Item <span>details.</span></h2></div><button className="dialog-close" onClick={() => setDialog(null)}>×</button></div><div className="detail-preview"><div className="detail-preview-art">{selected.skin.image && <img src={selected.skin.image} alt="" />}</div><div><small>{selected.skin.weapon}</small><h3>{selected.skin.name}</h3><span className="detail-rarity-line"><b className={`detail-rarity rarity-${rarityClass(selected.skin.rarity)}`}>{selected.skin.rarity}</b><i>·</i>{getCategory(selected.skin)}</span></div></div><div className="ob-fields">{(selected.item.kind ?? 'skin') === 'skin' && !isAgent(selected.skin) && <><label>FLOAT VALUE<input value={selected.item.float} onChange={e => updateSelected({ float: e.target.value })} inputMode="decimal" /></label><label>PAINT SEED<input value={selected.item.seed} onChange={e => updateSelected({ seed: String(Math.min(1000, Number(e.target.value.replace(/[^0-9]/g,'')) || 0)) })} inputMode="numeric" maxLength={4} placeholder="0–1000" />{getCategory(selected.skin) === 'Knives' && selected.skin.name === 'Case Hardened' && <small className="seed-hint">Use a seed from 0–1000. Blue Gem is determined by the Case Hardened paint seed.</small>}</label></>}{(selected.item.kind ?? 'skin') === 'skin' && isAgent(selected.skin) && <label className="field-wide">AGENT MODEL PATH<input value={selected.item.modelPath ?? ''} onChange={e => updateSelected({ modelPath: e.target.value })} placeholder="models/agents/ctm_..." /><small className="seed-hint">A model already mounted in CS2; empty keeps the agent's own. It is left alone when the model does not load.</small></label>}{((selected.item.kind ?? 'skin') === 'skin' || isStorageUnit(selected.skin)) && <label className="field-wide">CUSTOM NAME<input value={selected.item.customName ?? ''} onChange={e => updateSelected({ customName: e.target.value })} placeholder={isStorageUnit(selected.skin) ? 'Label this storage unit...' : 'Name this item...'} /></label>}{(selected.item.kind ?? 'skin') === 'skin' && !isAgent(selected.skin) && getCategory(selected.skin) !== 'Gloves' && <button type="button" className={`stattrak-toggle ${selected.item.stattrak ? 'enabled' : ''}`} aria-pressed={selected.item.stattrak} onClick={() => updateSelected({ stattrak: !selected.item.stattrak, souvenir: false })}><span className="st-toggle-label">ST</span><span className="st-toggle-track"><i /></span></button>}{(selected.item.kind ?? 'skin') === 'skin' && !isAgent(selected.skin) && getCategory(selected.skin) !== 'Gloves' && getCategory(selected.skin) !== 'Knives' && <button type="button" className={`stattrak-toggle ${selected.item.souvenir ? 'enabled' : ''}`} aria-pressed={!!selected.item.souvenir} onClick={() => updateSelected({ souvenir: !selected.item.souvenir, stattrak: false })}><span className="st-toggle-label">SV</span><span className="st-toggle-track"><i /></span></button>}</div>{selected.item.attachments && (selected.item.attachments.stickers.length > 0 || selected.item.attachments.charm) && <div className="attach-panel"><div className="attach-preview-row">{[...selected.item.attachments.stickers].sort((a, b) => a.slot - b.slot).map(sticker => { const name = labelForKit('sticker', sticker.kitId); const image = imageForKit('sticker', sticker.kitId); return <div className="attach-preview-item" key={sticker.slot} title={`Slot ${sticker.slot + 1}: ${name} · wear ${sticker.wear.toFixed(3)} · rotation ${sticker.rotation.toFixed(1)}° · offset ${sticker.offsetX.toFixed(2)}, ${sticker.offsetY.toFixed(2)}`}><div className="attach-preview-art">{image ? <img src={image} alt={name} loading="lazy" /> : <span>ST</span>}</div><small>{name}</small></div>})}{selected.item.attachments.charm && (() => { const charm = selected.item.attachments.charm; const name = labelForKit('charm', charm.kitId); const image = imageForKit('charm', charm.kitId); return <div className="attach-preview-item attach-preview-charm" title={`Charm: ${name} · seed ${charm.seed} · position ${charm.x.toFixed(2)}, ${charm.y.toFixed(2)}, ${charm.z.toFixed(2)}`}><div className="attach-preview-art">{image ? <img src={image} alt={name} loading="lazy" /> : <span>CH</span>}</div><small>{name}</small></div>})()}</div></div>}{(selected.item.kind ?? 'skin') !== 'skin' && <div className="imported-item-note">Imported quantity: <strong>×{selected.item.quantity ?? 1}</strong> · Attach it from a weapon’s detail panel.</div>}<div className="dialog-actions">{storageReturnUnit && <button className="ob-button secondary" onClick={() => { setSelectedInstance(storageReturnUnit); setDialog('storage') }}>← Back to unit</button>}{isStorageUnit(selected.skin) && <button className="ob-button secondary" onClick={() => setDialog('storage')}>Contents</button>}{statTrakTool && (selected.item.kind ?? 'skin') === 'skin' && selected.item.stattrak && !selected.item.souvenir && <button className="ob-button secondary" onClick={() => setDialog('swap')}>Swap StatTrak</button>}<button className="ob-button shimmer-button remove-item-button" onClick={removeSelected}>Remove item</button><button className="ob-button shimmer-button" onClick={() => setDialog(null)}>Done</button></div></section>}
      {dialog === 'swap' && selected && <section className="ob-dialog ob-swap-dialog"><div className="dialog-head"><div><div className="ob-kicker">STATTRAK SWAP</div><h2>Swap <span>counts.</span></h2><p>Pick the item that trades its kill count with {selected.skin.name}. One StatTrak Swap Tool is used up.</p></div><button className="dialog-close" onClick={() => setDialog('detail')}>×</button></div>{(() => { const targets = items.filter(item => (item.kind ?? 'skin') === 'skin' && item.stattrak && item.instanceId !== selected.item.instanceId); if (targets.length === 0) return <p className="seed-hint">No other StatTrak item is in this profile.</p>; return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(118px, 1fr))', gap: '10px', maxHeight: '44vh', overflowY: 'auto', marginTop: '14px' }}>{targets.map(item => { const skin = catalogueById.get(catalogueDefinitionId('skin', item.definitionId)); if (!skin) return null; return <button key={item.instanceId} style={{ background: 'none', border: '1px solid #2a2a30', borderRadius: '10px', padding: '8px', cursor: 'pointer', color: 'inherit', textAlign: 'center' }} onClick={() => swapStatTrak(item.instanceId)}><div className="catalogue-thumb">{skin.image && <img src={skin.image} alt="" loading="lazy" />}</div><small>{skin.weapon} | {skin.name}</small><small className="seed-hint">{Number(item.stattrakKills ?? 0)} kills</small></button> })}</div> })()}<div className="dialog-actions"><button className="ob-button secondary" onClick={() => setDialog('detail')}>Back</button></div></section>}
      {dialog === 'profiles' && <section className="ob-dialog ob-profiles-dialog"><div className="dialog-head"><div><h2>Manage <span>profiles.</span></h2></div><button className="dialog-close" onClick={() => setDialog(null)}>×</button></div><div className="profile-list">{profiles.map(p => <div className={p.id === activeId ? 'profile-row current' : 'profile-row'} key={p.id}>{editingProfileId === p.id ? <div className="profile-rename"><input autoFocus value={editingProfileName} aria-label={`Rename ${p.name}`} onChange={e => setEditingProfileName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveProfileRename(p.id); if (e.key === 'Escape') setEditingProfileId(null) }} /><button className="profile-action-save" onClick={() => saveProfileRename(p.id)} disabled={!editingProfileName.trim()}>Save</button><button className="profile-action-cancel" onClick={() => setEditingProfileId(null)}>Cancel</button></div> : <><button className="profile-load" onClick={() => switchProfile(p.id)}><span className="profile-radio">{p.id === activeId && <i />}</span><span><strong>{p.name}</strong><small>{p.items.reduce((sum,item) => sum + (item.quantity ?? 1), 0)} items · Updated {new Date(p.updatedAt).toLocaleString()}</small></span></button><button className="profile-rename-trigger" title={`Rename ${p.name}`} aria-label={`Rename ${p.name}`} onClick={() => beginRenameProfile(p)}>✎</button><button className="profile-delete" title="Delete profile" onClick={() => deleteProfile(p.id)} disabled={profiles.length < 2}>×</button></>}</div>)}</div><div className="new-profile"><label>NEW PROFILE<input value={profileName} onChange={e => setProfileName(e.target.value)} placeholder="e.g. Tournament setup" onKeyDown={e => { if (e.key === 'Enter') saveProfile() }} /></label><button className="ob-button shimmer-button" onClick={saveProfile} disabled={!profileName.trim()}>Create profile <span>＋</span></button></div></section>}
      {dialog === 'diagnostics' && diagnostics && <section className="ob-dialog ob-diagnostics-dialog"><div className="dialog-head"><div><div className="ob-kicker">SYSTEM HEALTH</div><h2>Diagnostics<span>.</span></h2><p>Runtime condition from the DLL status record, the Bridge, and the loader.</p></div><button className="dialog-close" onClick={() => setDialog(null)}>×</button></div><div className={`diagnostic-summary ${conditionTone(diagnostics.condition)}`}><span className={`diagnostic-state ${conditionTone(diagnostics.condition)}`} /><strong>{diagnostics.condition}</strong><small>protocol {diagnostics.protocol} · {new Date(diagnostics.generatedAt).toLocaleTimeString()}</small><button className="ob-button secondary diagnostic-refresh" onClick={refreshDiagnostics} disabled={diagnosticsLoading}>{diagnosticsLoading ? 'Refreshing…' : 'Refresh'}</button><button className="ob-button secondary diagnostic-refresh" onClick={async () => { try { await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2)); setDiagnosticsCopied(true); window.setTimeout(() => setDiagnosticsCopied(false), 2000) } catch { setDiagnosticsCopied(false) } }}>{diagnosticsCopied ? 'Copied' : 'Copy report'}</button></div>{<div className="diagnostic-actions"><button className="ob-button secondary diagnostic-refresh" onClick={() => runControl('reinject', 'Re-injecting runtime')} disabled={!!controlBusy}>{controlBusy === 'reinject' ? 'Re-injecting…' : 'Re-inject runtime'}</button><button className="ob-button secondary diagnostic-refresh" onClick={() => runControl('restart-bridge', 'Restarting Bridge')} disabled={!!controlBusy}>{controlBusy === 'restart-bridge' ? 'Restarting…' : 'Restart Bridge'}</button><button className="ob-button secondary diagnostic-refresh" onClick={() => runControl('restart-game', 'Restarting CS2')} disabled={!!controlBusy} title="Close Counter-Strike 2 and start it again with n1ssan.">{controlBusy === 'restart-game' ? 'Restarting CS2…' : 'Restart CS2'}</button>{controlMessage && <span className="diagnostic-control-note">{controlMessage}</span>}</div>}<div className="diagnostic-list">{diagnostics.sources.map(source => <div key={source.id}><span className={`diagnostic-state ${conditionTone(source.condition)}`} /><span><strong>{source.label}</strong><small>{source.message}</small><small className="diagnostic-action">{source.action}</small></span><b>{source.code}</b></div>)}</div>{diagnostics.armory && <ArmoryStatePanel armory={diagnostics.armory} />}<div className="dialog-foot">Live diagnostics from the Bridge on 127.0.0.1:3210 · codes match failure-taxonomy.md</div></section>}
      {dialog === 'diagnostics' && !diagnostics && <section className="ob-dialog ob-diagnostics-dialog"><div className="dialog-head"><div><div className="ob-kicker">SYSTEM HEALTH</div><h2>Diagnostics<span>.</span></h2><p>Runtime and compatibility checks for the CS2 integration.</p></div><button className="dialog-close" onClick={() => setDialog(null)}>×</button></div><div className="diagnostic-list"><div><span className="diagnostic-state pending" /><span><strong>CS2 process detection</strong><small>Not connected · preview cannot inspect local processes</small></span><b>WAITING</b></div><div><span className="diagnostic-state online" /><span><strong>Bridge connection</strong><small>Armory inventory API is connected and persistent</small></span><b>ONLINE</b></div><div><span className="diagnostic-state pending" /><span><strong>Offsets &amp; signatures</strong><small>Version validation will report outdated definitions here</small></span><b>NOT CHECKED</b></div></div><div className="dialog-foot">{diagnosticsLoading ? 'Reading runtime status…' : 'No live diagnostics · start the launcher and the Bridge, then reopen this panel'}</div></section>}
    </div>}
    <BackToTop />
  </div>
}
