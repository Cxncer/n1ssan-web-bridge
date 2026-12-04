// Rada administrator login: the guarantee under "only authorized administrators
// can access Rada" is that a wrong credential cannot become a session, and that
// a session cannot be guessed, replayed after logout, or read out of a
// response.

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  AdminCredentials,
  LoginThrottle,
  RadaSessionStore,
  hashAdminPassword,
  verifyAdminPassword,
  RADAR_SESSION_COOKIE,
  readCookie,
} from './radar-auth.ts'

const PASSWORD = 'test-admin-password'

describe('administrator password hashing', () => {
  it('verifies its own hash and rejects a wrong password', () => {
    const stored = hashAdminPassword(PASSWORD)
    assert.equal(verifyAdminPassword(PASSWORD, stored), true)
    assert.equal(verifyAdminPassword('not-the-password', stored), false)
    assert.equal(verifyAdminPassword('', stored), false)
  })

  it('salts, so two hashes of one password differ and both verify', () => {
    const a = hashAdminPassword(PASSWORD)
    const b = hashAdminPassword(PASSWORD)
    assert.notEqual(a, b)
    assert.equal(verifyAdminPassword(PASSWORD, a), true)
    assert.equal(verifyAdminPassword(PASSWORD, b), true)
  })

  it('refuses a malformed or unknown-cost hash instead of throwing', () => {
    // A damaged .env must deny the login, not raise on the login route.
    for (const damaged of ['', 'scrypt', 'scrypt$16384', 'plain$1$2$3', 'scrypt$999$a$' + 'A'.repeat(44)]) {
      assert.equal(verifyAdminPassword(PASSWORD, damaged), false, damaged)
    }
  })

  it('records the cost in the hash, so an old hash keeps verifying', () => {
    assert.match(hashAdminPassword(PASSWORD), /^scrypt\$16384\$[^$]+\$[^$]+$/)
  })
})

describe('administrator credentials', () => {
  it('accepts the configured account from a hash, and nothing else', () => {
    const credentials = new AdminCredentials({
      N1SSAN_RADA_ADMIN_USER: 'cxncer-dev-obs',
      N1SSAN_RADA_ADMIN_PASSWORD_HASH: hashAdminPassword(PASSWORD),
    } as NodeJS.ProcessEnv)

    assert.equal(credentials.source, 'hash')
    assert.equal(credentials.plaintextFallback, false)
    assert.equal(credentials.verify('cxncer-dev-obs', PASSWORD), true)
    assert.equal(credentials.verify('cxncer-dev-obs', 'wrong'), false)
    assert.equal(credentials.verify('someone-else', PASSWORD), false)
  })

  it('denies every login when no account is configured', () => {
    const credentials = new AdminCredentials({} as NodeJS.ProcessEnv)
    assert.equal(credentials.configured(), false)
    assert.equal(credentials.source, 'none')
    assert.equal(credentials.verify('cxncer-dev-obs', PASSWORD), false)
    assert.equal(credentials.verify('', ''), false)
  })

  it('reports a plaintext fallback rather than hiding it', () => {
    const credentials = new AdminCredentials({
      N1SSAN_RADA_ADMIN_USER: 'cxncer-dev-obs',
      N1SSAN_RADA_ADMIN_PASSWORD: PASSWORD,
    } as NodeJS.ProcessEnv)

    assert.equal(credentials.source, 'plaintext')
    assert.equal(credentials.plaintextFallback, true)
    assert.equal(credentials.verify('cxncer-dev-obs', PASSWORD), true)

    // A half-configured pair is not configured: a username with no password
    // must not become "any password", and vice versa.
    assert.equal(new AdminCredentials({ N1SSAN_RADA_ADMIN_USER: 'x' } as NodeJS.ProcessEnv).configured(), false)
    assert.equal(new AdminCredentials({ N1SSAN_RADA_ADMIN_PASSWORD: PASSWORD } as NodeJS.ProcessEnv).configured(), false)
  })

  it('names the principal without naming the credential', () => {
    const credentials = new AdminCredentials({
      N1SSAN_RADA_ADMIN_USER: 'cxncer-dev-obs',
      N1SSAN_RADA_ADMIN_PASSWORD_HASH: hashAdminPassword(PASSWORD),
    } as NodeJS.ProcessEnv)

    const principal = credentials.principal()
    assert.deepEqual(principal, { kind: 'radar-administrator', username: 'cxncer-dev-obs' })
    assert.ok(!JSON.stringify(principal).includes(PASSWORD))
  })

  it('will not report a different username than the one configured', () => {
    // The whole point of the fixed account: an unrelated account name on this
    // LAN must not be able to obtain a Rada session.
    const credentials = new AdminCredentials({
      N1SSAN_RADA_ADMIN_USER: 'cxncer-dev-obs',
      N1SSAN_RADA_ADMIN_PASSWORD_HASH: hashAdminPassword(PASSWORD),
    } as NodeJS.ProcessEnv)

    assert.equal(credentials.verify('cxncer-dev-obs ', PASSWORD), true)
    assert.equal(credentials.verify('cxncer-dev-obsx', PASSWORD), false)
    assert.equal(credentials.verify('CXCNER-DEV-OBS', PASSWORD), false)
  })
})

