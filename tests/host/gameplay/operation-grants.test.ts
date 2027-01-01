import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect, onTestFinished } from 'vitest'
import { investigationFixture } from '../../support/investigation-fixture.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'
import { projectPlayerView } from '../../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../../support/fake-provider.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { admitCandidate } from '../../../apps/host/src/gameplay/operation-admission.ts'
import { OperationGrantResolver } from '../../../apps/host/src/gameplay/operation-grants.ts'
const search = 'investigation:search'
const player = 'character:player'
const role = 'character:cheng'

function prepare(grants: WorldJsonObject) {
  const f = investigationFixture(2, source =>
    source.replace(
      "id: 'investigation:search',",
      "id: 'investigation:search', availability: {scope:'world',access:'assigned'},",
    ),
  )
  onTestFinished(() => rmSync(f.root, { force: true, recursive: true }))
  const path = join(f.pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(path, JSON.stringify({ ...manifest, operationGrants: grants }))
  return f
}

it('intersects grants and vetoes regardless of order, including a snapshot-local contribution', () => {
  const grants = new OperationGrantResolver({
    default: { allow: ['world:look'] },
    groups: { group: { members: [role, player], allow: [search] } },
    characters: { [player]: { deny: [search] } },
  })
  expect(grants.allows(player, 'world:look', 'assigned')).toBe(true)
  expect(grants.allows(role, search, 'assigned')).toBe(true)
  expect(grants.allows(player, search, 'assigned', [{ allow: new Set([search]) }])).toBe(false)
  expect(grants.allows(role, 'learn:new', 'assigned')).toBe(false)
  expect(grants.allows(role, 'learn:new', 'assigned', [{ allow: new Set(['learn:new']) }])).toBe(true)
  expect(grants.allows(role, search, 'everyone', [{ deny: new Set([search]) }])).toBe(false)
  expect(grants.allows(role, search, 'everyone')).toBe(true)
})
it('binds a gameplay operation to just one NPC and filters a denied player control after reopening', async () => {
  const { pack, data } = prepare({
    characters: { [role]: { allow: [search] }, [player]: { deny: ['investigation:set-enabled'] } },
  })
  for (let i = 0; i < 2; i++) {
    const world = await openRpgWorld(pack, data)
    try {
      const view = projectPlayerView(await world.runtime.state())
      expect(view.actions.some(a => a.label === '搜查房间')).toBe(false)
      expect(view.pluginControls ?? []).toHaveLength(0)
      const canSearch = (id: string) =>
        world.runtime
          .characterAffordances(id)
          .flatMap(a => a.interactions ?? [])
          .some(op => (op.definitionRef as WorldJsonObject).id === search)
      expect(canSearch(role)).toBe(true)
      expect(canSearch(player)).toBe(false)
      expect(world.runtime.creatorInspection().gameplayOperations?.find(o => o.id === search)?.offeredToPlayer).toBe(
        false,
      )
      expect(world.inputs).toEqual([])
    } finally {
      await world.close()
    }
  }
})

it('diagnoses a grant to a missing implementation without installing the plugin', async () => {
  const { pack, data } = prepare({ default: { allow: ['missing:skill'] } })
  await expect(
    WorldHostRuntime.create({
      packPath: pack,
      dataDirectory: data,
      models: fakeModels('https://fixture.invalid/v1/chat/completions'),
    }),
  ).rejects.toThrow(/missing:skill/)
})

it('rechecks a previously permitted offer against the current grant and revision', () => {
  const grants = new OperationGrantResolver({ characters: { [role]: { allow: [search] } } })
  const targetRef = { kind: 'location', id: 'room' }
  const parameters = { activityId: 'club', revision: 2, choice: { key: 'left' } }
  const candidate = { label: '查看', targetRef, parameters }
  const admit = (revision: number, revoke: boolean) =>
    admitCandidate(
      [{ ...candidate, parameters: { ...parameters, revision } }],
      structuredClone(parameters),
      targetRef,
      () => grants.allows(role, search, 'assigned', revoke ? [{ deny: new Set([search]) }] : []),
    )
  expect(admit(2, false)).toEqual(candidate)
  expect(admit(2, true)).toBeUndefined()
  expect(admit(3, false)).toBeUndefined()
})
