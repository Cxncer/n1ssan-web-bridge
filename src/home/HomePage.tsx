import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Home, Package, Swords } from 'lucide-react'
import { MenuBar } from './MenuBar'
import { ThinkingOrb } from './ThinkingOrb'

const MENU_ITEMS = [
  { icon: Home, label: 'Home', href: '/', gradient: 'linear-gradient(135deg, rgba(96,165,250,0.3), rgba(192,132,252,0.3))', iconColor: '#60a5fa' },
  { icon: Package, label: 'Loadout', href: '/loadout', gradient: 'linear-gradient(135deg, rgba(74,222,128,0.3), rgba(96,165,250,0.3))', iconColor: '#4ade80' },
  { icon: Swords, label: 'Armory', href: '/armory', gradient: 'linear-gradient(135deg, rgba(251,146,60,0.3), rgba(248,113,113,0.3))', iconColor: '#fb923c' },
]

// Minimum time the "Initiating..." orb stays up, even if the scene is ready
// instantly — the loading beat is part of the experience.
const MIN_LOAD_MS = 2200
const FADE_MS = 600

export function HomePage() {
  const [ready, setReady] = useState(false)
  const [sceneReady, setSceneReady] = useState(false)
  const minTimer = useRef<number | null>(null)

  useEffect(() => {
    document.title = 'Home - n1ssan'
  }, [])

  useEffect(() => {
    const start = performance.now()
    const finish = () => {
      const elapsed = performance.now() - start
      const wait = Math.max(0, MIN_LOAD_MS - elapsed)
      minTimer.current = window.setTimeout(() => setReady(true), wait)
    }
    // If the scene already signalled ready, just respect the minimum beat.
    if (sceneReady) finish()
    return () => {
      if (minTimer.current !== null) window.clearTimeout(minTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneReady])

  const handleItemClick = useCallback((label: string) => {
    const item = MENU_ITEMS.find((i) => i.label === label)
    if (item) window.location.assign(item.href)
  }, [])

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#fff' }}>
      {/* Hero scene (Quiet Field) as the main background */}
      <iframe
        title="home-scene"
        src="/home-scene.html"
        onLoad={() => setSceneReady(true)}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          border: 'none',
          display: 'block',
          opacity: ready ? 1 : 0,
          transition: `opacity ${FADE_MS}ms ease`,
        }}
      />

      {/* Glow menu header */}
      <motion.div
        initial={{ opacity: 0, y: -16 }}
        animate={ready ? { opacity: 1, y: 0 } : { opacity: 0, y: -16 }}
        transition={{ duration: 0.6, ease: [0.4, 0, 0.2, 1], delay: ready ? 0.15 : 0 }}
        style={{ position: 'absolute', top: 16, left: '50%', translateX: '-50%', zIndex: 20 }}
      >
        <MenuBar items={MENU_ITEMS} activeItem="Home" onItemClick={handleItemClick} />
      </motion.div>

      {/* Loading screen: plain white background + ThinkingOrb pill */}
      <AnimatePresence>
        {!ready && (
          <motion.div
            key="loading"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: FADE_MS / 1000, ease: 'easeInOut' }}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 30,
              background: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ThinkingOrb label="Initiating..." />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}