// n1ssan Bridge / log replay
// A captured session log contains everything needed to answer "did a slot end
// the session without its skin" without running CS2. This module parses the
// lines the runtime already writes, so a fix can be re-tested against a real
// session in milliseconds instead of another live match.

export type ArmoryLogEvent =
  | { kind: 'paint'; team: string; definition: number; paintKit: number; source: string }
  | { kind: 'restore-start'; assignments: number; profileId: string }
  | { kind: 'restore-complete'; equipped: number; skipped: number }
  | { kind: 'restore-timeout'; equipped: number; failed: number }
  | { kind: 'readback-miss'; itemId: string }
  | { kind: 'readback-given-up'; itemId: string }
  | { kind: 'drift' }
  | { kind: 'digest'; slots: number; painted: number; drift: number }

export type ArmorySessionSummary = {
  paints: number
  restoreStarts: number
  restoreCompletions: number
  restoreTimeouts: number
  readbackMisses: number
  readbackGivenUp: number
  drifts: number
  digest: { slots: number; painted: number; drift: number } | null
  // True when the last restore attempt gave up without a later success: that is
  // the state that used to leave every remaining slot on its real skin.
  wedged: boolean
  reasons: string[]
}

const number = (text: string | undefined): number => {
  const value = Number(text)
  return Number.isFinite(value) ? value : 0
}

const field = (line: string, pattern: RegExp): string | undefined =>
  line.match(pattern)?.[1]

export function parseArmoryLog(text: string): ArmoryLogEvent[] {
  const events: ArmoryLogEvent[] = []

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue

    if (line.includes('[armory-apply]')) {
      const team = field(line, /team=(\w+)/)
      if (!team) continue
      events.push({
        kind: 'paint',
        team,
        definition: number(field(line, /\bdef=(\d+)/)),
        paintKit: number(field(line, /paintKit=(\d+)/)),
        source: line.includes('saved') ? 'saved-selection' : 'native-loadout',
      })
      continue
    }

    const restoring = line.match(/\[native-equipment\] restoring (\d+) assignments for profile (\S+)/)
    if (restoring) {
      events.push({
        kind: 'restore-start',
        assignments: number(restoring[1]),
        profileId: restoring[2],
      })
      continue
    }

    if (line.includes('[native-equipment] restore complete')) {
      events.push({
        kind: 'restore-complete',
        equipped: number(field(line, /equipped=(\d+)/)),
        skipped: number(field(line, /skipped=(\d+)/)),
      })
      continue
    }

    if (line.includes('[native-equipment] restore timed out')) {
      events.push({
        kind: 'restore-timeout',
        equipped: number(field(line, /equipped=(\d+)/)),
        failed: number(field(line, /failed=(\d+)/)),
      })
      continue
    }

    const givenUp = line.match(/\[attach\] item ([0-9A-Fa-f]+) still missing its attachments/)
    if (givenUp) {
      events.push({ kind: 'readback-given-up', itemId: givenUp[1].toUpperCase() })
      continue
    }

    const miss = line.match(/\[attach\] item ([0-9A-Fa-f]+) did not read back its saved attachments/)
    if (miss) {
      events.push({ kind: 'readback-miss', itemId: miss[1].toUpperCase() })
      continue
    }

    if (line.includes('[reconcile]')) {
      events.push({ kind: 'drift' })
      continue
    }

    if (line.includes('[session-digest]')) {
      events.push({
        kind: 'digest',
        slots: number(field(line, /slots=(\d+)/)),
        painted: number(field(line, /painted=(\d+)/)),
        drift: number(field(line, /drift=(\d+)/)),
      })
    }
  }

  return events
}

export function analyzeArmorySession(events: ArmoryLogEvent[]): ArmorySessionSummary {
  const summary: ArmorySessionSummary = {
    paints: 0,
    restoreStarts: 0,
    restoreCompletions: 0,
    restoreTimeouts: 0,
    readbackMisses: 0,
    readbackGivenUp: 0,
    drifts: 0,
    digest: null,
    wedged: false,
    reasons: [],
  }

  let gaveUp = false

  for (const event of events) {
    switch (event.kind) {
      case 'paint':
        summary.paints += 1
        break
      case 'restore-start':
        summary.restoreStarts += 1
        break
      case 'restore-complete':
        summary.restoreCompletions += 1
        gaveUp = false
        break
      case 'restore-timeout':
        summary.restoreTimeouts += 1
        // A restore that never completes leaves the saved map blocked until a
        // native selection changes, so every later slot keeps its real skin.
        gaveUp = true
        break
      case 'readback-miss':
        summary.readbackMisses += 1
        break
      case 'readback-given-up':
        summary.readbackGivenUp += 1
        break
      case 'drift':
        summary.drifts += 1
        break
      case 'digest':
        summary.digest = { slots: event.slots, painted: event.painted, drift: event.drift }
        break
    }
  }

  summary.wedged = gaveUp

  if (summary.wedged) {
    summary.reasons.push('a restore timed out and never completed: later slots keep their real skins')
  }

  if (summary.digest && summary.digest.slots > 0 && summary.digest.painted < summary.digest.slots) {
    summary.reasons.push(
      `${summary.digest.slots - summary.digest.painted} of ${summary.digest.slots} slots were not painting at the last digest`,
    )
  }

  if (summary.readbackGivenUp > 0) {
    summary.reasons.push(`${summary.readbackGivenUp} item(s) never read their stickers back, even after retries`)
  }

  return summary
}
