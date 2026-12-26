import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { fakeModels } from '../support/fake-provider.ts'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

async function play(
  serialScheduling: boolean,
  responders: string[],
  order: 'before' | 'after' | 'alone',
  scope: 'private' | 'direct' | 'self' | 'scene_public',
) {
  const root = mkdtempSync(join(tmpdir(), 'response-scope-'))
  const packPath = join(root, 'pack')
  const dataDirectory = join(root, 'save')
  writeFixture(packPath, 'launcher-demo')
  const entry = 'scripts/gameplay.cjs'
  writeFileSync(join(packPath, entry), readFileSync('examples/gameplay/investigation.cjs', 'utf8'))
  const file = join(packPath, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.scripts = { gameplay: { entry, config: { energy: 2 }, responders: { 'investigation:search': responders } } }
  manifest.plugins = {}
  manifest.assetFiles = [entry]
  writeFileSync(file, JSON.stringify(manifest))
  const actors: string[] = []
  const seen = new Map<string, string>()
  let runtime: WorldHostRuntime | undefined
  try {
    runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      serialScheduling,
      models: fakeModels('http://127.0.0.1:1/api/chat', 'openai', 'fixture'),
      plugins: {
        llm: {
          id: 'listener-test',
          version: '1',
          open: async () => ({
            send: async (id, call, context) => {
              seen.set(id, JSON.stringify({ call, context }))
              actors.push(id)
              return { decision: 'abstain' }
            },
          }),
        },
      },
    })
    const option = projectPlayerView(await runtime.state()).actions.find(
      row => (row.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'investigation:search',
    )!
    expect(option).toBeDefined()
    const speech = {
      text: '这里有封信。',
      scope,
      addresseeIds: scope === 'private' || scope === 'direct' ? ['character:companion'] : [],
    }
    const state =
      order === 'alone'
        ? await runtime.submit('/act speak ' + JSON.stringify(speech))
        : await runtime.perform(option.action, { speech, order })
    expect(state.error).toBe(false)
    const store = new WorldStore(join(dataDirectory, 'world.sqlite'))
    try {
      const outcomes = store
        .readEvents(runtime.address)
        .filter(row => row.eventType === 'action.resolved')
        .map(row => row.data as WorldJsonObject)
        .filter(row => row.sourceRole === 'player')
      expect(outcomes.map(row => row.accepted)).toEqual(order === 'alone' ? [true] : [true, true])
      if (scope === 'private' || scope === 'direct') {
        expect(seen.get('character:companion')).toContain(speech.text)
        expect(seen.get('character:friend') ?? '').not.toContain(speech.text)
        const bystander = store
          .readEvents(runtime.address)
          .filter(row => row.eventType === 'observation.upsert')
          .map(row => (row.data as WorldJsonObject).value as WorldJsonObject)
          .filter(row => row?.observerId === 'character:friend')
          .map(row => row.content as WorldJsonObject)
          .filter(content => content?.contentVisibility === 'occurrence_only')
        expect(bystander).toHaveLength(scope === 'private' ? 1 : 0)
      }
    } finally {
      store.close()
    }
    return actors.sort()
  } finally {
    await runtime?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

it.each([false, true])(
  'preserves the difference between a private occurrence and direct speech alone (serial=%s)',
  async serial => {
    expect(await play(serial, [], 'alone', 'direct')).toEqual(['character:companion'])
    expect(await play(serial, [], 'alone', 'private')).toEqual(['character:companion', 'character:friend'])
  },
  60000,
)
it.each([false, true])(
  'keeps the responder scope of each step in both orders (serial=%s)',
  async serial => {
    for (const order of ['before', 'after'] as const) {
      expect.soft(await play(serial, [], order, 'self')).toEqual([])
      expect.soft(await play(serial, [], order, 'direct')).toEqual(['character:companion'])
      expect
        .soft(await play(serial, ['character:friend'], order, 'direct'))
        .toEqual(['character:companion', 'character:friend'])
      // A bystander sees that private speech occurred, unlike direct speech. Never share its text.
      expect.soft(await play(serial, [], order, 'private')).toEqual(['character:companion', 'character:friend'])
      expect
        .soft(await play(serial, ['character:friend'], order, 'private'))
        .toEqual(['character:companion', 'character:friend'])
      expect
        .soft(await play(serial, ['character:friend'], order, 'scene_public'))
        .toEqual(['character:companion', 'character:friend'])
    }
  },
  60000,
)
