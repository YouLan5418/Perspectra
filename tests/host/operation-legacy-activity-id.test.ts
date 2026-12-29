import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import type { OperationGrantBook } from '../../apps/host/src/editor/operation-grants.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { runtimeCapabilities } from '../../apps/host/src/runtime/creator-capabilities.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { ScriptedModel } from '../../packages/providers/src/scripted-model/index.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const id = 'investigation:search'
const player = 'character:player'
const grants = { characters: { [player]: { allow: [id] } } }
const availability = { scope: 'activity', access: 'assigned' }

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'legacy-activity-id-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const pack = join(root, 'pack')
  writeFixture(pack, 'investigation')
  // Legacy SDK operations can depend on a local control without adopting the control's name.
  const script = join(pack, 'scripts/gameplay.cjs')
  writeFileSync(
    script,
    readFileSync(script, 'utf8') +
      `
const search = module.exports.operations.find(op => op.id === 'investigation:search')
search.activity = { key: 'investigation-site', operationId: 'search' }
search.availability = { scope: 'activity', access: 'assigned' }
module.exports.activities = [{
  key: 'investigation-site', title: '现场调查',
  operations: [{ id: 'search', label: '调查现场', requiresTurn: true, quick: false, schema: search.argumentSchema }],
  resultSchema: search.resultSchema,
  formatResult: () => '调查完毕。',
  initialize({ playerId, participantIds, activityId }) {
    const participants = [playerId, ...participantIds]
    return {
      id: activityId, participants, revision: 1,
      game: { active: true, phase: 'searching', turn: playerId, round: 1, public: {}, internal: {},
        private: Object.fromEntries(participants.map(id => [id, {}])) }
    }
  }
}]
`,
  )
  const manifest = join(pack, 'worldpack.source.json')
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), operationGrants: grants }))
  return { root, pack }
}

it('lists the registered business ID for a legacy activity operation in the authoring catalog and CLI', async () => {
  const { pack } = fixture()
  const { entries } = await projectCapabilities(pack)
  const book = (await runEditorCli(['operation-grants', pack])) as OperationGrantBook
  expect(book.operationGrants).toEqual(grants)
  expect.soft(book.operations.some(op => op.id === 'activity:investigation-site:search')).toBe(false)
  expect.soft((await autonomyBook(pack)).operations.map(op => op.id)).toContain(id)
  expect
    .soft(entries.filter(row => row.operationRef?.id === id))
    .toMatchObject([{ kind: 'operation', operationKind: 'activity', operationRef: { id, version: 1 }, availability }])
  expect(book.operations.filter(row => row.id === id)).toMatchObject([
    { id, version: 1, kind: 'activity', availability, modes: [] },
  ])
})

it('retains assigned and unassigned legacy activity operations in role inspection outside the activity', async () => {
  const { root, pack } = fixture()
  const model = new ScriptedModel()
  const runtime = await WorldHostRuntime.create({
    packPath: pack,
    dataDirectory: join(root, 'data'),
    models: model.models,
    composition: assembleRoleplay({ llmTransport: model.provider }),
  })
  onTestFinished(() => runtime.close())
  for (const characterId of [player, 'character:cheng']) {
    const snapshot = runtime.creatorInspection({ characterId })
    const projection = snapshot.character?.operationProjection
    expect(projection?.sealed).toBe(true)
    expect.soft(snapshot.runtimeCapabilities?.filter(op => op.id === 'operation/' + id)).toHaveLength(1)
    expect(projection?.registered.some(op => op.id === 'activity:investigation-site:search')).toBe(false)
    expect
      .soft(projection?.registered.filter(row => row.id === id))
      .toMatchObject([{ id, version: 1, scope: 'activity', access: 'assigned', granted: characterId === player }])
    expect(projection?.candidates?.operations.some(row => row.id === id) ?? false).toBe(false)
  }
  // Native gameplay hosts receive the selected action list from their own adapter. These rows
  // exercise its projection with the full business ID, even while a local control shares the name.
  const mounted = runtime.creatorInspection().runtimeCapabilities!.filter(row => row.kind === 'operation')
  const live = runtimeCapabilities({
    mounted,
    modules: {},
    bound: [],
    queries: [],
    activities: [],
    content: undefined,
    playerFeed: false,
    worldEvents: false,
    activityViews: [{ activityKey: 'investigation-site', game: { active: true } }],
    actions: [{ actionType: 'interact', actionVersion: 2, interactions: [{ definitionRef: { id, version: 1 } }] }],
  })
  expect(live.find(row => row.id === 'operation/' + id)?.offeredToPlayer).toBe(true)
  expect(live.find(row => row.id === 'operation/investigation-site/activity:search')?.offeredToPlayer).toBe(false)
})

it('round-trips the legacy business ID in a staged export and CLI grant save', async () => {
  const { root, pack } = fixture()
  const { directory } = await exportProject(pack, join(root, 'export'))
  const book = (await runEditorCli(['operation-grants', directory])) as OperationGrantBook
  expect(book.operationGrants).toEqual(grants)
  const update = { characters: { [player]: { deny: [id] } } }
  const request = join(root, 'request.json')
  writeFileSync(request, JSON.stringify({ base: book.base, operationGrants: update }))
  const saved = (await runEditorCli(['operation-grants-save', directory, request])) as OperationGrantBook
  expect(saved.operationGrants).toEqual(update)
  expect(await runEditorCli(['operation-grants', directory])).toEqual(saved)
})
