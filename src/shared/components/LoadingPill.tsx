import './LoadingPill.css'

type LoadingPillProps = {
  /** Centred text. The pill is the workspace's loading state, so its default is the word itself. */
  label?: string
}

/**
 * The mid-screen loading pill.
 *
 * The same capsule the game draws: a dark body, a faint hairline and a liquid
 * fill rising from the bottom - green at its surface, deep purple at its foot,
 * the gradient the desktop app and the in-game pill share. It sits on a dimmed
 * backdrop, so a workspace that is still connecting reads as "loading" rather
 * than as a page that failed to render.
 *
 * The workspace has no per-item progress to report, so the fill sweeps over the
 * pill's own five seconds. The game's pill reads ArmoryInventory's real items
 * applied instead, and stays up until the replacement ends.
 */
export function LoadingPill({ label = 'Loading...' }: LoadingPillProps) {
  return (
    <div className="n1-loading-overlay" role="status" aria-live="polite" aria-label={label}>
      <div className="n1-loading-pill">
        <span className="n1-loading-fill" aria-hidden="true">
          <span className="n1-loading-liquid" />
        </span>
        <span className="n1-loading-text">{label}</span>
      </div>
    </div>
  )
}

export default LoadingPill
