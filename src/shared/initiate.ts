// Pressing Initiate is what dismisses the in-game loading pill: the Bridge
// records it in `n1ssan-armory-initiate.json`, which the native overlay watches.
// Best effort, like the runtime-mode selection: an offline Bridge only means the
// pill stays up for this session.

const BRIDGE_URL = 'http://127.0.0.1:3210'

export async function markArmoryInitiated(): Promise<void> {
  try {
    await fetch(`${BRIDGE_URL}/armory/initiate`, { method: 'POST' })
  } catch {
    // Bridge offline (or previewing the UI alone); nothing to notify.
  }
}
