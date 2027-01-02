import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WorldStore } from '@perspectra/core/store'
import { brandId, hashWorldJson, worldAddressKey } from '@perspectra/sdk/contracts'
import { expect, it, onTestFinished } from 'vitest'
import {
  clearPendingRestoreCheckpoints,
  EXTERNAL_CHECKPOINTS_FILE,
  externalCheckpointDigest,
  readExternalCheckpoints,
  RESTORE_CHECKPOINTS_FILE,
  validateExternalCheckpoints,
  writeExternalCheckpoints,
  type ExternalCheckpointRecord,
} from '../../apps/host/src/external-checkpoints.ts'
import {
  appliedExternalCapabilities,
  hasUnsettledExternalActions,
  unpairedExternalHistory,
} from '../../apps/host/src/external-history.ts'
import { readStoryNodes, restoreStoryNode, saveStoryNode } from '../../apps/host/src/story-nodes.ts'
import { frozenInteractionWorld } from '../fixtures/frozen-interaction-world.ts'

const world = frozenInteractionWorld()
const { address } = world.manifest
const packHash = hashWorldJson('test-pack', 'checkpoints')
const rejection = '外部状态尚未配对，不能保存或恢复历史。'

function checkpoint(capability = 'farm', version = '1', token = 'snapshot-' + capability): ExternalCheckpointRecord {
  const fields = { capability, version, checkpointId: 'save-1', token }
  return { ...fields, digest: externalCheckpointDigest(fields), capturedAt: '2027-01-02T00:00:00Z' }
}

function fixture() {
  const source = mkdtempSync(join(tmpdir(), 'm4-checkpoint-'))
  onTestFinished(() => rmSync(source, { recursive: true, force: true, maxRetries: 3 }))
  const target = join(source, 'restored')
  const store = new WorldStore(join(source, 'world.sqlite'))
  try {
    store.activateBranch({
      address,
      ...world,
      transactionId: brandId('tx:start', 'TransactionId'),
      roundId: brandId('round:start', 'InteractionRoundId'),
      correlationId: 'start',
    })
  } finally {
    store.close()
  }
  const save = (records?: readonly ExternalCheckpointRecord[]) =>
    saveStoryNode(source, address, packHash, '协同存档', {}, null, source, {}, undefined, undefined, records)
  const restore = (id: string) => restoreStoryNode(source, id, target, packHash)
  const directory = (id: string) => join(source, 'story-nodes', id)
  return { source, target, save, restore, directory }
}

/** 在真实账本中固定排队、终态与结算时刻，不依赖外部设备响应的时序。 */
function action(directory: string, capability = 'farm', state = 'applied', version = '1') {
  const db = new DatabaseSync(join(directory, 'world.sqlite'))
  try {
    const queued = state === 'queued'
    db.prepare(
      `INSERT INTO external_action_intents(address_key, action_id, capability, version, method, actor_id,
      operation, arguments_hash, base_seq, deadline_ms, async_receipt, dispatch, terminal_json, settlement)
      VALUES (?, ?, ?, ?, 'move', 'character:player', 'external:move', 'hash', 0, 0, 1, ?, ?, ?)`,
    ).run(
      worldAddressKey(address),
      randomUUID(),
      capability,
      version,
      queued ? 'queued' : 'terminal',
      queued ? null : JSON.stringify({ outcome: state === 'not-executed' ? state : 'applied' }),
      queued ? 'none' : state === 'pending' || state === 'failed' ? state : 'settled',
    )
  } finally {
    db.close()
  }
}

it.each(['empty', 'not-executed', 'legacy'])('无外部写入的节点无需检查点，可清除旧恢复标记（%s）', async state => {
  const { source, save, restore, directory, target } = fixture()
  if (state === 'not-executed') action(source, 'farm', state)
  if (state === 'legacy') {
    const db = new DatabaseSync(join(source, 'world.sqlite'))
    try {
      db.exec('DROP TABLE external_action_intents')
    } finally {
      db.close()
    }
  }
  expect(hasUnsettledExternalActions(source)).toBe(false)
  expect(appliedExternalCapabilities(source)).toEqual([])
  expect(unpairedExternalHistory(source)).toBe(false)
  const node = await save()
  expect(node.files).not.toContain(EXTERNAL_CHECKPOINTS_FILE)
  expect(readExternalCheckpoints(directory(node.id))).toBeUndefined()
  if (state === 'legacy') {
    mkdirSync(target)
    writeExternalCheckpoints(target, [checkpoint()], RESTORE_CHECKPOINTS_FILE)
  }
  expect(restore(node.id)).toEqual(node)
  expect(unpairedExternalHistory(target)).toBe(false)
  expect(readExternalCheckpoints(target)).toBeUndefined()
  expect(readExternalCheckpoints(target, RESTORE_CHECKPOINTS_FILE)).toBeUndefined()
})

