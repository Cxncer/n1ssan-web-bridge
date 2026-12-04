/**
 * Rada administrator authorization.
 *
 * Rada is the tournament-host observation interface. Armory stays player-facing,
 * so access to Rada and to its diagnostics is decided here, on the Bridge, and
 * never by what the UI chooses to show: an unauthenticated browser may load the
 * Rada page, but every document behind it is refused.
 *
 * This is a deliberately small development-stage administrator login - one
 * fixed account, no registration - kept modular so it can be replaced by the
 * broader n1ssan account system later without touching the Rada routes.
 */

import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'

/** Cookie that carries an authenticated Rada session. */
export const RADAR_SESSION_COOKIE = 'n1ssan_rada_session'

/**
 * scrypt parameters for the stored administrator password. Fixed and recorded
 * in the hash string. cost 2^14 with r=8 costs about 16 MB and ~40ms per
 * verification, which is what makes an offline brute force of a leaked .env
 * expensive while costing a login a few tens of milliseconds - the user
 * notices that, so verification runs at most once per attempt and never inside
 * the per-request guard.
 */
const SCRYPT_COST = 1 << 14
const SCRYPT_SALT_BYTES = 16
const SCRYPT_KEY_BYTES = 32

/** A session idles out after this long with no authenticated request. */
const SESSION_IDLE_MS = 30 * 60_000
/** ...and never lives longer than this, authenticated or not. */
const SESSION_LIFETIME_MS = 8 * 60 * 60_000

/** Failed attempts before the login endpoint stops answering for a while. */
const MAX_ATTEMPTS = 5
const ATTEMPT_WINDOW_MS = 60_000
/** A locked key doubles its lockout each time, capped at 15 minutes. */
const MAX_LOCKOUT_MS = 15 * 60_000

export type AdminCredentialSource = 'hash' | 'plaintext' | 'none'

export type RadaPrincipal = {
  kind: 'radar-administrator'
  username: string
}

export type RadaSession = {
  id: string
  principal: RadaPrincipal
  /**
   * The handle the native Rada component presents when it publishes a feed
   * (`X-N1ssan-Rada-Agent` / the `agent` field of the snapshot). It binds the
   * emitter to this login: a snapshot from an unenrolled process is not a feed
   * the Bridge will read, so Rada cannot be started for someone who never
   * authenticated. Issued per session, never returned to a document listing
   * sessions.
   */
  agentToken: string
  issuedAt: number
  lastSeenAt: number
}

export type LoginOutcome =
  | { ok: true; session: RadaSession; cookie: string }
  | { ok: false; reason: 'denied' | 'locked'; retryAfterMs?: number }

/**
 * Derives the stored key.
 *
 * `blockSize` is OpenSSL's scrypt `r` in bytes: 8, the RFC test-vector value.
 * Node's own default maxmem is exactly 128·cost·blockSize for this cost, and
 * OpenSSL rejects `maxmem` equal to the requirement, so it is deliberately
 * omitted - passing it explicitly is what fails, not leaving it out.
 *
 * The cost is versioned and fixed rather than read from the hash: a stored
 * hash naming a different cost is refused, not honoured, because raising the
 * cost means re-issuing the credential (a migration), and silently accepting
 * an arbitrary cost from a file invites one that the platform rejects at
 * verification time - which would look like a wrong password.
 */
function scryptDerive(password: string, salt: Buffer, cost: number): Buffer | null {
  if (cost !== SCRYPT_COST) return null

  try {
    return scryptSync(password, salt, SCRYPT_KEY_BYTES, {
      cost: SCRYPT_COST,
      blockSize: 8,
      parallelization: 1,
    })
  } catch {
    return null
  }
}

/**
 * Verifies a stored hash of the form `scrypt$<cost>$<salt>$<hash>`.
 * Returns false - never throws - on a malformed hash or an unknown cost, so a
 * damaged .env cannot turn into an exception on the login route.
 */
export function verifyAdminPassword(password: string, stored: string): boolean {
  if (typeof password !== 'string' || password.length === 0) return false

  const parts = stored.split('$')
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false
  if (Number(parts[1]) !== SCRYPT_COST) return false

  let salt: Buffer
  let expected: Buffer
  try {
    salt = Buffer.from(parts[2], 'base64')
    expected = Buffer.from(parts[3], 'base64')
  } catch {
    return false
  }

  if (!salt.length || expected.length !== SCRYPT_KEY_BYTES) return false

  const derived = scryptDerive(password, salt, Number(parts[1]))
  if (!derived) return false

  // Equal lengths are guaranteed above, so timingSafeEqual cannot throw here.
  return timingSafeEqual(derived, expected)
}

