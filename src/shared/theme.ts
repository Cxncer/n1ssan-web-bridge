// Day / night switch for the Obsidian (Home / Armory / Rada) window.
//
// One round icon button sits at the bottom-left corner of every page. The
// choice is kept in localStorage so it follows the visitor between pages.
// The theme is written to <html data-theme="day|night">; every night style
// is scoped to that attribute, so day mode stays untouched.
export type Theme = 'day' | 'night'

const KEY = 'n1ssan-theme'
const root = document.documentElement

export function readTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'night' ? 'night' : 'day'
  } catch {
    return 'day'
  }
}

function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme)
  } catch {
    /* private mode */
  }
}

export function applyTheme(theme: Theme) {
  root.setAttribute('data-theme', theme)
  const button = document.querySelector<HTMLButtonElement>('.theme-toggle')
  if (button) {
    button.setAttribute('aria-label', theme === 'night' ? 'Switch to day mode' : 'Switch to night mode')
    button.setAttribute('aria-pressed', theme === 'night' ? 'true' : 'false')
  }
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
  }
  meta.setAttribute('content', theme === 'night' ? '#081221' : '#22362a')
}

// Apply the stored theme as soon as this module is loaded, before the app paints.
applyTheme(readTheme())

const SUN = '<svg class="icon-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6M5.4 5.4l1.8 1.8M16.8 16.8l1.8 1.8M18.6 5.4l-1.8 1.8M7.2 16.8l-1.8 1.8"/></svg>'
const MOON = '<svg class="icon-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20.2 14.6A8.6 8.6 0 0 1 9.4 3.8a8.6 8.6 0 1 0 10.8 10.8Z"/><path d="M17.2 4.4l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5.5-1.3Z" fill="currentColor" stroke="none"/></svg>'

/** Adds the floating day / night button and its soft veil once per document. */
export function initThemeToggle() {
  if (document.querySelector('.theme-toggle')) return

  let theme = readTheme()
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const inDelay = reduce ? 0 : 380
  const outDelay = reduce ? 0 : 140

  const veil = document.createElement('div')
  veil.className = 'theme-veil'
  veil.setAttribute('aria-hidden', 'true')
  document.body.appendChild(veil)

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'theme-toggle'
  button.innerHTML = SUN + MOON
  document.body.appendChild(button)

  applyTheme(theme)

  let switching = false
  button.addEventListener('click', () => {
    if (switching) return
    switching = true
    button.disabled = true

    const next: Theme = theme === 'night' ? 'day' : 'night'
    root.classList.remove('to-day', 'to-night')
    root.classList.add('theme-fading', next === 'day' ? 'to-day' : 'to-night')

    window.setTimeout(() => {
      theme = next
      saveTheme(theme)
      applyTheme(theme)
      window.dispatchEvent(new CustomEvent('n1ssan:theme', { detail: { theme } }))

      window.setTimeout(() => {
        root.classList.remove('theme-fading', 'to-day', 'to-night')
        button.disabled = false
        switching = false
      }, outDelay)
    }, inDelay)
  })
}
