import './shared/browser-session'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import LoadoutApp, { type Skin } from './loadout/LoadoutApp'
import { HomePage } from './home/HomePage'
import skinData from './skins.json'
import knifeData from './armory/ui/knife-skins.json'
import { selectRuntimeMode } from './shared/runtime-mode'

const normalizedPath = window.location.pathname.replace(/\/+$/, '') || '/'
const isLoadoutRoute = normalizedPath === '/loadout' || new URLSearchParams(window.location.search).get('page') === 'loadout'
const isHomeRoute = normalizedPath === '/home' || new URLSearchParams(window.location.search).get('page') === 'home'

if (isLoadoutRoute) {
  void selectRuntimeMode('loadout')
}

// Loadout and Armory share one catalogue identity. Knives come from the
// expanded knife catalogue (the same source Obsidian/Armory uses); legacy
// numeric knife rows in skins.json are excluded to avoid duplicate identities.
const isKnife = (skin: Skin) => /knife|kniv/i.test(`${skin.type} ${skin.weapon}`)
const loadoutCatalogue: Skin[] = [
  ...(skinData as Skin[]).filter(skin => !isKnife(skin)),
  ...(knifeData as unknown as Skin[]),
]

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isHomeRoute ? <HomePage /> : isLoadoutRoute ? <LoadoutApp skins={loadoutCatalogue} /> : <App />}
  </StrictMode>,
)
