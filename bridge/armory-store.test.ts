import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  ArmoryRevisionConflictError,
  ArmoryStore,
  ArmoryValidationError,
} from './armory-store.ts'

import type { ArmoryDocument } from '../src/armory/contracts.ts'

function createDocument(revision = 0): ArmoryDocument {
  const now = new Date().toISOString()
  return {
    schemaVersion: 1,
    revision,
    activeProfileId: 'profile-main',
    profiles: [{
      id: 'profile-main',
      name: 'Main inventory',
      items: [],
      createdAt: now,
      updatedAt: now,
    }],
  }
}

async function createTestDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'n1ssan-armory-store-'))

  return {
    directory,
    filePath: path.join(directory, 'armory.json'),
    cleanup: () => rm(directory, { recursive: true, force: true }),
  }
}

test('creates a valid empty inventory when no storage exists', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const document = store.read()
  assert.equal(document.schemaVersion, 1)
  assert.equal(document.revision, 0)
  assert.equal(document.profiles.length, 1)
  assert.equal(document.activeProfileId, 'profile-main')

  const persisted = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.deepEqual(persisted, document)
})

test('restores a missing primary file from a valid backup', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const backup = createDocument(7)
  await writeFile(`${fixture.filePath}.bak`, JSON.stringify(backup))

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  assert.deepEqual(store.read(), backup)
  const restored = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.deepEqual(restored, backup)
})

test('restores a corrupt primary from backup and preserves damaged data', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const damagedContents = '{ invalid armory JSON'
  const backup = createDocument(4)
  await writeFile(fixture.filePath, damagedContents)
  await writeFile(`${fixture.filePath}.bak`, JSON.stringify(backup))

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  assert.deepEqual(store.read(), backup)
  const restored = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.deepEqual(restored, backup)

  const files = await readdir(fixture.directory)
  const damagedFile = files.find(file => file.startsWith('armory.json.corrupt-'))
  assert.ok(damagedFile, 'damaged primary should be preserved')

  const preservedContents = await readFile(
    path.join(fixture.directory, damagedFile!),
    'utf8',
  )
  assert.equal(preservedContents, damagedContents)
})

test('fails safely when both primary and backup are corrupted', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const primaryContents = '{ broken primary'
  const backupContents = '{ broken backup'
  await writeFile(fixture.filePath, primaryContents)
  await writeFile(`${fixture.filePath}.bak`, backupContents)

  const store = new ArmoryStore(fixture.filePath)
  await assert.rejects(
    store.initialize(),
    /Armory storage is invalid and its backup is unavailable/,
  )

  assert.equal(await readFile(fixture.filePath, 'utf8'), primaryContents)
  assert.equal(await readFile(`${fixture.filePath}.bak`, 'utf8'), backupContents)
})

test('successfully writes new inventory after backup recovery', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const backup = createDocument(8)
  await writeFile(`${fixture.filePath}.bak`, JSON.stringify(backup))

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const candidate = store.read()
  candidate.profiles[0].name = 'Recovered inventory'

  const saved = await store.replace(8, candidate)
  assert.equal(saved.revision, 9)
  assert.equal(saved.profiles[0].name, 'Recovered inventory')

  const persisted = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.deepEqual(persisted, saved)
})

test('keeps the last revisions and restores one as a new revision', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const first = store.read()
  first.profiles[0].name = 'Before the mistake'
  const saved = await store.replace(0, first)

  const second = { ...saved, profiles: [{ ...saved.profiles[0], name: 'After the mistake' }] }
  const broken = await store.replace(saved.revision, second)

  const history = store.history()
  assert.equal(history.length, 2)
  assert.deepEqual(history.map(entry => entry.revision), [1, 0])

  const restored = await store.revert(1)
  assert.equal(restored.profiles[0].name, 'Before the mistake')
  assert.equal(restored.revision, broken.revision + 1)

  const persisted = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.equal(persisted.profiles[0].name, 'Before the mistake')
  assert.equal(persisted.revision, 3)

  await assert.rejects(
    store.revert(999),
    (error: unknown) =>
      error instanceof ArmoryValidationError &&
      error.details.some(detail => detail.includes('not kept')),
  )
})

