// Extra features the web UI switches on. The Bridge owns the saved state and
// writes it to `n1ssan-features.json`, which the native runtime watches, so a
// toggle here reaches the running game without a rebuild.

const BRIDGE_URL = 'http://127.0.0.1:3210'

export type FeatureFlags = {
  autoAcceptMatch: boolean
  fpsCounter: boolean
  online: boolean
}

export const DEFAULT_FEATURES: FeatureFlags = {
  autoAcceptMatch: false,
  fpsCounter: false,
  online: true,
}

function toFlags(value: unknown): FeatureFlags {
  const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    autoAcceptMatch: record.autoAcceptMatch === true,
    fpsCounter: record.fpsCounter === true,
    online: record.online !== false,
  }
}

export async function fetchFeatures(fetcher: typeof fetch = fetch): Promise<FeatureFlags> {
  const response = await fetcher(`${BRIDGE_URL}/features`, { cache: 'no-store' })
  if (!response.ok) return DEFAULT_FEATURES
  const payload: unknown = await response.json()
  const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  return toFlags(record.data ?? payload)
}

export async function saveFeatures(flags: FeatureFlags, fetcher: typeof fetch = fetch): Promise<FeatureFlags> {
  const response = await fetcher(`${BRIDGE_URL}/features`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      autoAcceptMatch: flags.autoAcceptMatch,
      fpsCounter: flags.fpsCounter,
      online: flags.online,
    }),
  })
  if (!response.ok) throw new Error(`Extra features could not be saved (${response.status})`)
  const payload: unknown = await response.json()
  const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
  return toFlags(record.data ?? payload)
}
