import { entry as openDebugEditor, example } from '../support/debug-entry.ts'
import { stateReferences } from '../../apps/host/src/editor/state-references.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { testsBook, saveTest, exportTests } from '../../apps/host/src/editor/tests.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { saveGraph } from '../../apps/host/src/editor/project.ts'
import { knowledgeFields } from '../../apps/host/src/editor/knowledge-fields.ts'
import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { reflectionBook } from '../../apps/host/src/editor/reflection.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { saveRule } from '../../apps/host/src/editor/rules.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { runAcceptance } from '../../apps/host/src/simulation/acceptance.ts'
import { newFlow } from '../../apps/launcher/src/creator/activity-flow-model.ts'

it('offers typed public and character statuses alongside draft activities and verifies the exported start and checks', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'creator-scenario-status-')),
    root = join(temp, 'pack')
  try {
    writeFixture(root, 'porch-note')
    writeFileSync(
      join(root, 'scripts/status.js'),
      `globalThis.statusScript={
      definition:{statuses:[{key:'mood',label:'心情',owner:'character',type:'string',schema:{type:'string',enum:['安静','开心']}}],operations:[]},
      initialize(ids){return {public:{},characters:Object.fromEntries(ids.map(id=>[id,{mood:'安静'}]))}}
    }`,
    )
    saveRule(root, { kind: 'variable', base: null, row: { key: 'lamp', label: '灯', type: 'boolean', initial: true } })
    saveGraph(root, null, { ...newFlow('ferry'), autoStart: { condition: { kind: 'always' }, once: true } })
    const { candidates } = await testsBook(root)
    expect(candidates.statuses).toEqual(
      expect.arrayContaining([
        { key: 'mood', label: '心情', owner: 'character', type: 'string', options: ['安静', '开心'] },
        { key: 'lamp', label: '灯', owner: 'public', type: 'boolean' },
      ]),
    )
    expect(candidates.activities.map(a => a.key)).toContain('ferry')
    expect(candidates.plugins).toContain('pack-scripts')
    const scenario = {
      title: '关灯后出发',
      start: {
        skipAutoStart: ['ferry'],
        status: { public: { lamp: false }, characters: { 'character:companion': { mood: '开心' } } },
      },
      steps: [
        { say: '你好', expect: { notStarted: 'ferry', status: { lamp: false, 'character:companion.mood': '开心' } } },
      ],
    }
    saveTest(root, { id: 'lights', base: null, scenario })
    expect((await testsBook(root)).cases[0]?.scenario).toEqual(scenario)
    const out = await exportProject(root, join(temp, 'out')),
      suite = exportTests(root, join(temp, 'suite'))
    const { report } = await runAcceptance(out.directory, join(suite.directory!, 'manifest.json'), [])
    expect(report.deliveryPassed, JSON.stringify(report)).toBe(true)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}, 30000)

it('keeps the latest draft enum and registry interaction parameters together in test and reflection choices', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'creator-draft-choices-')),
    root = join(temp, 'pack')
  try {
    writeFixture(root, 'porch-note')
    const original = { key: 'weather', label: '天色', type: 'string', initial: '晴', options: ['晴', '雨'] }
    saveRule(root, { kind: 'variable', base: null, row: original })
    const { directory } = await exportProject(root, join(temp, 'out'))
    const next = { ...original, options: ['晴', '雪'] }
    saveRule(directory, { kind: 'variable', base: original, row: next })
    const pending = { key: 'signal', label: '暗号', type: 'string', initial: '风', options: ['风', '铃'] }
    writeFileSync(
      join(directory, interactionsFile),
      JSON.stringify({
        version: 1,
        variables: [pending],
        interactions: [
          {
            id: 'porch:signal',
            label: '传递暗号',
            targetKind: 'scene-character',
            allowNpc: false,
            responders: 'none',
            when: { kind: 'always' },
            effects: [],
          },
        ],
        travelLocks: [],
      }),
    )
    const { candidates } = await testsBook(directory)
    const { options } = await reflectionBook(directory)
    expect(candidates.interactionParameters.find(p => p.id === 'porch:signal')?.schema.required).toContain(
      'recipientId',
    )
    for (const entry of [next, pending]) {
      expect(candidates.publicKeys).toContain(entry.key)
      expect(candidates.statuses.filter(s => s.key === entry.key)).toEqual([
        {
          key: entry.key,
          label: entry.label,
          owner: 'public',
          type: 'string',
          options: entry.options,
          ...(entry === pending ? { opening: false } : {}),
        },
      ])
      expect(options.status.filter(s => s.id === entry.key)).toEqual([
        { id: entry.key, name: entry.label, type: 'string', choices: entry.options },
      ])
    }
    // Both values are assertable. Only the selected status provider accepts opening overrides.
    const { server, send } = await openDebugEditor(directory)
    try {
      const { ref, scenario } = await example(send)
      const validate = (key: string, value: string) =>
        send('case.validate', {
          ref,
          mode: 'resolve',
          scenario: {
            ...scenario,
            start: { status: { public: { [key]: value } } },
            steps: [{ id: 'open', say: '下雪了。' }],
          },
        })
      const changed = await validate('weather', '雪')
      expect(changed.valid, JSON.stringify(changed.diagnostics)).toBe(true)
      const owned = await validate('signal', '铃')
      expect(owned.valid).toBe(false)
      expect(owned.diagnostics[0]).toMatchObject({
        layer: 'initialization',
        code: 'INVALID_START',
        pointer: '/start/status/public/signal',
      })
    } finally {
      await server.close()
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

it('keeps the registered RPG character state when a stale public draft uses its key', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'creator-legacy-conflict-')),
    root = join(temp, 'pack')
  try {
    writeFixture(root, 'hill-ruins')
    const key = 'rpg-hp'
    writeFileSync(
      join(root, 'creator-rules.json'),
      JSON.stringify({
        variables: [{ key, label: '冲突', type: 'boolean', initial: true }],
        events: [],
        pacing: [],
      }),
    )
    const impact = (kind: string) => stateReferences(root, { kind, id: key, action: 'delete' })
    expect(await impact('world')).toMatchObject({
      defined: false,
      impact: { blocked: true, reasons: expect.arrayContaining([expect.stringContaining('未声明状态')]) },
    })
    expect(await impact('character')).toMatchObject({
      defined: true,
      stateId: 'character.rpg-hp',
      impact: { blocked: true, reasons: expect.arrayContaining([expect.stringContaining('定义方')]) },
    })
    const { candidates } = await testsBook(root)
    expect(candidates.characterKeys).toContain(key)
    expect(candidates.publicKeys).not.toContain(key)
    expect(candidates.statuses.filter(s => s.key === key)).toEqual([
      { key, owner: 'character', type: 'number', label: '生命' },
    ])
    expect((await reflectionBook(root)).options.status.filter(s => s.id === key)).toEqual([
      { id: key, name: '生命', type: 'number' },
    ])
    const autonomy = await autonomyBook(root)
    expect(autonomy.statusKeys.find(s => s.id === key)?.name).toBe('生命')
    expect(autonomy.managedStatuses.some(s => s.key === key)).toBe(false)
    const { fields } = await knowledgeFields(root)
    expect(fields.some(f => f.path.join('.') === 'self.' + key)).toBe(true)
    expect(fields.some(f => f.path.join('.') === 'public.' + key)).toBe(false)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
