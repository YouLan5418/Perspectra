import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'

it('queries static entity and location component targets without allowing writes or broadening scopes', async () => {
  const { root, pack } = investigationFixture(19, source =>
    source.replace(
      "id: 'example-investigation', version: '1', dataVersion: 2, requiredServices: ['status'],",
      `id: 'example-investigation', version: '1', dataVersion: 2, requiredServices: ['status'],
  components: [
    { key: 'seal-state', label: '封印', scope: 'entity', type: 'string', entityIds: ['entity:iron-sword'] },
    { key: 'rare', label: '稀有', scope: 'entity', type: 'string', entityIds: ['entity:iron-sword'], templateIds: ['template:rare'] },
    { key: 'floor', label: '地板', scope: 'location', type: 'string', locationIds: ['location:bedroom'] },
    { key: 'empty', label: '空', scope: 'location', type: 'string', locationIds: [] },
  ],`,
    ),
  )
  try {
    const path = join(root, 'request.json')
    const inspect = (kind: string, id: string, action?: string) => {
      writeFileSync(path, JSON.stringify({ kind, id, action }))
      return runEditorCli(['state-references', pack, path])
    }
    await expect(inspect('entity', 'seal-state')).resolves.toMatchObject({
      staticOnly: true,
      references: [{ moduleId: 'example-investigation', targets: [{ id: 'entity:iron-sword', name: '铁剑' }] }],
    })
    await expect(inspect('location', 'floor')).resolves.toMatchObject({
      references: [{ targets: [{ id: 'location:bedroom', name: '卧室' }] }],
    })
    await expect(inspect('location', 'empty')).resolves.toMatchObject({ references: [{ targets: [] }] })
    await expect(inspect('entity', 'rare')).resolves.toMatchObject({ references: [{ targets: [] }] })
    await expect(inspect('location', 'seal-state')).rejects.toThrow('未声明')
    await expect(inspect('entity', 'seal-state', 'delete')).rejects.toThrow('仅支持查询')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})

it('optionally projects only selected Gameplay declarations and keeps the default CLI catalog stable', async () => {
  const { root, pack } = investigationFixture(19, source =>
    source.replace(
      "id: 'example-investigation', version: '1', dataVersion: 2, requiredServices: ['status'],",
      `id: 'example-investigation', version: '1', dataVersion: 2, requiredServices: ['status', 'dice'],
  components: [{ key: 'seal-state', label: '封印状态', scope: 'entity', type: 'string', templateIds: ['template:case'], entityIds: ['entity:case'], alwaysKnown: true, playerTruth: false, schema: { enum: ['敏感值'] } }],
  physicalEffects: { characters: [], entities: ['entity:case'], containers: ['entity:case'], createTemplates: ['template:case'], removeEntities: ['entity:old'], removeTemplates: ['template:old'] },
  onTimeElapsed: () => { throw new Error('time hook must not run') },`,
    ),
  )
  try {
    const baseline = await runEditorCli(['capabilities', pack])
    expect(baseline).not.toHaveProperty('gameplayModules')

    const detailed = (await runEditorCli(['capabilities', pack, '--include-gameplay'])) as {
      gameplayModules: {
        id: string
        version: string
        sourceId: string
        requiredServices: string[]
        components: unknown[]
        timeHooks: unknown[]
        physicalEffects: Record<string, unknown>
      }[]
    }
    expect(detailed.gameplayModules).toEqual([
      {
        id: 'example-investigation',
        version: '1',
        sourceId: 'scripts/gameplay',
        requiredServices: ['status', 'dice'],
        components: [
          {
            key: 'seal-state',
            label: '封印状态',
            scope: 'entity',
            type: 'string',
            templateIds: ['template:case'],
            entityIds: ['entity:case'],
            alwaysKnown: true,
            playerTruth: false,
          },
        ],
        timeHooks: [{ id: 'onTimeElapsed', title: '时间推进与到期处理' }],
        physicalEffects: {
          characters: [],
          entities: ['entity:case'],
          containers: ['entity:case'],
          createTemplates: ['template:case'],
          removeEntities: ['entity:old'],
          removeTemplates: ['template:old'],
        },
      },
    ])
    expect(JSON.stringify(detailed)).not.toContain('敏感值')
    expect(JSON.stringify(detailed)).not.toContain('"energy":19')
    const selected = (await runEditorCli([
      'capabilities',
      pack,
      'plugin/scripts%2Fgameplay',
      '--include-gameplay',
    ])) as { entries: unknown[]; gameplayModules: unknown[] }
    expect(selected.entries).toHaveLength(1)
    expect(selected.gameplayModules).toHaveLength(1)
    await expect(runEditorCli(['--help'])).resolves.toMatchObject({
      usage: expect.stringContaining('--include-gameplay'),
    })
    await expect(runEditorCli(['capabilities', pack, '--include-gameplay', '--include-gameplay'])).rejects.toThrow()
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
})
