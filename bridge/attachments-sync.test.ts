import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ArmoryDocument } from '../src/armory/contracts.ts'
import { AttachmentsSync } from './attachments-sync.ts'

const now = '2026-11-07T10:00:00.000Z'

function makeDocument(): ArmoryDocument {
  return {
    schemaVersion: 1,
    revision: 4,
    activeProfileId: 'main',
    profiles: [{
      id: 'main',
      name: 'Main',
      createdAt: now,
      updatedAt: now,
      items: [
        {
          id: 'ak-a',
          definitionId: 'cs2:skin:n1ssan-skins:1',
          kind: 'skin',
          quantity: 1,
          customization: { float: 0.12, seed: 1, statTrak: null, customName: null },
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'sticker-a',
          definitionId: 'cs2:sticker:1234',
          kind: 'sticker',
          quantity: 1,
          customization: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'ak-manual',
          definitionId: 'cs2:skin:n1ssan-skins:1',
          kind: 'skin',
          quantity: 1,
          customization: { float: 0.2, seed: 2, statTrak: null, customName: null },
          attachments: {
            stickers: [],
            charm: null,
            origin: 'manual',
            observedAt: null,
            observedInventoryRevision: null,
          },
          createdAt: now,
          updatedAt: now,
        },
      ],
    }],
  }
}

function stickerRecord(overrides: Record<string, unknown> = {}) {
  return {
    seq: 1,
    instanceId: 'ak-a',
    projectedItemId: '1037597243891028586',
    complete: true,
    stableForMs: 620,
    observedAt: '2026-11-07T10:05:00.000Z',
    attachments: {
      stickers: [{
        slot: 0,
        kitId: 1234,
        wear: 0.12,
        scale: 1,
        rotation: 0,
        offsetX: 0.1,
        offsetY: -0.05,
        schema: 3,
      }],
      charm: null,
    },
    ...overrides,
  }
}

async function run(detection: unknown, document = makeDocument()) {
  const directory = await mkdtemp(path.join(tmpdir(), 'n1ssan-attachments-'))
  const detectionPath = path.join(directory, 'armory-detected-attachments.json')
  const ackPath = path.join(directory, 'armory-attachments-ack.json')

  await writeFile(detectionPath, JSON.stringify(detection), 'utf8')

  let replaced: ArmoryDocument | null = null
  const sync = new AttachmentsSync({
    detectionPath,
    ackPath,
    read: () => document,
    replace: async (_expected, candidate) => {
      replaced = candidate as ArmoryDocument
      return candidate as ArmoryDocument
    },
  })

  const result = await sync.poll()
  const ack = JSON.parse(await readFile(ackPath, 'utf8').catch(() => '{}')) as { ackedSeq?: number }

  return { result, replaced, ack }
}

test('merges a complete observation into the matching instance and acks it', async () => {
  const { result, replaced, ack } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 1,
    records: [stickerRecord()],
  })

  assert.equal(result.merged, 1)

  const written = replaced as ArmoryDocument | null
  assert.ok(written, 'the document must be written')

  const instance = written.profiles[0].items.find(item => item.id === 'ak-a')
  const attachments = instance?.attachments

  assert.ok(attachments)
  assert.equal(attachments!.origin, 'native')
  assert.equal(attachments!.observedInventoryRevision, 4)
  assert.equal(attachments!.stickers.length, 1)
  assert.deepEqual(attachments!.stickers[0], {
    slot: 0,
    kitId: 1234,
    wear: 0.12,
    scale: 1,
    rotation: 0,
    offsetX: 0.1,
    offsetY: -0.05,
    schema: 3,
  })
  assert.equal(ack.ackedSeq, 1)
})

test('rejects records from another profile instead of cross-writing them', async () => {
  const { result, replaced, ack } = await run({
    profileId: 'someone-else',
    inventoryRevision: 4,
    seq: 7,
    records: [stickerRecord()],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
  assert.equal(ack.ackedSeq, 7)
})

test('rejects records built from a different inventory revision', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 3,
    seq: 2,
    records: [stickerRecord({ seq: 2 })],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
})

test('never replaces explicitly authored attachment data with an observation', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 3,
    records: [stickerRecord({ seq: 3, instanceId: 'ak-manual' })],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
})

