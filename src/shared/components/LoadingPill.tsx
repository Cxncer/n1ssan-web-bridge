import './LoadingPill.css'

type LoadingPillProps = {
  /** Centred text. The pill is the workspace's loading state, so its default is the word itself. */
  label?: string
}

/**
 * The mid-screen loading pill.
 *
 * The same capsule the game draws for its frame rate, in the same purple: a
 * translucent dark body, a bright rim and one band of light running around that
 * rim. It sits on a dimmed backdrop, so a workspace that is still connecting
 * reads as "loading" rather than as a page that failed to render.
 *
 * The travelling light is a conic gradient rotated through an animated CSS
 * angle. Browsers without `@property` support simply get the static rim - the
 * pill never depends on the animation to be readable.
 */
export function LoadingPill({ label = 'Loading...' }: LoadingPillProps) {
  return (
    <div className="n1-loading-overlay" role="status" aria-live="polite" aria-label={label}>
      <div className="n1-loading-pill">
        <span className="n1-loading-text">{label}</span>
      </div>
    </div>
  )
}

export default LoadingPill
