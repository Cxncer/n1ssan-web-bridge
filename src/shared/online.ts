// n1ssan web / online players client
// Reads the Bridge's /online/players view, which comes from the native Online
// module's status document.

const BRIDGE_URL = 'http://127.0.0.1:3210'

export type OnlinePlayer = {
  steamId: string
  name: string
  answered: boolean
  skins: number
  knife: boolean
  gloves: boolean
  agent: boolean
  secondsAgo: number
}

export type OnlineStatus = {
  protocol: number
  generatedAt: string
  processId: number
  enabled: boolean
  status: string
  peers: OnlinePlayer[]
}

export async function fetchOnlineStatus(fetcher: typeof fetch = fetch): Promise<OnlineStatus | null> {
  try {
    const response = await fetcher(`${BRIDGE_URL}/online/players`, { cache: 'no-store' })
    if (!response.ok) return null
    const payload = (await response.json()) as { data?: OnlineStatus | null }
    return payload.data ?? null
  } catch {
    return null
  }
}
