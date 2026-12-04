import {
  validateArmoryDocument,
  type ArmoryDocument,
} from './contracts.ts'
import { armoryFailureCode } from '../shared/diagnostics.ts'

export const ARMORY_BRIDGE_URL = 'http://127.0.0.1:3210'

export class ArmoryBridgeError extends Error {
  readonly status: number
  readonly code: string | null
  readonly details: string[]

  constructor(message: string, status: number, code: string | null = null, details: string[] = []) {
    super(message)
    this.name = 'ArmoryBridgeError'
    this.status = status
    this.code = code
    this.details = details
  }
}

type JsonRecord = Record<string, unknown>
type ArmoryFetcher = typeof fetch

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new ArmoryBridgeError(
      'The n1ssan Bridge returned an unreadable response.',
      response.status,
    )
  }
}

function responseError(payload: unknown, status: number): ArmoryBridgeError {
  const error = isRecord(payload) && isRecord(payload.error) ? payload.error : {}
  const message = typeof error.message === 'string'
    ? error.message
    : `Armory request failed (HTTP ${status}).`
  const reportedCode = typeof error.code === 'string' ? error.code : null
  // Every Armory failure carries a shared taxonomy code, not just an HTTP status.
  const code = armoryFailureCode(status, reportedCode)
  const details = Array.isArray(error.details)
    ? error.details.filter((detail): detail is string => typeof detail === 'string')
    : []
  return new ArmoryBridgeError(message, status, code, details)
}

function extractDocument(payload: unknown, status: number): ArmoryDocument {
  if (!isRecord(payload) || !isRecord(payload.data)) {
    throw new ArmoryBridgeError('The n1ssan Bridge returned an invalid Armory response.', status)
  }

  const errors = validateArmoryDocument(payload.data)
  if (errors.length > 0) {
    throw new ArmoryBridgeError(
      `The n1ssan Bridge returned an invalid Armory document: ${errors.join('; ')}`,
      status,
      'INVALID_RESPONSE',
      errors,
    )
  }

  return payload.data as unknown as ArmoryDocument
}

export async function readArmoryDocument(
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryDocument> {
  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory`)
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge. Make sure DOMINATE has started it.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)
  return extractDocument(payload, response.status)
}

export async function writeArmoryDocument(
  document: ArmoryDocument,
  expectedRevision: number,
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryDocument> {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new ArmoryBridgeError('Armory expectedRevision must be a non-negative safe integer.', 0)
  }
  if (document.revision !== expectedRevision) {
    throw new ArmoryBridgeError('Armory document revision does not match expectedRevision.', 0)
  }

  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision, data: document }),
    })
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge while saving Armory.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)
  return extractDocument(payload, response.status)
}

export type ArmoryHistoryEntry = {
  revision: number
  savedAt: string
  itemCount: number
}

export async function readArmoryHistory(
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryHistoryEntry[]> {
  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory/history`)
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge while reading Armory history.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)
  const data = (payload as { data?: unknown }).data
  return Array.isArray(data) ? (data as ArmoryHistoryEntry[]) : []
}

export async function revertArmoryDocument(
  revision: number,
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryDocument> {
  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory/revert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision }),
    })
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge while restoring Armory.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)
  return extractDocument(payload, response.status)
}

export type ArmoryApplyResult = {
  mode: 'armory'
  runtime: {
    written: boolean
    itemCount: number
    skipped: number
    path: string
    reason: string
  }
}

export type ArmoryStorageContents = {
  units: { instanceId: string; itemInstanceIds: string[] }[]
}

/** What each Storage Unit holds, as the native runtime recorded it. */
export async function readArmoryStorage(
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryStorageContents> {
  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory/storage`)
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge while reading the Storage Units.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)
  const data = isRecord(payload) && isRecord(payload.data) ? payload.data : null
  const units = data && Array.isArray(data.units) ? data.units : []

  return {
    units: units.flatMap(unit => {
      if (!isRecord(unit) || typeof unit.instanceId !== 'string') return []
      const itemInstanceIds = Array.isArray(unit.itemInstanceIds)
        ? unit.itemInstanceIds.filter((id): id is string => typeof id === 'string')
        : []
      return [{ instanceId: unit.instanceId, itemInstanceIds }]
    }),
  }
}

export async function applyArmoryToGame(
  fetcher: ArmoryFetcher = fetch,
): Promise<ArmoryApplyResult> {
  let response: Response
  try {
    response = await fetcher(`${ARMORY_BRIDGE_URL}/armory/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
  } catch {
    throw new ArmoryBridgeError(
      'Could not connect to the n1ssan Bridge while applying Armory.',
      0,
      'CONNECTION_FAILED',
    )
  }

  const payload = await readJson(response)
  if (!response.ok) throw responseError(payload, response.status)

  if (!isRecord(payload) || payload.mode !== 'armory' || !isRecord(payload.runtime)) {
    throw new ArmoryBridgeError(
      'The n1ssan Bridge returned an invalid Armory apply response.',
      response.status,
      'INVALID_RESPONSE',
    )
  }

  return payload as unknown as ArmoryApplyResult
}
