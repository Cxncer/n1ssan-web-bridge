// n1ssan web / diagnostics client
// Reads the Bridge's consolidated diagnostics document (see bridge/diagnostics.ts).
// The codes and conditions mirror failure-taxonomy.md at the project root so the
// UI never invents its own failure vocabulary.

const BRIDGE_URL = 'http://127.0.0.1:3210'

export type DiagnosticCondition = 'READY' | 'DEGRADED' | 'STALE' | 'FAILED' | 'UNKNOWN'

export type DiagnosticSource = {
  id: string
  label: string
  condition: DiagnosticCondition
  code: string
  message: string
  action: string
  updatedAt: string | null
}

export type ArmorySlotStatus = {
  team: string
  slot: string
  definition: number
  state: string
  changes: number
  detail: string
}

export type ArmoryOffsetsReport = {
  checked: number
  applied: number
  unresolved: number
  coreTrusted: boolean
  spawnTime: boolean
}

export type ArmoryStatusDocument = {
  protocol: number
  generatedAt: string
  processId: number
  buildId: string
  slots: ArmorySlotStatus[]
  counters: {
    restores: number
    restoreTimeouts: number
    attachReadbackFailures: number
    skippedEntities: number
    // Slots that lost their Armory item mid-match and were re-applied.
    drift: number
  }
  offsets?: ArmoryOffsetsReport | null
}

export type DiagnosticsDocument = {
  protocol: number
  generatedAt: string
  condition: DiagnosticCondition
  sources: DiagnosticSource[]
  // Present when the DLL published status/armory-<pid>.json for this session.
  armory?: ArmoryStatusDocument | null
}

export function isDiagnosticsDocument(value: unknown): value is DiagnosticsDocument {
  if (!value || typeof value !== 'object') return false
  const document = value as Partial<DiagnosticsDocument>
  return typeof document.protocol === 'number' && Array.isArray(document.sources)
}

export async function fetchDiagnostics(fetcher: typeof fetch = fetch): Promise<DiagnosticsDocument | null> {
  try {
    const response = await fetcher(`${BRIDGE_URL}/diagnostics`, { cache: 'no-store' })
    if (!response.ok) return null
    const payload: unknown = await response.json()
    return isDiagnosticsDocument(payload) ? payload : null
  } catch {
    return null
  }
}

export function conditionTone(condition: DiagnosticCondition): string {
  return condition.toLowerCase()
}

// Armory API failures use the shared taxonomy too (failure-taxonomy.md). A code
// from the Bridge wins; otherwise the HTTP status decides the classification.
export type ArmoryFailureCode =
  | 'E_ARMORY_UNAVAILABLE'
  | 'E_ARMORY_CONFLICT'
  | 'E_ARMORY_VALIDATION'
  | 'E_ARMORY_REJECTED'

// Diagnostics panel actions. The Bridge runs the injector, restarts itself, or
// restarts CS2 and injects again; it answers with a plain message.
async function postControl(path: string, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(`${BRIDGE_URL}${path}`, { method: 'POST' })
  let body: { ok?: boolean; message?: string; error?: string } = {}
  try {
    body = (await response.json()) as typeof body
  } catch {
    // A Bridge restart may close the connection before a body arrives.
  }
  if (!response.ok || body.ok === false) {
    throw new Error(body.error ?? `Control action failed (HTTP ${response.status})`)
  }
  return body.message ?? 'Done.'
}

export const reinjectRuntime = (fetcher: typeof fetch = fetch) => postControl('/control/reinject', fetcher)
export const restartBridge = (fetcher: typeof fetch = fetch) => postControl('/control/restart-bridge', fetcher)
export const restartGame = (fetcher: typeof fetch = fetch) => postControl('/control/restart-game', fetcher)

export function armoryFailureCode(status: number, reported: string | null): string {
  if (reported) return reported
  if (status === 409) return 'E_ARMORY_CONFLICT'
  if (status === 400 || status === 422) return 'E_ARMORY_VALIDATION'
  if (status === 404) return 'E_ARMORY_REJECTED'
  if (status === 0 || status >= 500) return 'E_ARMORY_UNAVAILABLE'
  return 'E_ARMORY_REJECTED'
}