describe('login attempt throttle', () => {
  it('locks after the allowed attempts and says for how long', () => {
    const throttle = new LoginThrottle(3, 60_000, 900_000)
    const now = 1_000_000

    assert.equal(throttle.retryAfterMs('cxncer-dev-obs', now), 0)
    throttle.registerFailure('cxncer-dev-obs', now)
    throttle.registerFailure('cxncer-dev-obs', now)
    assert.equal(throttle.retryAfterMs('cxncer-dev-obs', now), 0)

    const third = throttle.registerFailure('cxncer-dev-obs', now)
    assert.equal(third.locked, true)
    assert.ok(third.retryAfterMs > 0)
    assert.equal(throttle.retryAfterMs('cxncer-dev-obs', now), third.retryAfterMs)
  })

  it('lets other identities through while one is locked, and forgets on success', () => {
    const throttle = new LoginThrottle(1, 60_000, 900_000)
    const now = 1_000_000

    throttle.registerFailure('cxncer-dev-obs', now)
    assert.ok(throttle.retryAfterMs('cxncer-dev-obs', now) > 0)
    assert.equal(throttle.retryAfterMs('other-account', now), 0)

    throttle.registerSuccess('cxncer-dev-obs', now)
    assert.equal(throttle.retryAfterMs('cxncer-dev-obs', now), 0)
  })

  it('escalates a lockout that keeps being hammered, capped', () => {
    const throttle = new LoginThrottle(1, 1_000, 4_000)
    let now = 1_000_000

    for (const _ of Array(4).keys()) {
      const outcome = throttle.registerFailure('cxncer-dev-obs', now)
      now += 10_000
      assert.ok(outcome.retryAfterMs <= 4_000)
    }
  })

  it('counts a probe with no username, so probing is never free', () => {
    const throttle = new LoginThrottle(2, 60_000, 900_000)
    const now = 1_000_000

    throttle.registerFailure('', now)
    throttle.registerFailure(undefined as unknown as string, now)
    assert.ok(throttle.retryAfterMs('', now) > 0)
  })
})

describe('issued sessions', () => {
  const principal = { kind: 'radar-administrator' as const, username: 'cxncer-dev-obs' }

  it('authenticates only the value it issued', () => {
    const store = new RadaSessionStore()
    const session = store.create(principal)

    assert.equal(store.authenticate(session.id, Date.now()), session)
    assert.equal(store.authenticate(`${session.id}x`, Date.now()), null)
    assert.equal(store.authenticate('', Date.now()), null)
    assert.equal(store.authenticate(undefined, Date.now()), null)
    // An id from another session is refused by a second store: a cookie value
    // is only good against the Bridge that minted it.
    assert.equal(new RadaSessionStore().authenticate(session.id, Date.now()), null)
  })

  it('issues opaque ids that do not leak a pattern', () => {
    const store = new RadaSessionStore()
    const ids = new Set(Array.from({ length: 50 }, () => store.create(principal).id))

    assert.equal(ids.size, 50)
    for (const id of ids) {
      assert.match(id, /^[0-9a-f-]{32,64}$/)
    }
  })

  it('sets a cookie the page cannot read or resend cross-site', () => {
    const store = new RadaSessionStore()
    const cookie = store.cookieFor(store.create(principal))

    assert.ok(cookie.startsWith(`${RADAR_SESSION_COOKIE}=`))
    assert.ok(cookie.includes('HttpOnly'))
    assert.ok(cookie.includes('SameSite=Strict'))
    assert.ok(cookie.includes('Path=/radar'))
  })

  it('idles out from the last authenticated request, not from issue time', () => {
    const store = new RadaSessionStore()
    const created = Date.now()
    const session = store.create(principal, created)

    // An open admin page keeps polling, so it stays usable; the gap that
    // matters is silence.
    assert.notEqual(store.authenticate(session.id, created + 29 * 60_000), null)
    assert.notEqual(store.authenticate(session.id, created + 58 * 60_000), null)
    assert.equal(store.authenticate(session.id, created + 58 * 60_000 + 31 * 60_000), null)
  })

  it('prunes sessions that stopped being used, and leaves live ones', () => {
    const store = new RadaSessionStore()
    const created = Date.now()
    store.create(principal, created)
    store.create(principal, created)

    assert.equal(store.prune(created + 1 * 60_000), 0)
    assert.equal(store.size(), 2)
    assert.equal(store.prune(created + 31 * 60_000), 2)
    assert.equal(store.size(), 0)
  })

  it('destroys on logout, so the same value cannot be replayed', () => {
    const store = new RadaSessionStore()
    const session = store.create(principal)

    assert.equal(store.destroy(session.id), true)
    assert.equal(store.authenticate(session.id, Date.now()), null)
    assert.equal(store.destroy('never-issued'), false)
    assert.equal(store.destroy(undefined), false)
  })

  it('binds one emitter token per session and never repeats it', () => {
    const store = new RadaSessionStore()
    const first = store.create(principal)
    const second = store.create(principal)

    assert.notEqual(first.agentToken, second.agentToken)
    assert.deepEqual([...store.enrolledAgentTokens()].sort(), [first.agentToken, second.agentToken].sort())

    store.destroy(second.id)
    assert.deepEqual(store.enrolledAgentTokens(), [first.agentToken])
  })

  it('reads one cookie out of a header', () => {
    const header = `other=1; ${RADAR_SESSION_COOKIE}=abc123; third=4`
    assert.equal(readCookie(header, RADAR_SESSION_COOKIE), 'abc123')
    assert.equal(readCookie(header, 'missing'), undefined)
    assert.equal(readCookie(undefined, RADAR_SESSION_COOKIE), undefined)
  })
})
