import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandId, worldAddressKey } from '@perspectra/sdk/contracts'
import {
  EXTERNAL_CAPABILITY_WILDCARD,
  hasUnsettledExternalActions,
  NOTICE_SCHEMA_VERSION,
  openWorldDatabase,
  quarantinedExternalResources,
  readPragmaInteger,
  WorldStore,
} from './index.ts'
import {
  acceptExternalTerminal,
  failExternalSettlement,
  readExternalAction,
  recordCommittedExternalActions,
  reserveExternalAction,
  retryExternalSettlement,
  settleExternalAction,
  type ExternalActionIntent,
} from './external-action-ledger.ts'

const address = {
  tenantId: brandId('tenant:test', 'TenantId'),
  worldId: brandId('world:test', 'WorldId'),
  branchId: brandId('branch:main', 'BranchId'),
}
const key = worldAddressKey(address)
const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'external-ledger-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'world.sqlite')
  const store = new WorldStore(path)
  store.createBranch(address)
  store.close()
  const db = openWorldDatabase(path)
  cleanup.push(() => {
    if (db.isOpen) db.close()
  })
  return { db, path }
}

function intent(actionId: string, conflictResources?: readonly string[]): ExternalActionIntent {
  return {
    actionId,
    capability: 'device',
    version: '1',
    method: 'write',
    actorId: 'actor',
    operation: 'use',
    argumentsHash: 'hash',
    baseSeq: 0,
    deadlineMs: 100,
    asyncReceipt: true,
    ...(conflictResources === undefined ? {} : { conflictResources }),
  }
}

it('归一化后按资源交集隔离，动作编号仍在整个分支内唯一', () => {
  const { db, path } = fixture()
  const names = ['locomotion', 'hands', 'hands']
  expect(reserveExternalAction(db, key, intent('move', names), 0)).toBe(true)
  expect(names).toEqual(['locomotion', 'hands', 'hands'])
  expect(readExternalAction(db, key, 'move')?.conflictResources).toEqual(['hands', 'locomotion'])
  expect(reserveExternalAction(db, key, intent('move', ['speech']), 0)).toBe(false)
  expect(reserveExternalAction(db, key, intent('talk', ['speech']), 0)).toBe(true)
  expect(reserveExternalAction(db, key, intent('grab', ['hands']), 0)).toBe(false)
  expect(reserveExternalAction(db, key, intent('sing', ['voice', 'speech']), 0)).toBe(false)
  expect(reserveExternalAction(db, key, intent('all'), 0)).toBe(false)
  expect(reserveExternalAction(db, key, { ...intent('other', ['hands']), capability: 'second' }, 0)).toBe(true)
  db.close()
  const reopened = new WorldStore(path)
  cleanup.push(() => reopened.close())
  expect(reopened.quarantinedExternalCapabilities(address)).toEqual(['device', 'second'])
  expect(reopened.quarantinedExternalResources(address)).toEqual(
    new Map([
      ['device', new Set(['hands', 'locomotion', 'speech'])],
      ['second', new Set(['hands'])],
    ]),
  )
  expect(reopened.hasUnsettledExternalActions(address)).toBe(true)
})

it('拒绝非法声明，校验先于重复动作判断', () => {
  const { db } = fixture()
  const valid = ['x'.repeat(41), 'a:0_b-c', 'a', 'b', 'c', 'd', 'e', 'f']
  expect(reserveExternalAction(db, key, intent('valid', valid), 0)).toBe(true)
  for (const resources of [null, 'x', [], [...valid, 'g'], [''], ['*'], ['X'], ['a b'], ['x'.repeat(42)], [1]]) {
    expect(() => reserveExternalAction(db, key, intent('valid', resources as string[]), 0)).toThrow(TypeError)
  }
})