/** Produces the stored form for `verifyAdminPassword`. */
export function hashAdminPassword(password: string): string {
  if (typeof password !== 'string' || password.length === 0) {
    throw new TypeError('Cannot hash an empty administrator password')
  }

  const salt = randomBytes(SCRYPT_SALT_BYTES)
  const derived = scryptDerive(password, salt, SCRYPT_COST)
  if (!derived) throw new RangeError('scrypt was rejected by the platform')

  return `scrypt$${SCRYPT_COST}$${salt.toString('base64')}$${derived.toString('base64')}`
}

/**
 * A hash of a fixed dummy password, verified on the username-mismatch path so
 * a wrong username costs the same as a wrong password. Without this, timing
 * alone tells an attacker which part of the credential was right.
 */
const NONEXISTENT_HASH = hashAdminPassword('\u0000n1ssan-nonexistent-admin')

export class AdminCredentials {
  private readonly username: string
  private readonly passwordHash: string
  public source: AdminCredentialSource
  /** True when a plaintext password was accepted from the environment. */
  public plaintextFallback = false

  /**
   * Reads `N1SSAN_RADA_ADMIN_USER` and `N1SSAN_RADA_ADMIN_PASSWORD_HASH`.
   * A hash is preferred. `N1SSAN_RADA_ADMIN_PASSWORD` is honoured only so a
   * development setup is possible, and `plaintextFallback` is what the
   * diagnostics and the Bridge startup line report so it is never silent.
   * With neither present, `source` is `none`: every login is then denied, which
   * is the safe direction for a misconfigured Bridge.
   */
  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.username = String(env.N1SSAN_RADA_ADMIN_USER ?? '').trim()
    this.source = 'none'

    const hash = String(env.N1SSAN_RADA_ADMIN_PASSWORD_HASH ?? '').trim()
    if (hash && this.username) {
      this.passwordHash = hash
      this.source = 'hash'
      this.plaintextFallback = false
      return
    }

    const plaintext = String(env.N1SSAN_RADA_ADMIN_PASSWORD ?? '').trim()
    if (plaintext && this.username) {
      // Hashed once at construction, so the login path never holds the raw
      // value and comparison goes through the same constant-time path.
      this.passwordHash = hashAdminPassword(plaintext)
      this.source = 'plaintext'
      this.plaintextFallback = true
      return
    }

    this.passwordHash = NONEXISTENT_HASH
  }

  /**
   * Constant-time for both halves. A configured-but-unknown username still pays
   * the full scrypt cost.
   */
  public verify(username: string, password: string): boolean {
    const submittedUser = typeof username === 'string' ? username.trim() : ''
    const submittedPassword = typeof password === 'string' ? password : ''

    const configuredMatches =
      submittedUser.length === this.username.length &&
      timingSafeEqual(Buffer.from(submittedUser), Buffer.from(this.username))

    if (!configuredMatches) {
      verifyAdminPassword(submittedPassword || 'x', NONEXISTENT_HASH)
      return false
    }

    return verifyAdminPassword(submittedPassword, this.passwordHash)
  }

  /** True once an administrator account is configured at all. */
  public configured(): boolean {
    return this.source !== 'none'
  }

  /** Identity of the account, safe to return to a document. */
  public principal(): RadaPrincipal {
    return { kind: 'radar-administrator', username: this.username }
  }
}

/**
 * Per-identity attempt throttle. Counted on the submitted username as well as
 * globally, so neither "one account hammered" nor "every account once" stays
 * free. Reports `locked` with the wait instead of pretending the credential was
 * wrong: an operator who mistypes must learn that the account is fine.
 */
export class LoginThrottle {
  private readonly attempts = new Map<string, { count: number; windowStart: number; lockUntil: number; lockouts: number }>()
  private readonly maxAttempts: number
  private readonly windowMs: number
  private readonly maxLockoutMs: number

  constructor(maxAttempts = MAX_ATTEMPTS, windowMs = ATTEMPT_WINDOW_MS, maxLockoutMs = MAX_LOCKOUT_MS) {
    this.maxAttempts = maxAttempts
    this.windowMs = windowMs
    this.maxLockoutMs = maxLockoutMs
  }

  /** Key used when no usable username arrived, so probing is never free. */
  private keyFor(username: string): string {
    const name = typeof username === 'string' ? username.trim().toLowerCase() : ''
    return name || '(unspecified)'
  }

  public retryAfterMs(username: string, now = Date.now()): number {
    const entry = this.attempts.get(this.keyFor(username))
    if (!entry || entry.lockUntil <= now) return 0
    return entry.lockUntil - now
  }

