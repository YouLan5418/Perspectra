import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { worldSetup, saveSetup } from '../../apps/host/src/editor/world-setup.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { renameCognitionKey } from '../../apps/launcher/src/creator/cognition-keys.ts'
import type { ConfigObject } from '@perspectra/world-pack/editor-config'
import { adaptCompiledWorldPack, compileWorldPackSource } from '@perspectra/world-pack'
import { brandId } from '@perspectra/sdk/contracts'
let temp: string, root: string
const character = 'character:companion'
const kind = 'cognition'
beforeEach(async () => {
  temp = mkdtempSync(join(tmpdir(), 'creator-cognition-'))
  root = join(temp, 'pack')
  await createWorld(root, { title: '候船', player: '旅人', companion: '阿舟', location: '码头' })
})
afterEach(() => rmSync(temp, { force: true, recursive: true }))
const book = () => worldSetup(root, { kind, character })
function save(config: ConfigObject) {
  const b = book()
  return saveSetup(root, { kind, character, file: b.file, base: b.config, config })
}
const affect = { key: 'fear', type: 'fear', intensityPermille: 1, cause: '小船进水' }
const pole = { key: 'sail', tendency: 'pursue', impulseText: '上船', strengthPermille: 1, awareness: 'conscious' }
const tension = {
  key: 'choice',
  title: '是否登船',
  pressurePermille: 1,
  poles: [pole, { ...pole, key: 'wait', tendency: 'avoid', impulseText: '等下一班' }],
}
const claim = { key: 'late', proposition: '快迟到了', stance: 'suspected', confidencePermille: 0 }
const relationship = { key: 'friend', type: 'trust', target: 'character:player', facet: '守时', intensityPermille: 1 }
it('matches the stricter Core cognition projection on the first real turn', async () => {
  const schema = book().schema.properties!
  expect(schema.affects!.items!.properties!.intensityPermille!.minimum).toBe(1)
  expect(schema.claims!.items!.properties!.awareness!.enum).not.toContain('unrecognized')
  const original = book().config
  await expect(save({ affects: [{ ...affect, intensityPermille: 0 }] })).rejects.toThrow('强度')
  await expect(save({ relationships: [{ ...relationship, intensityPermille: 0 }] })).rejects.toThrow('强度')
  await expect(save({ innerTensions: [{ ...tension, pressurePermille: 0 }] })).rejects.toThrow('压力')
  await expect(
    save({ innerTensions: [{ ...tension, poles: [{ ...pole, strengthPermille: 0 }, tension.poles[1]!] }] }),
  ).rejects.toThrow('力度')
  await expect(save({ claims: [{ ...claim, awareness: 'unrecognized' }] })).rejects.toThrow('自觉')
  expect(book().config).toEqual(original)
  await save({ affects: [affect], relationships: [relationship], innerTensions: [tension], claims: [claim] })
  const out = await exportProject(root, join(temp, 'out'))
  const sim = await LensSimulation.open(out.directory)
  try {
    const step = await sim.step({ kind: 'say', text: '船怎么了？' })
    expect(step.error).toBeUndefined()
    expect(step.modelInputs?.some(i => i.characterId === character)).toBe(true)
  } finally {
    await sim.close()
  }
}, 60000)
it('renames only compiled cognition references, preserving free JSON, pole keys and literal character references', async () => {
  const rootGoal = { key: 'sail', objective: { kind: 'narrative', value: { key: 'sail', text: '登船' } } }
  const config = {
    initialAttention: ['sail'],
    goals: [
      rootGoal,
      {
        key: 'arrive',
        objective: { kind: 'narrative', value: 'sail' },
        parentGoalKey: 'sail',
        targetKeys: ['sail', 'character:player'],
        blockerKeys: ['sail'],
      },
    ],
    observations: [
      { key: 'notice', epistemicKind: 'direct_observation', content: { basisKeys: ['sail'] }, basisKeys: ['sail'] },
    ],
    affects: [{ ...affect, targetKey: 'sail', cause: { key: 'sail', nested: { key: 'sail' } } }],
    innerTensions: [{ ...tension, poles: [{ ...pole, basisKeys: ['sail'] }, tension.poles[1]!] }],
    relationships: [relationship],
  }
  const { records } = await save(config)
  await expect(save({ ...config, goals: [{ ...rootGoal, key: 'leave' }, config.goals[1]!] })).rejects.toThrow()
  const rename = (name: string) => renameCognitionKey(config, records, 'sail', name)
  for (const name of ['arrive', 'character:player', 'location:start', ' ']) expect(() => rename(name)).toThrow()
  expect(() =>
    renameCognitionKey(config, { ...records, portrayalTerms: [{ id: 'promise', name: '约定' }] }, 'sail', 'promise'),
  ).toThrow()
  const next = rename('leave')
  expect(config.goals[0]!.key).toBe('sail')
  expect(next).toEqual({
    ...config,
    goals: [
      { ...rootGoal, key: 'leave' },
      { ...config.goals[1], parentGoalKey: 'leave', targetKeys: ['leave', 'character:player'], blockerKeys: ['leave'] },
    ],
    observations: [{ ...config.observations[0], basisKeys: ['leave'] }],
    affects: [{ ...affect, targetKey: 'leave', cause: { key: 'leave', nested: { key: 'sail' } } }],
    innerTensions: [{ ...tension, poles: [{ ...pole, basisKeys: ['leave'] }, tension.poles[1]] }],
  })
  await save(next)
  const out = await exportProject(root, join(temp, 'out'))
  expect(worldSetup(out.directory, { kind, character }).config).toEqual(next)
}, 60000)

it.each(['character:player', 'location:start'])(
  'matches compiler precedence when a local key also names %s',
  async key => {
    const config = {
      claims: [{ ...claim, key }],
      goals: [{ key: 'goal', objective: { kind: 'narrative', value: key }, targetKeys: [key], blockerKeys: [key] }],
      affects: [{ ...affect, targetKey: key, cause: { key } }],
      relationships: [relationship],
    }
    const { records } = await save(config)
    async function verify() {
      const spec = adaptCompiledWorldPack(await compileWorldPackSource(root, []), {
        address: {
          tenantId: brandId('tenant:edit', 'TenantId'),
          worldId: brandId('world:edit', 'WorldId'),
          branchId: brandId('branch:edit', 'BranchId'),
        },
        principalId: 'principal:player',
        sessionId: brandId('session:edit', 'SessionId'),
      })
      const entry = (kind: string) =>
        spec.genesisEvents.find(e => e.eventType === kind)!.data as { id: string; value: unknown }
      const local = entry('subjective-claim.upsert').id
      expect(entry('character-goal.upsert').value).toMatchObject({
        targetKeys: [local],
        blockerKeys: [local],
        objective: { value: key },
      })
      expect(entry('affect-episode.upsert').value).toMatchObject({ targetKey: local, cause: { key: local } })
      expect(entry('relationship-attitude.upsert').value).toMatchObject({ target: 'character:player' })
    }
    await verify()
    await save(renameCognitionKey(config, records, key, 'new-name'))
    await verify()
  },
)