test('incomplete observations are skipped, not saved', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 4,
    records: [stickerRecord({ seq: 4, complete: false })],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
})

test('a record for an unknown instance is skipped', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 5,
    records: [stickerRecord({ seq: 5, instanceId: 'missing-instance' })],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
})

test('invalid attachment values are rejected by the contract validator', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 6,
    records: [stickerRecord({
      seq: 6,
      attachments: {
        stickers: [{ slot: 9, kitId: 0, wear: 4, scale: 1, rotation: 0, offsetX: 0, offsetY: 0, schema: null }],
        charm: null,
      },
    })],
  })

  assert.equal(result.merged, 0)
  assert.equal(replaced, null)
})


test('consumes the exact source sticker item when its attachment is saved', async () => {
  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 8,
    records: [stickerRecord({
      seq: 8,
      consumedToolInstanceId: 'sticker-a',
      consumedToolKind: 'sticker',
      attachments: {
        stickers: [{
          slot: 0,
          kitId: 1234,
          wear: 0.12,
          scale: 1,
          rotation: 0,
          offsetX: 0.1,
          offsetY: -0.05,
          schema: 3,
          sourceInstanceId: 'sticker-a',
        }],
        charm: null,
      },
    })],
  })

  assert.equal(result.merged, 1)
  const written = replaced as ArmoryDocument | null
  assert.ok(written)
  assert.equal(written.profiles[0].items.some(item => item.id === 'sticker-a'), false)
  assert.equal(
    written.profiles[0].items.find(item => item.id === 'ak-a')?.attachments?.stickers[0].sourceInstanceId,
    'sticker-a',
  )
})

test('decrements a stacked attachment tool quantity instead of deleting the stack', async () => {
  const document = makeDocument()
  const sticker = document.profiles[0].items.find(item => item.id === 'sticker-a')!
  sticker.quantity = 3

  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 9,
    records: [stickerRecord({
      seq: 9,
      consumedToolInstanceId: 'sticker-a',
      consumedToolKind: 'sticker',
      attachments: {
        stickers: [{
          slot: 0,
          kitId: 1234,
          wear: 0.12,
          scale: 1,
          rotation: 0,
          offsetX: 0.1,
          offsetY: -0.05,
          schema: 3,
          sourceInstanceId: 'sticker-a',
        }],
        charm: null,
      },
    })],
  }, document)

  assert.equal(result.merged, 1)
  const written = replaced as ArmoryDocument | null
  assert.ok(written)
  assert.equal(written.profiles[0].items.find(item => item.id === 'sticker-a')?.quantity, 2)
})


test('consumes one unit when a stacked sticker source uses a unit-suffixed instance id', async () => {
  const document = makeDocument()
  const sticker = document.profiles[0].items.find(item => item.id === 'sticker-a')!
  sticker.quantity = 3

  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 10,
    records: [stickerRecord({
      seq: 10,
      consumedToolInstanceId: 'sticker-a#1',
      consumedToolKind: 'sticker',
      attachments: {
        stickers: [{
          slot: 0,
          kitId: 1234,
          wear: 0.12,
          scale: 1,
          rotation: 0,
          offsetX: 0.1,
          offsetY: -0.05,
          schema: 3,
          sourceInstanceId: 'sticker-a#1',
        }],
        charm: null,
      },
    })],
  }, document)

  assert.equal(result.merged, 1)
  const written = replaced as ArmoryDocument | null
  assert.ok(written)
  assert.equal(written.profiles[0].items.find(item => item.id === 'sticker-a')?.quantity, 2)
})

test('consumes one unit when a stacked charm source uses a unit-suffixed instance id', async () => {
  const document = makeDocument()
  document.profiles[0].items.push({
    id: 'charm-a',
    definitionId: 'cs2:charm:1234',
    kind: 'charm',
    quantity: 2,
    customization: null,
    createdAt: now,
    updatedAt: now,
  })

  const { result, replaced } = await run({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 11,
    records: [stickerRecord({
      seq: 11,
      consumedToolInstanceId: 'charm-a#1',
      consumedToolKind: 'charm',
      attachments: {
        stickers: [],
        charm: {
          kitId: 5678,
          seed: 42,
          x: 0.1,
          y: 0.2,
          z: 0.3,
          stickerKitId: null,
          highlightId: null,
          sourceInstanceId: 'charm-a#1',
        },
      },
    })],
  }, document)

  assert.equal(result.merged, 1)
  const written = replaced as ArmoryDocument | null
  assert.ok(written)
  assert.equal(written.profiles[0].items.find(item => item.id === 'charm-a')?.quantity, 1)
})

