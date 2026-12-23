import React from 'react'
import './StatePanel.css'

// One shared panel for the five interface states: loading, empty, error,
// disabled and success. Pages use the same tones, spacing and wording so a
// state looks the same in Armory, Loadout and the catalogue.
export type StateKind = 'loading' | 'empty' | 'error' | 'disabled' | 'success'

export const StatePanel: React.FC<{
  kind: StateKind
  title?: string
  children?: React.ReactNode
  action?: React.ReactNode
}> = ({ kind, title, children, action }) => (
  <div
    className={`n1-state n1-state-${kind}`}
    role={kind === 'error' ? 'alert' : 'status'}
    aria-live="polite"
  >
    {kind === 'loading' && <span className="n1-state-spinner" aria-hidden="true" />}
    {title && <strong>{title}</strong>}
    {children && <small>{children}</small>}
    {action && <div className="n1-state-action">{action}</div>}
  </div>
)

export default StatePanel