it('旧节点中的外部写入不得恢复，运行目录的旧检查点不能代替本次采集', async () => {
  const { source, save, restore, directory, target } = fixture()
  const legacy = await save()
  action(directory(legacy.id))
  expect(unpairedExternalHistory(directory(legacy.id))).toBe(true)
  expect(() => restore(legacy.id)).toThrow(rejection)
  expect(existsSync(target)).toBe(false)
  action(source)
  expect(unpairedExternalHistory(source)).toBe(true)
  await expect(save()).rejects.toThrow(rejection)
  writeExternalCheckpoints(source, [checkpoint()])
  await expect(save([])).rejects.toThrow(rejection)
  await expect(save([checkpoint('other')])).rejects.toThrow(rejection)
  expect(readdirSync(join(source, 'story-nodes'))).toEqual([legacy.id])
})

it.each(['queued', 'pending', 'failed'])('未排空的外部行动即使有检查点也不能保存或恢复（%s）', async state => {
  const { source, save, restore, directory, target } = fixture()
  const records = [checkpoint()]
  const node = await save(records)
  action(directory(node.id), 'farm', state)
  action(source, 'farm', state)
  writeExternalCheckpoints(source, records)
  expect(hasUnsettledExternalActions(source)).toBe(true)
  expect(unpairedExternalHistory(source)).toBe(true)
  await expect(save(records)).rejects.toThrow(rejection)
  expect(() => restore(node.id)).toThrow(rejection)
  expect(existsSync(target)).toBe(false)
})

it('完整配对多设备，保留节点祖先并在恢复目录生成待回滚标记', async () => {
  const { source, save, restore, directory, target } = fixture()
  action(source, 'town')
  action(source)
  action(source)
  action(source, 'ignored', 'not-executed')
  const records = [checkpoint(), checkpoint('town')]
  const node = await save(records)
  const origin = directory(node.id)
  expect(readStoryNodes(source)).toEqual([node])
  expect(node.files).toContain(EXTERNAL_CHECKPOINTS_FILE)
  expect(readExternalCheckpoints(origin)?.records).toEqual(records)
  expect(unpairedExternalHistory(origin)).toBe(false)
  const db = new DatabaseSync(join(origin, 'world.sqlite'), { readOnly: true })
  try {
    expect(unpairedExternalHistory(db)).toBe(true)
    expect(hasUnsettledExternalActions(db)).toBe(false)
    expect(appliedExternalCapabilities(db)).toEqual([
      { capability: 'farm', version: '1' },
      { capability: 'town', version: '1' },
    ])
  } finally {
    db.close()
  }
  expect((await save(records)).parentNodeId).toBe(node.id)
  mkdirSync(target)
  writeExternalCheckpoints(target, [checkpoint('old')], RESTORE_CHECKPOINTS_FILE)
  expect(restore(node.id)).toEqual(node)
  expect(unpairedExternalHistory(target)).toBe(false)
  const manifest = readExternalCheckpoints(origin)
  expect(readExternalCheckpoints(target)).toEqual(manifest)
  expect(readExternalCheckpoints(target, RESTORE_CHECKPOINTS_FILE)).toEqual(manifest)
  clearPendingRestoreCheckpoints(target)
  clearPendingRestoreCheckpoints(target)
  expect(readExternalCheckpoints(target, RESTORE_CHECKPOINTS_FILE)).toBeUndefined()
  expect(readExternalCheckpoints(target)).toEqual(manifest)
})

it('同一能力的两个已生效版本必须分别覆盖，不能只匹配其中一个', async () => {
  const { source, save } = fixture()
  action(source, 'farm', 'applied', '2')
  action(source)
  expect(appliedExternalCapabilities(source)).toEqual([
    { capability: 'farm', version: '1' },
    { capability: 'farm', version: '2' },
  ])
  writeExternalCheckpoints(source, [checkpoint()])
  expect(unpairedExternalHistory(source)).toBe(true)
  await expect(save([checkpoint('farm', '2')])).rejects.toThrow(rejection)
})

