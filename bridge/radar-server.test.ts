// Route-level authorization for Rada, against a real Bridge process.
//
// The unit tests in radar-auth.test.ts prove the primitives. This file proves
// the thing that actually matters in the acceptance criteria: that a direct
// request to a Rada route cannot get Rada data, that a valid login is what
// issues access, that logout takes it away, and that Armory's own routes keep
// working for a player who has never authenticated.

import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { hashAdminPassword } from './radar-auth.ts'
import { RADAR_SCHEMA_VERSION } from './radar-feed.ts'

const HOST = '127.0.0.1'
// Distinct from server.test.ts so the two suites can run in parallel.
const PORT = 3213
const BASE_URL = `http://${HOST}:${PORT}`

const ADMIN_USER = 'cxncer-dev-obs'
const ADMIN_PASSWORD = 'test-only-admin-password'

let tempDir: string
let server: ChildProcess | undefined

async function startServer(): Promise<void> {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'n1ssan-radar-server-'))

  server = spawn(
    process.execPath,
    ['--import', 'tsx', 'bridge/server.ts'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        N1SSAN_PORT: String(PORT),
        N1SSAN_TEST_CONFIG_DIR: tempDir,
        // Redirects the status and radar-feed directories into the same temporary
        // root, so this suite can write a feed document without ever touching the
        // real %LOCALAPPDATA%\n1ssan of whoever runs it.
        LOCALAPPDATA: tempDir,
        // The Bridge reads credentials from the environment; NODE_ENV=test
        // keeps it from loading a local .env, so the test controls them fully.
        N1SSAN_RADA_ADMIN_USER: ADMIN_USER,
        N1SSAN_RADA_ADMIN_PASSWORD_HASH: hashAdminPassword(ADMIN_PASSWORD),
      },
      stdio: 'ignore',
    },
  )

  const deadline = Date.now() + 15_000

  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(`Test Bridge exited with code ${server.exitCode}`)
    }

    try {
      const response = await fetch(`${BASE_URL}/health`)
      if (response.ok) return
    } catch {
      // The test server may still be starting.
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  throw new Error('Test Bridge did not become healthy within 15 seconds')
}

async function stopServer(): Promise<void> {
  if (!server || server.exitCode !== null) return
  server.kill()
  await new Promise((resolve) => setTimeout(resolve, 200))
}

async function getJson(pathname: string, cookie?: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${BASE_URL}${pathname}`, {
    headers: cookie ? { Cookie: cookie } : {},
    cache: 'no-store',
  })

  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

async function postJson(pathname: string, payload: unknown, cookie?: string): Promise<{ status: number; body: Record<string, unknown>; cookie?: string }> {
  const response = await fetch(`${BASE_URL}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(payload),
  })

  const setCookie = response.headers.get('set-cookie') ?? undefined
  return { status: response.status, body: (await response.json()) as Record<string, unknown>, cookie: setCookie }
}

function sessionCookieOf(setCookie: string | undefined): string | undefined {
  if (!setCookie) return undefined
  const first = setCookie.split(';')[0]
  return first.trim() || undefined
}

before(async () => { await startServer() })
after(async () => { await stopServer() })

test('a direct request for Rada data is refused, on every Rada route', async () => {
  for (const pathname of ['/radar/state', '/radar/health', '/radar/diagnostics']) {
    const response = await getJson(pathname)
    assert.equal(response.status, 401, pathname)
    assert.equal(response.body.code, 'E_RADA_UNAUTHENTICATED', pathname)
  }

  // A guessed session cookie is not a session.
  const forged = await getJson('/radar/state', 'n1ssan_rada_session=00000000000000000000000000000000')
  assert.equal(forged.status, 401)
})

test('a wrong credential never issues a session', async () => {
  const wrongPassword = await postJson('/radar/login', { username: ADMIN_USER, password: 'not-it' })
  assert.equal(wrongPassword.status, 401)
  assert.equal(wrongPassword.cookie, undefined)
  assert.match(JSON.stringify(wrongPassword.body), /Invalid administrator credentials/)

  // The response must not name the configured account, and must be the same
  // shape for a wrong username: the answer cannot be probed for one half.
  const wrongUser = await postJson('/radar/login', { username: 'someone-else', password: ADMIN_PASSWORD })
  assert.equal(wrongUser.status, 401)
  assert.deepEqual(Object.keys(wrongUser.body).sort(), Object.keys(wrongPassword.body).sort())
})

