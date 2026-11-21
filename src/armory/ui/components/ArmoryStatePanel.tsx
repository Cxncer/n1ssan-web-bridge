import React from 'react'
import './ArmoryStatePanel.css'
import type { ArmoryStatusDocument } from '../../../shared/diagnostics'

// Plain-language labels: the panel answers "why is this slot not showing my
// skin", so it never repeats the engine wording.
const STATE_LABELS: Record<string, { label: string; tone: string }> = {
  native: { label: 'real loadout', tone: 'ok' },
  'saved-slot': { label: 'saved selection', tone: 'ok' },
  'no-selection': { label: 'no item in slot', tone: 'warn' },
  'foreign-item': { label: 'vanilla item in slot', tone: 'warn' },
  'definition-mismatch': { label: 'wrong weapon', tone: 'warn' },
  'no-projection': { label: 'nothing to paint', tone: 'bad' },
  'not-owned': { label: 'other player', tone: 'muted' },
  'unknown-slot': { label: 'slot unknown', tone: 'bad' },
  unknown: { label: 'unknown', tone: 'muted' },
}

const stateOf = (state: string) => STATE_LABELS[state] ?? STATE_LABELS.unknown

export const ArmoryStatePanel: React.FC<{ armory: ArmoryStatusDocument }> = ({ armory }) => {
  const painting = armory.slots.filter(slot => slot.state === 'native' || slot.state === 'saved-slot')
  const fromSaved = armory.slots.filter(slot => slot.state === 'saved-slot').length

  return (
    <div className="armory-state">
      <header className="armory-state-head">
        <span>Armory slots</span>
        <small>
          {painting.length}/{armory.slots.length} painting
          {fromSaved > 0 ? ` · ${fromSaved} from the saved selection` : ''}
        </small>
      </header>

      <div className="armory-state-counters">
        <span><b>{armory.counters.restores}</b> restores</span>
        <span className={armory.counters.drift > 0 ? 'warn' : ''}>
          <b>{armory.counters.drift}</b> mid-match reverts re-applied
        </span>
        <span className={armory.counters.restoreTimeouts > 0 ? 'bad' : ''}>
          <b>{armory.counters.restoreTimeouts}</b> restore timeouts
        </span>
        <span className={armory.counters.attachReadbackFailures > 0 ? 'warn' : ''}>
          <b>{armory.counters.attachReadbackFailures}</b> sticker read-backs failed
        </span>
        <span><b>{armory.counters.skippedEntities}</b> enemy weapons skipped</span>
      </div>

      {armory.offsets && (
        <p className="armory-state-empty">
          Offsets: {armory.offsets.applied}/{armory.offsets.checked} found by name
          {armory.offsets.unresolved > 0 ? ` · ${armory.offsets.unresolved} unresolved` : ''}
          {armory.offsets.coreTrusted ? '' : ' · paint writes disabled'}
          {armory.buildId ? ` · build ${armory.buildId}` : ''}
        </p>
      )}

      {armory.slots.length === 0 ? (
        <p className="armory-state-empty">No slot has been applied yet this session.</p>
      ) : (
        <div className="armory-state-rows">
          {armory.slots.map(slot => {
            const state = stateOf(slot.state)
            return (
              <div className="armory-state-row" key={`${slot.team}-${slot.slot}`}>
                <b>{slot.team}</b>
                <span className="armory-state-slot">{slot.slot}</span>
                <em className={`armory-state-tag ${state.tone}`}>{state.label}</em>
                <span className="armory-state-def">{slot.definition || '—'}</span>
                <small title={slot.detail}>{slot.detail}</small>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export default ArmoryStatePanel