test('allows only one concurrent write using the same revision', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const firstCandidate = store.read()
  firstCandidate.profiles[0].name = 'First writer'

  const secondCandidate = store.read()
  secondCandidate.profiles[0].name = 'Second writer'

  const results = await Promise.allSettled([
    store.replace(0, firstCandidate),
    store.replace(0, secondCandidate),
  ])

  const successful = results.filter(result => result.status === 'fulfilled')
  const rejected = results.filter(result => result.status === 'rejected')

  assert.equal(successful.length, 1)
  assert.equal(rejected.length, 1)
  assert.ok(
    rejected[0].status === 'rejected' &&
    rejected[0].reason instanceof ArmoryRevisionConflictError,
  )

  assert.equal(store.read().revision, 1)

  const persisted = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.equal(persisted.revision, 1)
  assert.ok(['First writer', 'Second writer'].includes(persisted.profiles[0].name))
})

test('repairs a drop dated before 2000 from its trade lock and leaves real dates alone', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const document = createDocument(3)
  const savedAt = '2026-11-29T16:10:00.000Z'
  document.profiles[0].items = [
    {
      id: 'case-drop-old',
      definitionId: 'cs2:skin:n1ssan-skins:1',
      kind: 'skin',
      quantity: 1,
      customization: {
        float: 0.2,
        seed: 7,
        statTrak: null,
        souvenir: true,
        tradableAfter: '2026-12-06T16:04:28Z',
        customName: null,
      },
      attachments: null,
      createdAt: '1970-01-01T03:10:30Z',
      updatedAt: savedAt,
    },
    {
      id: 'skin-real',
      definitionId: 'cs2:skin:n1ssan-skins:2',
      kind: 'skin',
      quantity: 1,
      customization: { float: 0.1, seed: 1, statTrak: null, customName: null },
      attachments: null,
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: savedAt,
    },
  ] as never
  await writeFile(fixture.filePath, JSON.stringify(document), 'utf8')

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const items = store.read().profiles[0].items
  assert.equal(items[0].createdAt, '2026-11-29T16:04:28.000Z')
  assert.equal(items[1].createdAt, '2026-11-20T10:00:00.000Z')

  // The repair is written back once, so the profile stops carrying 1970.
  const persisted = JSON.parse(await readFile(fixture.filePath, 'utf8'))
  assert.equal(persisted.profiles[0].items[0].createdAt, '2026-11-29T16:04:28.000Z')
  assert.equal(persisted.profiles[0].items[1].createdAt, '2026-11-20T10:00:00.000Z')
})

test('converts a pre-v6.10 Storage Unit into the Storage Unit tool on read', async (t) => {
  const fixture = await createTestDirectory()
  t.after(fixture.cleanup)

  const document = createDocument(4)
  const now = new Date().toISOString()
  document.profiles[0].items = [
    {
      id: 'unit-1',
      definitionId: 'cs2:storage_unit:external:storage-unit',
      kind: 'storage_unit',
      quantity: 1,
      customization: { float: null, seed: null, statTrak: null, customName: 'Sticker Vault' },
      containerId: null,
      createdAt: now,
      updatedAt: now,
    } as never,
    {
      id: 'stored-1',
      definitionId: 'cs2:sticker:bymykel-stickers:sticker-1',
      kind: 'sticker',
      quantity: 2,
      customization: null,
      containerId: 'unit-1',
      createdAt: now,
      updatedAt: now,
    } as never,
  ]
  await writeFile(fixture.filePath, JSON.stringify(document), 'utf8')

  const store = new ArmoryStore(fixture.filePath)
  await store.initialize()

  const items = store.read().profiles[0].items
  assert.equal(items.length, 2)
  assert.equal(items[0].kind, 'tool')
  assert.equal(items[0].definitionId, 'cs2:tool:external:tool-storage-unit')
  assert.equal(items[0].customization?.customName, 'Sticker Vault')
  assert.equal('containerId' in items[1], false)
  assert.equal(items[1].quantity, 2)

  // The conversion is written back once, so the file stops carrying the fields
  // v6.10 removed.
  const persisted = await readFile(fixture.filePath, 'utf8')
  assert.equal(persisted.includes('storage_unit'), false)
  assert.equal(persisted.includes('containerId'), false)
})