it('已配对节点仍须通过世界时刻校验，校验失败不得创建目标目录', async () => {
  const { source, save, restore, directory, target } = fixture()
  action(source)
  const node = await save([checkpoint()])
  writeFileSync(join(directory(node.id), 'node.json'), JSON.stringify({ ...node, tick: node.tick + 1 }))
  expect(() => restore(node.id)).toThrow('故事节点时刻与数据库不一致')
  expect(existsSync(target)).toBe(false)
})

it.each(['token', 'digest', 'missing', 'version', 'json', 'deleted'])(
  '拒绝损坏或覆盖不全的节点，保留原目标（%s）',
  async kind => {
    const { source, save, restore, directory, target } = fixture()
    action(source)
    action(source, 'town')
    const node = await save([checkpoint(), checkpoint('town')])
    const origin = directory(node.id)
    const file = join(origin, EXTERNAL_CHECKPOINTS_FILE)
    const manifest = readExternalCheckpoints(origin)!
    if (kind === 'deleted') rmSync(file)
    if (kind === 'json') writeFileSync(file, '{')
    if (kind === 'token' || kind === 'digest')
      writeFileSync(
        file,
        JSON.stringify({ ...manifest, records: [{ ...checkpoint(), [kind]: 'changed' }, checkpoint('town')] }),
      )
    if (kind === 'missing') writeExternalCheckpoints(origin, [checkpoint()])
    if (kind === 'version') writeExternalCheckpoints(origin, [checkpoint(), checkpoint('town', '2')])
    if (kind === 'token' || kind === 'digest' || kind === 'json')
      expect(() => readExternalCheckpoints(origin)).toThrow(TypeError)
    mkdirSync(target)
    writeFileSync(join(target, RESTORE_CHECKPOINTS_FILE), '保留')
    expect(unpairedExternalHistory(origin)).toBe(true)
    expect(() => restore(node.id)).toThrow(rejection)
    expect(readdirSync(target)).toEqual([RESTORE_CHECKPOINTS_FILE])
    expect(readFileSync(join(target, RESTORE_CHECKPOINTS_FILE), 'utf8')).toBe('保留')
  },
)

it('不能利用未登记在节点清单的检查点跳过恢复标记', async () => {
  const { save, restore, directory, target } = fixture()
  const node = await save()
  const origin = directory(node.id)
  action(origin)
  writeExternalCheckpoints(origin, [checkpoint()])
  expect(() => restore(node.id)).toThrow('文件清单')
  expect(existsSync(target)).toBe(false)
})

it('严格校验清单结构、同批次、能力唯一性、摘要与 UTF-8 字节数，写入失败保留旧文件', () => {
  const { source } = fixture()
  const record = checkpoint()
  expect(record.digest).toBe(
    hashWorldJson('external-checkpoint/v1', {
      capability: 'farm',
      version: '1',
      checkpointId: 'save-1',
      token: 'snapshot-farm',
    }),
  )
  const valid = writeExternalCheckpoints(source, [record])
  const many = Array.from({ length: 17 }, (_, index) => checkpoint(String(index)))
  for (const invalid of [
    null,
    {},
    { ...valid, schemaVersion: 2 },
    { ...valid, checkpointId: ' ' },
    { ...valid, capturedAt: '' },
    { ...valid, checkpointId: 'other' },
    { ...valid, records: {} },
    { ...valid, extra: true },
  ])
    expect(() => validateExternalCheckpoints(invalid)).toThrow(TypeError)
  for (const records of [
    [],
    many,
    [record, checkpoint('farm', '2')],
    [checkpoint('')],
    [checkpoint('farm', '')],
    [checkpoint('farm', '1', '')],
    [checkpoint('farm', '1', '界'.repeat(1366))],
    [{ ...record, capturedAt: '' }],
    [{ ...record, digest: 'bad' }],
    [record, { ...checkpoint('town'), checkpointId: 'other' }],
  ])
    expect(() => writeExternalCheckpoints(source, records)).toThrow(TypeError)
  expect(readExternalCheckpoints(source)).toEqual(valid)
  expect(writeExternalCheckpoints(source, many.slice(0, 16)).records).toHaveLength(16)
  const max = checkpoint('farm', '1', '界'.repeat(1365) + 'a')
  expect(writeExternalCheckpoints(source, [max]).records).toEqual([max])
})