it('同资源可正常排队，到期才隔离，收到回执后仍须等待结算排空', () => {
  const { db } = fixture()
  const move = intent('move', ['locomotion'])
  expect(hasUnsettledExternalActions(db, key)).toBe(false)
  expect(reserveExternalAction(db, key, move, 0)).toBe(true)
  const { actionId, actorId, operation, capability, method, version } = move
  recordCommittedExternalActions(db, address, [
    {
      eventType: 'action.resolved',
      eventVersion: 1,
      data: { actionId, actorId, actionType: 'interact', accepted: true },
    },
    {
      eventType: 'external-action.recorded',
      eventVersion: 1,
      data: { kind: 'queued', branchId: address.branchId, actionId, actorId, operation, capability, method, version },
    },
  ])
  expect(hasUnsettledExternalActions(db, key)).toBe(true)
  expect(quarantinedExternalResources(db, key, 99).size).toBe(0)
  expect(reserveExternalAction(db, key, intent('next', ['locomotion']), 99)).toBe(true)
  acceptExternalTerminal(db, key, 'next', {}, 'next', 'provider', 'none')
  expect(reserveExternalAction(db, key, intent('late', ['locomotion']), 100)).toBe(false)
  expect(reserveExternalAction(db, key, intent('talk', ['speech']), 100)).toBe(true)
  acceptExternalTerminal(db, key, 'talk', {}, 'talk', 'provider', 'none')
  acceptExternalTerminal(db, key, actionId, {}, 'receipt', 'provider', 'pending')
  expect(quarantinedExternalResources(db, key, 100).size).toBe(0)
  expect(hasUnsettledExternalActions(db, key)).toBe(true)
  const expected = { actionId, fingerprint: 'receipt', attempt: 1 }
  failExternalSettlement(db, key, expected, 'failed')
  expect(hasUnsettledExternalActions(db, key)).toBe(true)
  expect(retryExternalSettlement(db, key, actionId)?.attempt).toBe(2)
  settleExternalAction(db, key, { ...expected, attempt: 2 })
  expect(hasUnsettledExternalActions(db, key)).toBe(false)
})

it('内联待结算仅隔离同能力的冲突资源', () => {
  const { db } = fixture()
  reserveExternalAction(db, key, intent('grab', ['hands']), 0)
  acceptExternalTerminal(db, key, 'grab', {}, 'grab', 'invoke', 'pending')
  expect(reserveExternalAction(db, key, intent('move', ['hands', 'locomotion']), 0)).toBe(false)
  expect(reserveExternalAction(db, key, intent('talk', ['speech']), 0)).toBe(true)
  expect(quarantinedExternalResources(db, 'other', 0).size).toBe(0)
  expect(hasUnsettledExternalActions(db, 'other')).toBe(false)
})

it.each([22, NOTICE_SCHEMA_VERSION])('旧版本 %i 补列后保留通配隔离，重复打开不改写历史动作', version => {
  const { db, path } = fixture()
  reserveExternalAction(db, key, intent('old'), 0)
  db.exec('ALTER TABLE external_action_intents DROP COLUMN conflict_resources_json')
  if (version === NOTICE_SCHEMA_VERSION) db.exec('CREATE TABLE experimental_pending_notices(id TEXT)')
  db.exec(`PRAGMA user_version=${version}`)
  db.close()
  for (let i = 0; i < 2; i++) {
    const migrated = openWorldDatabase(path)
    try {
      expect(readPragmaInteger(migrated, 'user_version')).toBe(version === 22 ? 23 : version)
      expect(migrated.prepare('SELECT conflict_resources_json FROM external_action_intents').get()).toEqual({
        conflict_resources_json: null,
      })
      expect(readExternalAction(migrated, key, 'old')).not.toHaveProperty('conflictResources')
      expect(quarantinedExternalResources(migrated, key, 0).get('device')).toEqual(
        new Set([EXTERNAL_CAPABILITY_WILDCARD]),
      )
      expect(reserveExternalAction(migrated, key, intent('talk', ['speech']), 0)).toBe(false)
    } finally {
      migrated.close()
    }
  }
})