test('a valid credential issues a session the page cannot read', async () => {
  const login = await postJson('/radar/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
  assert.equal(login.status, 200)
  assert.ok(login.cookie, 'expected a session cookie')

  const attributes = login.cookie.split(';').map(entry => entry.trim())
  assert.ok(attributes.some(entry => entry.startsWith('n1ssan_rada_session=')))
  assert.ok(attributes.includes('HttpOnly'))
  assert.ok(attributes.includes('SameSite=Strict'))
  assert.ok(attributes.includes('Path=/radar'))

  const serialised = JSON.stringify(login.body)
  assert.ok(!serialised.includes(ADMIN_PASSWORD), 'the response must not carry the password')
  assert.ok(!serialised.includes('scrypt$'), 'the response must not carry a hash')
  // The browser needs only the cookie: a session id in the body would be a
  // second copy of the credential for any log that records responses.
  assert.ok(!serialised.includes(login.cookie.split('=')[1]))
})

test('an authenticated session can read Rada, and logout ends it', async () => {
  const login = await postJson('/radar/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
  const cookie = sessionCookieOf(login.cookie)
  assert.ok(cookie)

  const state = await getJson('/radar/state', cookie)
  assert.equal(state.status, 200)
  assert.equal((state.body.health as Record<string, unknown>).state, 'OFF')

  const diagnostics = await getJson('/radar/diagnostics', cookie)
  assert.equal(diagnostics.status, 200)
  assert.equal(diagnostics.body.protocol, 2)
  assert.ok(Array.isArray(diagnostics.body.sources))

  // The enable switch is written only behind the guard: this is the file the
  // native runtime's trigger watches, so it cannot be created by a player.
  const enable = await postJson('/radar/enable', {}, cookie)
  assert.equal(enable.status, 200)
  assert.ok(!JSON.stringify(enable.body).includes('agent'), 'the emitter token stays server-side')

  const switchDocument = JSON.parse(await readFile(path.join(tempDir, 'n1ssan-rada.json'), 'utf8')) as Record<string, unknown>
  assert.equal(switchDocument.enabled, true)
  assert.ok(typeof switchDocument.agent === 'string' && switchDocument.agent.length > 0)

  // Unauthenticated enable must not be able to create that file either.
  await rm(path.join(tempDir, 'n1ssan-rada.json'))
  assert.equal((await postJson('/radar/enable', {})).status, 401)

  const logout = await postJson('/radar/logout', {}, cookie)
  assert.equal(logout.status, 200)
  assert.equal(logout.body.destroyed, true)

  assert.equal((await getJson('/radar/state', cookie)).status, 401, 'the same cookie is spent')
})

test('the throttle refuses to answer after repeated failures', async () => {
  // Five failures in a row for this identity must end in a lock, so the
  // fixed account cannot be hammered for its password over the LAN.
  let lastStatus = 0
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await postJson('/radar/login', { username: 'radar-throttle-probe', password: `no-${attempt}` })
    lastStatus = response.status
  }

  assert.ok(lastStatus === 401 || lastStatus === 429)

  const locked = await postJson('/radar/login', { username: 'radar-throttle-probe', password: 'again' })
  assert.equal(locked.status, 429)
  assert.equal(locked.body.code, 'E_RADA_LOGIN_LOCKED')
  assert.ok(typeof locked.body.retryAfterMs === 'number' && locked.body.retryAfterMs > 0)
})

test('a published radar document becomes a feed the Bridge will read', async () => {
  // The hub path end to end, without a running game: an administrator enrolls the
  // component, the component publishes state-<pid>.json, and the Bridge turns that
  // file into validated state plus a symmetry summary. This is as far as "the feed
  // works" can honestly be tested before any CS2 client is involved.
  const login = await postJson('/radar/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
  const cookie = sessionCookieOf(login.cookie)
  assert.ok(cookie)

  assert.equal((await postJson('/radar/enable', {}, cookie)).status, 200)

  // The switch file carries the emitter token and is never returned to a client, so
  // an enrolled feed can only come from something that read this file.
  const switchDocument = JSON.parse(await readFile(path.join(tempDir, 'n1ssan-rada.json'), 'utf8')) as { agent: string }
  assert.ok(typeof switchDocument.agent === 'string' && switchDocument.agent.length > 0)

  const radarDirectory = path.join(tempDir, 'n1ssan', 'radar')
  mkdirSync(radarDirectory, { recursive: true })

  writeFileSync(path.join(radarDirectory, `state-${process.pid}.json`), JSON.stringify({
    schemaVersion: RADAR_SCHEMA_VERSION,
    seq: 1,
    observedAtUtc: new Date().toISOString(),
    emitterPid: process.pid,
    agent: switchDocument.agent,
    map: 'de_dust2',
    players: [
      { entityIndex: 501, team: 'CT', health: 100, position: { x: 1024.5, y: -40.25 } },
      { entityIndex: 601, team: 'T', health: 0, position: { x: 900, y: 12 } },
    ],
    bomb: { kind: 'carried', entityIndex: 700, ticking: false },
  }), 'utf8')

  // The Bridge polls on a 500ms tick, so retry rather than sleeping once.
  let health = ''
  for (let attempt = 0; attempt < 12 && health !== 'LIVE'; attempt += 1) {
    const state = await getJson('/radar/state', cookie)
    assert.equal(state.status, 200)

    health = String((state.body.health as Record<string, unknown>).state)
    if (health === 'LIVE') {
      const summary = state.body.summary as { teamCounts: { T: number; CT: number }; bothTeamsObserved: boolean }
      assert.deepEqual(summary.teamCounts, { T: 1, CT: 1, other: 0 })
      assert.equal(summary.bothTeamsObserved, true)
    } else {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  assert.equal(health, 'LIVE', 'the Bridge never accepted the enrolled feed')
})

test('a feed from an unenrolled emitter is refused', async () => {
  // The file on disk is not the trust boundary. A leftover document, or one written
  // by a process nobody authorized, must not be readable as a match state.
  const radarDirectory = path.join(tempDir, 'n1ssan', 'radar')

  // Drop the enrolled document so the newest-file rule cannot mask this case.
  await rm(path.join(radarDirectory, `state-${process.pid}.json`)).catch(() => {})

  writeFileSync(path.join(radarDirectory, `state-${process.pid + 1}.json`), JSON.stringify({
    schemaVersion: RADAR_SCHEMA_VERSION,
    seq: 9,
    observedAtUtc: new Date().toISOString(),
    emitterPid: process.pid + 1,
    agent: 'never-enrolled-by-any-session',
    players: [{ entityIndex: 1, team: 'CT' }],
  }), 'utf8')

  const login = await postJson('/radar/login', { username: ADMIN_USER, password: ADMIN_PASSWORD })
  const cookie = sessionCookieOf(login.cookie)
  assert.ok(cookie)

  let refused = false
  for (let attempt = 0; attempt < 12 && !refused; attempt += 1) {
    const state = await getJson('/radar/state', cookie)
    // A refused feed is reported, not hidden: the Bridge answers 503 with FAILED
    // and no data rather than an empty-but-live document.
    assert.ok(state.status === 200 || state.status === 503, `unexpected status ${state.status}`)

    const health = state.body.health as Record<string, unknown>
    if (health.state !== 'LIVE') {
      refused = true
      assert.equal(state.body.data, null, 'a refused feed must not carry data')
    } else {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  assert.equal(refused, true, 'an unenrolled emitter was read as a live feed')

  rmSync(path.join(radarDirectory, `state-${process.pid + 1}.json`), { force: true })
})

test('Armory stays reachable for a player who never authenticated', async () => {
  // The other half of the requirement: Rada is gated, Armory is not. If
  // Rada's guard had leaked up to /armory, this is what would catch it.
  const armory = await getJson('/armory')
  assert.equal(armory.status, 200)

  const health = await getJson('/health')
  assert.equal(health.status, 200)

  const session = await getJson('/radar/session')
  assert.equal(session.status, 200)
  assert.equal(session.body.authenticated, false)
  assert.equal(session.body.principal, null)
})
