import '../../shared/browser-session'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import ObsidianApp from './ObsidianApp'
// the prototype page is the design: its base and Armory sheets load after
// obsidian.css, and dream.css adds the shell, dialogs and extra card.
import '../../shared/prototype.css'
import '../../shared/prototype-armory.css'
import '../../shared/dream.css'
import '../../shared/night.css'
import { selectRuntimeMode } from '../../shared/runtime-mode'
import { initThemeToggle } from '../../shared/theme'

void selectRuntimeMode('armory')

// Day / night button at the bottom-left corner. The stored theme is applied
// by the theme module at import time, before the first paint.
initThemeToggle()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ObsidianApp />
  </StrictMode>,
)
