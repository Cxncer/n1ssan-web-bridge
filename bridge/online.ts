// n1ssan Bridge / online players
// Reads the document the native Online module writes every half second
// (status\online-<pid>.json): the players in the current match and who of them
// runs n1ssan. The Armory page shows this list under Extra Features.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { statusDirectories } from './diagnostics.ts'

export type OnlinePeer = {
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
  peers: OnlinePeer[]
}

function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : 0
}

export function parseOnlineStatus(raw: string): OnlineStatus | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }

  if (!parsed || typeof parsed !== 'object') return null
  const document = parsed as Record<string, unknown>
  if (readCount(document.protocol) !== 1) return null
  if (!Array.isArray(document.peers)) return null

  const peers: OnlinePeer[] = []
  for (const entry of document.peers) {
    if (!entry || typeof entry !== 'object') continue
    const peer = entry as Record<string, unknown>
    const steamId = typeof peer.steamId === 'string' ? peer.steamId : ''
    if (!steamId) continue
    peers.push({
      steamId,
      name: typeof peer.name === 'string' ? peer.name : '',
      answered: peer.answered === true,
      skins: Math.max(0, readCount(peer.skins)),
      knife: peer.knife === true,
      gloves: peer.gloves === true,
      agent: peer.agent === true,
      secondsAgo: readCount(peer.secondsAgo),
    })
  }

  return {
    protocol: 1,
    generatedAt: typeof document.generatedAt === 'string'
      ? document.generatedAt
      : new Date(0).toISOString(),
    processId: readCount(document.processId),
    enabled: document.enabled !== false,
    status: typeof document.status === 'string' ? document.status : '',
    peers,
  }
}

// Newest document wins. A file from a closed match is old by its timestamp;
// the UI shows it as the last seen list.
export function readOnlineStatus(directories: string[] = statusDirectories()): OnlineStatus | null {
  let newest: { document: OnlineStatus; mtime: number } | null = null

  for (const directory of directories) {
    let entries: string[]
    try {
      entries = readdirSync(directory).filter(name => /^online-\d+\.json$/.test(name))
    } catch {
      continue
    }

    for (const entry of entries) {
      const file = path.join(directory, entry)
      try {
        const mtime = statSync(file).mtimeMs
        if (newest && mtime <= newest.mtime) continue
        const document = parseOnlineStatus(readFileSync(file, 'utf8'))
        if (document) newest = { document, mtime }
      } catch {
        // A file being replaced mid-read is not an error.
      }
    }
  }

  return newest?.document ?? null
}
