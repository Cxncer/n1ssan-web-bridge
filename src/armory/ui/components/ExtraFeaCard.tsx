import React, { useState } from 'react'
import './ExtraFeaCard.css'

export interface ExtraFeaturesState {
  autoAcceptMatch: boolean
  fpsCounter: boolean
}

interface ExtraFeaCardProps {
  /** Values the Bridge already has saved; the card opens with these. */
  initial?: ExtraFeaturesState
  onToggleChange?: (features: ExtraFeaturesState) => void
}

export const ExtraFeaCard: React.FC<ExtraFeaCardProps> = ({ initial, onToggleChange }) => {
  const [features, setFeatures] = useState<ExtraFeaturesState>(() => initial ?? {
    autoAcceptMatch: false,
    fpsCounter: false,
  })

  const handleToggle = (key: keyof ExtraFeaturesState) => {
    setFeatures((prev) => {
      const updated = { ...prev, [key]: !prev[key] }
      if (onToggleChange) {
        onToggleChange(updated)
      }
      return updated
    })
  }

  return (
    <div className="extra-fea-card">
      <div
        className={`ambient-glow ${
          features.autoAcceptMatch || features.fpsCounter ? 'active' : ''
        }`}
      />

      <header className="extra-fea-header">
        <h2>Extra Features</h2>
      </header>

      <div className="extra-fea-list">
        <div
          className="extra-fea-item"
          onClick={() => handleToggle('autoAcceptMatch')}
        >
          <div className="extra-fea-info">
            <span className="extra-fea-title">Auto Accept Match</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={features.autoAcceptMatch}
            aria-label="Auto accept match"
            className={`toggle-switch ${features.autoAcceptMatch ? 'on' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              handleToggle('autoAcceptMatch')
            }}
          >
            <span className="toggle-thumb" />
          </button>
        </div>

        <div
          className="extra-fea-item"
          onClick={() => handleToggle('fpsCounter')}
        >
          <div className="extra-fea-info">
            <span className="extra-fea-title">FPS Counter</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={features.fpsCounter}
            aria-label="FPS counter"
            className={`toggle-switch ${features.fpsCounter ? 'on' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              handleToggle('fpsCounter')
            }}
          >
            <span className="toggle-thumb" />
          </button>
        </div>
      </div>
    </div>
  )
}

export default ExtraFeaCard
