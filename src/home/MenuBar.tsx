import * as React from 'react'
import { motion } from 'framer-motion'
import type { Transition, Variants } from 'framer-motion'
import type { LucideIcon } from 'lucide-react'

interface MenuItem {
  icon: LucideIcon
  label: string
  href: string
  gradient: string
  iconColor: string
}

interface MenuBarProps extends Omit<
  React.HTMLAttributes<HTMLDivElement>,
  | 'onDrag' | 'onDragStart' | 'onDragEnd' | 'onDragTransitionEnd'
  | 'onAnimationStart' | 'onAnimationEnd'
> {
  items: MenuItem[]
  activeItem?: string
  onItemClick?: (label: string) => void
}

const itemVariants = {
  initial: { rotateX: 0, opacity: 1 },
  hover: { rotateX: -90, opacity: 0 },
}

const backVariants = {
  initial: { rotateX: 90, opacity: 0 },
  hover: { rotateX: 0, opacity: 1 },
}

const glowVariants: Variants = {
  initial: { opacity: 0, scale: 0.8 },
  hover: {
    opacity: 1,
    scale: 2,
    transition: {
      opacity: { duration: 0.5, ease: [0.4, 0, 0.2, 1] as [number, number, number, number] },
      scale: { duration: 0.5, type: 'spring', stiffness: 300, damping: 25 },
    },
  },
}

const navGlowVariants: Variants = {
  initial: { opacity: 0 },
  hover: {
    opacity: 1,
    transition: {
      duration: 0.5,
      ease: [0.4, 0, 0.2, 1] as [number, number, number, number],
    },
  },
}

const sharedTransition: Transition = {
  type: 'spring',
  stiffness: 100,
  damping: 20,
  duration: 0.5,
}

export const MenuBar = React.forwardRef<HTMLDivElement, MenuBarProps>(
  ({ className, items, activeItem, onItemClick, style, ...props }, ref) => {
    return (
      <motion.nav
        ref={ref}
        className={className}
        style={{
          padding: 8,
          borderRadius: 16,
          background: 'linear-gradient(to bottom, rgba(255,255,255,0.8), rgba(255,255,255,0.4))',
          backdropFilter: 'blur(16px)',
          WebkitBackdropFilter: 'blur(16px)',
          border: '1px solid rgba(0,0,0,0.08)',
          boxShadow: '0 10px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.1)',
          position: 'relative',
          overflow: 'hidden',
          ...style,
        }}
        initial="initial"
        whileHover="hover"
        {...props}
      >
        <motion.div
          style={{
            position: 'absolute',
            inset: -8,
            background:
              'radial-gradient(circle, transparent 30%, rgba(96,165,250,0.25) 30%, rgba(96,165,250,0.25) 60%, rgba(192,132,252,0.25) 60%, rgba(192,132,252,0.25) 90%, transparent 90%)',
            borderRadius: 24,
            zIndex: 0,
            pointerEvents: 'none',
          }}
          variants={navGlowVariants}
        />
        <ul
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            position: 'relative',
            zIndex: 10,
            margin: 0,
            padding: 0,
            listStyle: 'none',
          }}
        >
          {items.map((item) => {
            const Icon = item.icon
            const isActive = item.label === activeItem

            return (
              <motion.li key={item.label} style={{ position: 'relative' }}>
                <button
                  onClick={() => onItemClick?.(item.label)}
                  style={{ display: 'block', width: '100%', background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: 'inherit' }}
                >
                  <motion.div
                    style={{ display: 'block', borderRadius: 12, overflow: 'visible', position: 'relative', perspective: '600px' }}
                    whileHover="hover"
                    initial="initial"
                  >
                    <motion.div
                      style={{
                        position: 'absolute',
                        inset: 0,
                        zIndex: 0,
                        pointerEvents: 'none',
                        background: item.gradient,
                        opacity: isActive ? 1 : 0,
                        borderRadius: 16,
                      }}
                      variants={glowVariants}
                      animate={isActive ? 'hover' : 'initial'}
                    />
                    <motion.div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 16px',
                        position: 'relative',
                        zIndex: 10,
                        background: 'transparent',
                        borderRadius: 12,
                        color: isActive ? '#18181b' : '#71717a',
                        fontSize: 14,
                        fontWeight: 500,
                        transformStyle: 'preserve-3d',
                        transformOrigin: 'center bottom',
                      }}
                      variants={itemVariants}
                      transition={sharedTransition}
                    >
                      <span style={{ color: isActive ? undefined : '#18181b' }}>
                        <Icon size={20} style={isActive ? { color: item.iconColor } : undefined} />
                      </span>
                      <span>{item.label}</span>
                    </motion.div>
                    <motion.div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 16px',
                        position: 'absolute',
                        inset: 0,
                        zIndex: 10,
                        background: 'transparent',
                        borderRadius: 12,
                        color: isActive ? '#18181b' : '#71717a',
                        fontSize: 14,
                        fontWeight: 500,
                        transformStyle: 'preserve-3d',
                        transformOrigin: 'center top',
                        rotateX: 90,
                      }}
                      variants={backVariants}
                      transition={sharedTransition}
                    >
                      <span>
                        <Icon size={20} style={isActive ? { color: item.iconColor } : undefined} />
                      </span>
                      <span>{item.label}</span>
                    </motion.div>
                  </motion.div>
                </button>
              </motion.li>
            )
          })}
        </ul>
      </motion.nav>
    )
  },
)

MenuBar.displayName = 'MenuBar'