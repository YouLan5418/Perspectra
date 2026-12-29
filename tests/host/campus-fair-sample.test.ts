import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { stateReferences } from '../../apps/host/src/editor/state-references.ts'
import { op, playerControls } from '../../apps/host/src/editor/trial-controls.ts'
import { statusData } from '../../apps/host/src/gameplay/status-state.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

const generate = (target: string) =>
  execFileSync(process.execPath, ['--import', 'tsx', 'examples/gameplay/build-campus-fair.mjs', target], {
    stdio: 'pipe',
    timeout: 60000,
  })
const stamp = 'campus:stamp'
let root: string, source: string, pack: string
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'campus-fair-test-'))
  source = join(root, 'source')
  pack = join(root, 'export')
  generate(source)
  await runEditorCli(['export', source, pack])
}, 90000)

afterAll(() => {
  if (root) rmSync(root, { force: true, recursive: true, maxRetries: 3 })
})

it('refuses existing destinations before writing or modifying any files', () => {
  const path = join(root, 'worldpack.source.json')
  writeFileSync(path, 'keep')
  expect(() => generate(root)).toThrow(/已存在/)
  expect(readFileSync(path, 'utf8')).toBe('keep')
}, 30000)

it('publishes an editable v5 world and keeps the references and native operation across CLI export', async () => {
  for (const path of [source, pack]) {
    const raw = JSON.parse(readFileSync(join(path, 'worldpack.source.json'), 'utf8'))
    expect(raw).toMatchObject({ packId: 'pack:campus-fair', sourceSchemaVersion: 'worldpack-source/v5' })
    const uses = await stateReferences(path, { kind: 'world', id: 'campus-open' })
    expect(uses.stateId).toBe('world.campus-open')
    expect(uses.references.map(row => [row.id, row.access])).toEqual(
      expect.arrayContaining([
        ['opening', 'propose'],
        [stamp, 'read'],
        ['booth', 'read'],
        ['character:companion', 'trigger'],
        ['character:archivist', 'trigger'],
      ]),
    )
    expect(await stateReferences(path, { kind: 'world', id: 'stamped' })).toMatchObject({
      references: [{ id: stamp, access: 'propose' }],
    })
    expect(await stateReferences(path, { kind: 'local', activity: 'booth', id: 'stamps' })).toMatchObject({
      stateId: 'activity.booth.private.stamps',
      references: expect.arrayContaining([expect.objectContaining({ id: 'booth', access: 'propose' })]),
    })
    expect(await runEditorCli(['interactions-draft', path])).toMatchObject({
      draft: { interactions: [{ id: stamp, tool: { presentation: 'native', name: 'stamp_card' } }] },
    })
  }
}, 30000)

it.each(['ordinary', 'bound'])(
  'applies the opening and a single %s stamp through the player menu',
  async mode => {
    const sim = await LensSimulation.open(mode === 'ordinary' ? source : pack)
    const controls = playerControls(sim, sim.playerId)
    const find = async () => (await controls.view()).actions.find(a => op(a) === stamp)
    const start = () =>
      controls.step({
        kind: 'activity',
        request: { activityKey: 'booth', activityId: null, revision: 0, operation: 'start', parameters: {} },
      })
    try {
      expect(await find()).toBeUndefined()
      expect((await sim.statusTruth()).public).toMatchObject({ 'campus-open': false, stamped: false })
      const first = await controls.step({ kind: 'wait' })
      const decisions = first.modelInputs ?? []
      expect(decisions.some(row => row.characterId === 'character:archivist')).toBe(false)
      expect(
        decisions.filter(row => row.characterId === 'character:companion').map(row => row.input.context),
      ).toContainEqual(
        expect.objectContaining({
          statusChanges: expect.arrayContaining([
            expect.objectContaining({ key: 'campus-open', from: false, to: true }),
          ]),
        }),
      )
      expect((await sim.statusTruth()).public).toMatchObject({ 'campus-open': true, stamped: false })
      expect(await find()).toBeDefined()
      if (mode === 'bound') {
        await start()
        expect((await controls.view()).activity?.private).toMatchObject({ variables: { stamps: 0 } })
      }
      await controls.perform(await find(), '开幕后应能盖章')
      const truth = (await sim.statusTruth()).public
      expect(truth).toMatchObject({ 'campus-open': true, stamped: true })
      expect(truth).not.toHaveProperty('stamps')
      const changes = sim
        .events()
        .filter(e => e.eventType === 'status.updated')
        .flatMap(e => statusData(e).changes)
      for (const key of ['campus-open', 'stamped'])
        expect(changes.filter(c => c.key === key).map(c => c.value)).toEqual([false, true])
      expect(
        sim
          .events()
          .filter(
            e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('纸卡上多了一枚银杏叶印。'),
          ),
      ).toHaveLength(1)
      if (mode === 'bound') {
        expect((await controls.view()).activity?.private).toMatchObject({ variables: { stamps: 1 } })
        const booth = (await sim.state()).activities!.find(row => row.activityKey === 'booth')!
        await controls.step({
          kind: 'activity',
          request: {
            activityKey: 'booth',
            activityId: String(booth.id),
            revision: Number(booth.revision),
            operation: 'leave',
            parameters: {},
          },
        })
        // Completed instances remain in the player's history. A new instance must not inherit the mark.
        expect((await controls.view()).activity).toMatchObject({
          active: false,
          phase: 'ended',
          private: { variables: { stamps: 1 } },
        })
        await start()
        const fresh = (await controls.view()).activity
        expect(fresh).toMatchObject({ active: true, private: { variables: { stamps: 0 } } })
        expect(fresh?.id).not.toBe(booth.id)
        expect((await sim.statusTruth()).public).toMatchObject({ stamped: true })
      }
    } finally {
      await sim.close()
    }
  },
  60000,
)