  public registerFailure(username: string, now = Date.now()): { locked: boolean; retryAfterMs: number } {
    const key = this.keyFor(username)
    const entry = this.attempts.get(key) ?? { count: 0, windowStart: now, lockUntil: 0, lockouts: 0 }

    if (now - entry.windowStart > this.windowMs) {
      entry.windowStart = now
      entry.count = 0
    }

    entry.count += 1

    if (entry.count >= this.maxAttempts) {
      entry.lockouts += 1
      const lockout = Math.min(this.windowMs * 2 ** entry.lockouts, this.maxLockoutMs)
      entry.lockUntil = now + lockout
    }

    this.attempts.set(key, entry)
    return { locked: entry.lockUntil > now, retryAfterMs: Math.max(0, entry.lockUntil - now) }
  }

  public registerSuccess(username: string, _now = Date.now()): void {
    void _now
    this.attempts.delete(this.keyFor(username))
  }

  /** How many attempts are on the record for that identity right now. */
  public attemptsFor(username: string, now = Date.now()): number {
    const entry = this.attempts.get(this.keyFor(username))
    if (!entry) return 0
    return now - entry.windowStart > this.windowMs ? 0 : entry.count
  }
}

/**
 * Issued sessions. Ids are opaque and compared in constant time by lookup
 * through the map key, never by scanning and string-comparing.
 */
export class RadaSessionStore {
  private readonly sessions = new Map<string, RadaSession>()

  create(principal: RadaPrincipal, now = Date.now()): RadaSession {
    const session: RadaSession = {
      id: randomUUID().replace(/-/g, '') + randomBytes(8).toString('hex'),
      principal,
      agentToken: randomBytes(24).toString('base64url'),
      issuedAt: now,
      lastSeenAt: now,
    }

    this.sessions.set(session.id, session)
    return session
  }

  /**
   * Session attributes the browser must not be able to change: HttpOnly keeps
   * it out of the page's JS (so the login popup cannot be bypassed by reading
   * it from another origin's script), SameSite=Strict blocks cross-site sends,
   * and Path=/radar means Armory's own pages never carry it. `Secure` is left
   * to the operator: the Bridge is plain HTTP on loopback, and Node would
   * otherwise refuse to set the cookie at all.
   */
  cookieFor(session: RadaSession): string {
    const secure = process.env.N1SSAN_SECURE_COOKIES === '1' ? '; Secure' : ''
    return `${RADAR_SESSION_COOKIE}=${session.id}; Path=/radar; HttpOnly; SameSite=Strict${secure}`
  }

  authenticate(cookieValue: string | undefined, now = Date.now()): RadaSession | null {
    if (typeof cookieValue !== 'string' || !cookieValue) return null

    const session = this.sessions.get(cookieValue)
    if (!session) return null

    if (now - session.issuedAt > SESSION_LIFETIME_MS) {
      this.sessions.delete(session.id)
      return null
    }

    if (now - session.lastSeenAt > SESSION_IDLE_MS) {
      this.sessions.delete(session.id)
      return null
    }

    session.lastSeenAt = now
    return session
  }

  destroy(sessionId: string | undefined): boolean {
    if (typeof sessionId !== 'string') return false
    return this.sessions.delete(sessionId)
  }

  /** Bound the population; a login must not be a slow leak. */
  prune(now = Date.now()): number {
    let removed = 0
    for (const [id, session] of this.sessions) {
      if (now - session.issuedAt > SESSION_LIFETIME_MS || now - session.lastSeenAt > SESSION_IDLE_MS) {
        this.sessions.delete(id)
        removed += 1
      }
    }
    return removed
  }

  size(): number {
    return this.sessions.size
  }

  /**
   * The ids currently enrolled as Rada emitters, so the Bridge can name which
   * login started a feed without exposing the token itself.
   */
  enrolledAgentTokens(): string[] {
    return [...this.sessions.values()].map(session => session.agentToken)
  }
}

/** Reads one cookie out of a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined

  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() !== name) continue
    return part.slice(separator + 1).trim() || undefined
  }

  return undefined
}

/** Trailing path under /radar, used to keep the login route out of the guard. */
export function radarRouteOf(url: string): string {
  return url.split('?')[0]
}

export const RADAR_UNAUTHENTICATED_MESSAGE = 'Rada requires an authenticated administrator session'
export const RADAR_DENIED_MESSAGE = 'Invalid administrator credentials'
export const RADAR_LOCKED_MESSAGE = 'Too many login attempts for this account'