test('a container opening spends the case and the key and adds the drop', async () => {
  const document = makeDocument()
  document.profiles[0].items.push(
    {
      id: 'case-a',
      definitionId: 'cs2:case:bymykel-crates:crate-4904',
      kind: 'case',
      quantity: 1,
      customization: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'key-a',
      definitionId: 'cs2:key:bymykel-keys:key-1203',
      kind: 'key',
      quantity: 1,
      customization: null,
      createdAt: now,
      updatedAt: now,
    },
  )

  const directory = await mkdtemp(path.join(tmpdir(), 'n1ssan-containers-'))
  const detectionPath = path.join(directory, 'armory-detected-attachments.json')
  const ackPath = path.join(directory, 'armory-attachments-ack.json')

  await writeFile(detectionPath, JSON.stringify({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 9,
    records: [{
      seq: 9,
      kind: 'container_open',
      complete: true,
      observedAt: now,
      container: {
        caseInstanceId: 'case-a',
        keyInstanceId: 'key-a',
        dropInstanceId: 'case-drop-1',
        definition: 7,
        paintKit: 282,
        rarity: 5,
        quality: 4,
        float: 0.31,
        seed: 42,
        statTrak: false,
        souvenir: false,
        createdAt: now,
        tradableAfter: now,
      },
    }],
  }), 'utf8')

  let replaced: ArmoryDocument | null = null
  const sync = new AttachmentsSync({
    detectionPath,
    ackPath,
    read: () => document,
    replace: async (_expected, candidate) => {
      replaced = candidate as ArmoryDocument
      return candidate as ArmoryDocument
    },
    resolveDropDefinition: (definition, paintKit) =>
      definition === 7 && paintKit === 282 ? 'cs2:skin:n1ssan-skins:1' : null,
  })

  const result = await sync.poll()

  assert.equal(result.merged, 1)
  const items = (replaced as ArmoryDocument | null)?.profiles[0].items ?? []
  assert.equal(items.some(item => item.id === 'case-a'), false)
  assert.equal(items.some(item => item.id === 'key-a'), false)

  const drop = items.find(item => item.id === 'case-drop-1')
  assert.equal(drop?.definitionId, 'cs2:skin:n1ssan-skins:1')
  assert.equal(drop?.kind, 'skin')
  assert.equal(drop?.customization?.float, 0.31)
  assert.equal(drop?.customization?.seed, 42)
})

test('a spent tool leaves the profile so CS2 cannot see it come back', async () => {
  const document = makeDocument()
  document.profiles[0].items.push({
    id: 'detach-pack',
    definitionId: 'cs2:tool:n1ssan-tools:charm-detachment',
    kind: 'tool',
    quantity: 2,
    customization: null,
    createdAt: now,
    updatedAt: now,
  })

  const directory = await mkdtemp(path.join(tmpdir(), 'n1ssan-tools-'))
  const detectionPath = path.join(directory, 'armory-detected-attachments.json')
  const ackPath = path.join(directory, 'armory-attachments-ack.json')

  await writeFile(detectionPath, JSON.stringify({
    profileId: 'main',
    inventoryRevision: 4,
    seq: 7,
    records: [{
      seq: 7,
      kind: 'tool_consumed',
      complete: true,
      observedAt: now,
      instanceId: 'detach-pack',
    }],
  }), 'utf8')

  let replaced: ArmoryDocument | null = null
  const sync = new AttachmentsSync({
    detectionPath,
    ackPath,
    read: () => document,
    replace: async (_expected, candidate) => {
      replaced = candidate as ArmoryDocument
      return candidate as ArmoryDocument
    },
  })

  const result = await sync.poll()

  assert.equal(result.merged, 1)
  const items = (replaced as ArmoryDocument | null)?.profiles[0].items ?? []
  assert.equal(items.find(item => item.id === 'detach-pack')?.quantity, 1)
})
