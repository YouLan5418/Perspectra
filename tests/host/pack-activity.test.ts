import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { sourcesMatching } from '../support/authorized-sources.ts'
import type { Server } from 'node:http'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jevPublicationAudit } from '../../packages/jev-audit/src/index.ts'
import { playerRoundNumber, brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { CharacterViewBuilder, WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime, type WorldHostOptions } from '../../apps/host/src/runtime/world-runtime.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { characterRequest } from '../../packages/providers/src/chat/character-context-text.ts'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { ChoiceSequence } from '../../packages/providers/src/chat/tool-catalog.ts'
import { validateAndBind } from '../../apps/host/src/runtime/decision-format.ts'
import type { ActivityRequest } from '@perspectra/sdk/contracts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const inputFromWire = useModelInput()

const roots: string[] = [],
  servers: Server[] = [],
  runtimes: WorldHostRuntime[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const runtime of runtimes.splice(0)) await runtime.close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(done => server.close(() => done()))
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
})
type Decision = (input: WorldJsonObject) => unknown | Promise<unknown>
async function fixture(
  decide: Decision = () => ({ decision: 'abstain' }),
  transform = (s: string) => s,
  packDirectory = packFixture('ai-girls-awaken-v10'),
  provider: 'ollama' | 'local' = 'ollama',
  extra: Partial<WorldHostOptions> = {},
  configurePack?: (pack: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'activity-test-'))
  roots.push(root)
  const pack = join(root, 'pack'),
    data = join(root, 'data')
  cpSync(resolve(packDirectory), pack, { recursive: true })
  mkdirSync(data)
  const file = join(pack, 'scripts/activity.js')
  writeFileSync(
    file,
    transform(
      readFileSync(file, 'utf8')
        .replace('internal: { answer }', 'internal: { answer: 73 }')
        .replace('const answer = 1 + Math.floor(Math.random() * 100);', 'const answer = 73;')
        .replace(
          'private: { [playerId]: {}, [npcId]: {} }',
          "private: { [playerId]: { secret:'player-only' }, [npcId]: { secret:'npc-only' } }",
        ),
    ),
  )
  const inputs: WorldJsonObject[] = [],
    schemas: WorldJsonObject[] = []
  const server = createChatServer((req, res) => {
    let body = ''
    req.on('data', chunk => {
      body += String(chunk)
    })
    req.on('end', () => {
      void (async () => {
        const wire = JSON.parse(body),
          input = inputFromWire(wire) as WorldJsonObject
        inputs.push(input)
        schemas.push(wire.format ?? wire.tools[0].function.parameters)
        try {
          const value = await decide(input)
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify(
              provider === 'local'
                ? {
                    choices: [
                      {
                        message: {
                          tool_calls: [{ function: { name: 'submit_actions', arguments: JSON.stringify(value) } }],
                        },
                      },
                    ],
                  }
                : { message: { content: JSON.stringify(value) } },
            ),
          )
        } catch {
          res.writeHead(503)
          res.end('fixture unavailable')
        }
      })()
    })
  })
  servers.push(server)
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no endpoint')
  const options = {
    packPath: pack,
    dataDirectory: data,
    models: fakeModels('http://127.0.0.1:' + address.port + '/v1/chat/completions'),
    timeoutMs: 5000,
    ...extra,
  }
  configurePack?.(pack)
  const runtime = await WorldHostRuntime.create(options)
  runtimes.push(runtime)
  const state = () => {
    const store = new WorldStore(join(data, 'world.sqlite'))
    try {
      return store.readEvents(runtime.address)
    } finally {
      store.close()
    }
  }
  return { runtime, options, inputs, schemas, events: state, data, pack }
}
function request(
  state: { activity?: WorldJsonObject },
  operation: string,
  parameters: WorldJsonObject = {},
): ActivityRequest {
  return {
    activityId: state.activity?.id as string | null,
    revision: Number(state.activity?.revision),
    operation,
    parameters,
    requestId: randomUUID(),
  }
}
it('reopens the same save with the finished activity and starts a new instance', async () => {
  const f = await fixture()
  const first = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
  const ended = await f.runtime.activityAction(request(first, 'quit'))
  expect(ended.activity).toMatchObject({ id: first.activity!.id, game: { active: false } })
  await f.runtime.close()
  const committed = f.events()
  const reopened = await WorldHostRuntime.create(f.options)
  runtimes.push(reopened)
  const state = await reopened.state()
  expect(state.activity).toEqual(ended.activity)
  expect(f.events()).toEqual(committed)
  await expect(reopened.activityAction(request(state, 'start'))).rejects.toThrow('开始请求失效')
  const restarted = await reopened.activityAction({
    ...request(state, 'start'),
    activityId: null,
    revision: 0,
  })
  expect(restarted.activity).toMatchObject({ game: { active: true } })
  expect(restarted.activity!.id).not.toBe(ended.activity!.id)
  expect(f.events().slice(0, committed.length)).toEqual(committed)
})

function action(input: WorldJsonObject, operation = 'guess', value = 50) {
  const context = input.context as WorldJsonObject,
    activity = context.activity as WorldJsonObject
  return {
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'character', id: 'character:gpt' },
      bindingId: activity.id,
      definitionRef: { id: 'activity:' + operation, version: 1 },
      arguments: { activityId: activity.id, revision: activity.revision, ...(operation === 'guess' ? { value } : {}) },
    },
  }
}
describe('creator activity and host escape', () => {
  it('rejects an expanded activity choice after a revision change and after closure without any commit', async () => {
    const f = await fixture()
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const actor = 'character:player'
    const activity = start.activity!
    const parameters = {
      targetRef: { kind: 'character', id: actor },
      definitionRef: { id: 'activity:guess', version: 1 },
      bindingId: activity.id!,
      arguments: { activityId: activity.id!, revision: activity.revision!, value: 50 },
    }
    const call = prepareToolCall(
      {
        toolProtocolMode: 'native_multi',
        continuation: false,
        context: {
          activity,
          character: { characterId: actor },
          affordances: [{ actionType: 'interact', interactions: [parameters] }],
        },
      },
      new ChoiceSequence(),
      { frozen: true, numbered: false },
    )
    const raw = { ops: [{ kind: 'world_action', actionType: 'interact', parameters: { choice: 1 } }] }
    const [expanded] = validateAndBind(call, raw).ops as WorldJsonObject[]
    expect(expanded!.parameters).toEqual(parameters)
    const stale = { actionType: 'interact' as const, parameters: expanded!.parameters as WorldJsonObject }
    const next = await f.runtime.activityAction(request(start, 'pass'))
    expect(next.activity!.revision).toBe(2)
    const before = f.events()
    await expect(f.runtime.perform(stale)).rejects.toThrow(/失效/u)
    expect(f.events()).toEqual(before)
    const closed = await f.runtime.activityAction(request(next, 'quit'))
    expect(closed.activity).toMatchObject({ game: { active: false } })
    const after = f.events()
    expect((await f.runtime.perform(stale)).notice).toContain('活动请求已失效')
    expect(f.events()).toEqual(after)
  })
  it('selects knowledge from only the active participant activity view, never internal or other private data', async () => {
    const fields = (properties: WorldJsonObject): WorldJsonObject => ({
      type: 'object',
      required: Object.keys(properties),
      properties,
    })
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s => s,
      packFixture('ai-girls-awaken-v10'),
      'ollama',
      {},
      pack => {
        const source = JSON.parse(readFileSync(join(pack, 'worldpack.source.json'), 'utf8'))
        const entries = [
          { id: 'own', game: fields({ private: fields({ secret: { const: 'npc-only' } }) }) },
          { id: 'foreign', game: fields({ private: fields({ secret: { const: 'player-only' } }) }) },
          { id: 'internal', game: fields({ internal: fields({ answer: { const: 73 } }) }) },
        ]
        const documents = entries.map(({ id }) => ({
          documentId: 'document:' + id,
          contentRef: id + '.md',
          usage: 'world_context',
          audience: 'public',
        }))
        for (const { id } of entries) writeFileSync(join(pack, id + '.md'), '材料-' + id)
        writeFileSync(
          join(pack, 'knowledge-conditions.documents.json'),
          JSON.stringify({ schemaVersion: 'worldpack-documents/v2', documents }),
        )
        writeFileSync(
          join(pack, 'knowledge.json'),
          JSON.stringify({
            maximumCharacters: 1000,
            entries: entries.map(({ id, game }) => ({
              documentId: 'document:' + id,
              constant: true,
              keywords: [],
              priority: 10,
              when: fields({ activity: fields({ activityKey: { const: 'default' }, game }) }),
            })),
          }),
        )
        source.documentFiles = [...(source.documentFiles ?? []), 'knowledge-conditions.documents.json']
        source.markdownFiles = [...(source.markdownFiles ?? []), ...entries.map(({ id }) => id + '.md')]
        source.assetFiles = [...(source.assetFiles ?? []), 'knowledge.json']
        writeFileSync(join(pack, 'worldpack.source.json'), JSON.stringify(source))
      },
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await f.runtime.activityAction(request(start, 'pass'))
    expect(f.inputs).toHaveLength(1)
    const visible = f.inputs[0]!.context as WorldJsonObject
    expect((visible.activity as WorldJsonObject).activityKey).toBe('default')
    expect(((visible.knowledge as WorldJsonObject).entries as WorldJsonObject[]).map(row => row.documentId)).toEqual([
      'document:own',
    ])
    expect(JSON.stringify(visible)).not.toContain('player-only')
    expect(JSON.stringify(visible)).not.toContain('材料-internal')
    await f.runtime.activityAction(request(await f.runtime.state(), 'quit'))
    await f.runtime.submit('继续聊聊。')
    expect(f.inputs.length).toBeGreaterThan(1)
    for (const input of f.inputs.slice(1)) {
      const context = input.context as WorldJsonObject
      expect(context.activity).toBeUndefined()
      expect((context.knowledge as WorldJsonObject).entries).toEqual([])
    }
  })
  it.each(['ollama', 'local'] as const)(
    'retries malformed activity output once with %s without executing or publishing it twice',
    async provider => {
      let calls = 0
      const f = await fixture(
        input =>
          input.continuation
            ? { decision: 'abstain' }
            : ++calls === 1
              ? {
                  ...action(input),
                  speech: '未执行的猜测',
                  parameters: {
                    ...action(input).parameters,
                    definitionRef: { ...action(input).parameters.definitionRef, version: '1' },
                    arguments: {
                      ...action(input).parameters.arguments,
                      revision: String(action(input).parameters.arguments.revision),
                    },
                  },
                }
              : action(input),
        s => s,
        packFixture('ai-girls-awaken-v10'),
        provider,
      )
      const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
      const after = await f.runtime.activityAction(request(start, 'pass'))
      expect(calls).toBe(2)
      expect(after.activity?.revision).toBe(3)
      expect((after.activity!.game as WorldJsonObject).turn).toBe('character:player')
      expect(f.events().filter(e => e.eventType === 'activity.updated')).toHaveLength(3)
      expect(JSON.stringify(after.transcript)).not.toContain('未执行的猜测')
      expect(f.inputs[0]).toEqual(f.inputs[1])
      const properties = f.schemas[1]!.properties as WorldJsonObject
      expect(properties).not.toHaveProperty('speech')
      const parameters = properties.parameters as WorldJsonObject
      expect(parameters).not.toHaveProperty('oneOf')
      const fields = parameters.properties as WorldJsonObject
      expect(((fields.definitionRef as WorldJsonObject).properties as WorldJsonObject).version).toEqual({
        type: 'integer',
        minimum: 1,
        maximum: 1,
      })
      expect(
        (((fields.arguments as WorldJsonObject).properties as WorldJsonObject).revision as WorldJsonObject).const,
      ).toBeUndefined()
    },
  )

  it('feeds an activity the newest authorized observations after a long conversation', async () => {
    const f = await fixture()
    for (let i = 0; i < 10; i++) await f.runtime.submit('活动之前的第' + i + '条交流。')
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await f.runtime.activityAction(request(start, 'pass'))
    const input = f.inputs.at(-1)!,
      context = input.context as WorldJsonObject
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      const head = store.head(f.runtime.address).headSeq
      const observations = new CharacterViewBuilder(store).rebuildAt(
        f.runtime.address,
        brandId('character:gpt', 'CharacterId'),
        head,
      ).observations
      const expected = observations
        .toSorted((left, right) => left.sourceSeq - right.sourceSeq)
        .slice(-8)
        .map(o => o.value)
      expect(context.stimulus).toEqual(characterRequest({ context: { stimulus: expected } }).context.stimulus)
      expect(JSON.stringify(context.stimulus)).toContain('第9条交流')
    } finally {
      store.close()
    }
  }, 90_000) // Ten full interaction rounds exceed 30s on hosted Windows SQLite.

  it('commits alternating turns, hides internal/private state, and restores original capabilities on completion', async () => {
    const f = await fixture(input => (input.continuation ? { decision: 'abstain' } : action(input)))
    const started = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect(f.inputs).toHaveLength(0)
    expect(started.availableActions?.some(a => a.actionType === 'move')).toBe(false)
    expect(JSON.stringify(started.activity)).not.toContain('answer')
    expect(JSON.stringify(started.activity)).not.toContain('npc-only')
    const first = request(started, 'pass')
    const next = await f.runtime.activityAction(first)
    expect(next.activity?.revision).toBe(3)
    expect((next.activity!.game as WorldJsonObject).turn).toBe('character:player')
    expect(f.inputs).toHaveLength(2)
    expect(JSON.stringify(f.inputs)).not.toContain('player-only')
    expect(JSON.stringify(f.inputs)).not.toContain('"answer"')
    expect(JSON.stringify(f.inputs)).toContain('npc-only')
    const head = next.debug.headSeq
    expect((await f.runtime.activityAction(first)).debug.headSeq).toBe(head)
    expect(f.inputs).toHaveLength(2)
    const end = await f.runtime.activityAction(request(next, 'guess', { value: 73 }))
    expect((end.activity!.game as WorldJsonObject).active).toBe(false)
    expect(end.availableActions?.some(a => a.actionType === 'move')).toBe(true)
    expect(end.transcript.some(l => l.text.includes('猜中了'))).toBe(true)
    expect(f.events().filter(e => e.eventType === 'activity.updated')).toHaveLength(4)
  })
  it('keeps speech independent from action turns and rejects stale, mixed and direct bypasses without changes', async () => {
    const f = await fixture()
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const spoken = await f.runtime.submit('我先想一想。')
    expect(f.inputs).toHaveLength(1)
    expect(spoken.activity?.revision).toBe(start.activity?.revision)
    expect((spoken.activity!.game as WorldJsonObject).turn).toBe('character:player')
    const pending = await f.runtime.activityAction(request(spoken, 'pass'))
    expect((pending.activity!.game as WorldJsonObject).turn).toBe('character:gpt')
    const before = pending.debug.headSeq
    await expect(f.runtime.activityAction(request(pending, 'guess', { value: 10 }))).rejects.toThrow(/轮到/u)
    await expect(f.runtime.activityAction(request(start, 'guess', { value: 10 }))).rejects.toThrow(/失效/u)
    await expect(
      f.runtime.perform({ actionType: 'move', parameters: { locationId: 'location:living-room' } }),
    ).rejects.toThrow()
    await expect(f.runtime.activityAction(request(pending, 'quit', { narration: '非法' }))).rejects.toThrow(/参数/u)
    expect((await f.runtime.state()).debug.headSeq).toBe(before)
    expect(f.inputs).toHaveLength(2)
  })
  it('rejects the whole model output and keeps abstain separate from a committed pass', async () => {
    const f = await fixture(input => ({ ...action(input), speech: '非法混合', narration: '顺便拿起牌' }))
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const after = await f.runtime.activityAction(request(start, 'pass'))
    expect(after.activity?.revision).toBe(2)
    expect((after.activity!.game as WorldJsonObject).turn).toBe('character:gpt')
    expect(f.events().filter(e => e.eventType === 'activity.updated')).toHaveLength(2)
    expect(JSON.stringify(after.transcript)).not.toContain('非法混合')
    expect(f.inputs).toHaveLength(2)
    const g = await fixture(input => (input.continuation ? { decision: 'abstain' } : action(input, 'pass')))
    const gstart = await g.runtime.activityAction(request(await g.runtime.state(), 'start'))
    const gafter = await g.runtime.activityAction(request(gstart, 'pass'))
    expect(gafter.activity?.revision, gafter.notice).toBe(3)
  })
  it('does not switch turns or publish a game result when the transaction fails', async () => {
    const f = await fixture(),
      before = (await f.runtime.state()).debug.headSeq
    const original = WorldStore.prototype.commitRound
    vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(function (this: WorldStore, r) {
      if (r.events.some(e => e.eventType === 'activity.updated')) {
        const injected = new WorldStore(join(f.data, 'world.sqlite'), {
          hit(point) {
            if (point === 'store.after-event-insert') throw new Error('fixture commit failed')
          },
        })
        return original.call(injected, r).finally(() => injected.close())
      }
      return original.call(this, r)
    })
    await expect(f.runtime.activityAction(request(await f.runtime.state(), 'start'))).rejects.toThrow(
      'fixture commit failed',
    )
    expect((await f.runtime.state()).activity?.id).toBe(null)
    expect((await f.runtime.state()).debug.headSeq).toBe(before)
  })
  it('restores the committed turn and observations before any role is awakened', async () => {
    const f = await fixture()
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const pending = await f.runtime.activityAction(request(start, 'pass'))
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      const view = new CharacterViewBuilder(store).rebuildAt(
        f.runtime.address,
        brandId('character:gpt', 'CharacterId'),
        store.head(f.runtime.address).headSeq,
      )
      expect(view.observations.some(o => JSON.stringify(o.value).includes('主动让出'))).toBe(true)
      const other = new CharacterViewBuilder(store).rebuildAt(
        f.runtime.address,
        brandId('character:claude', 'CharacterId'),
        store.head(f.runtime.address).headSeq,
      )
      expect(JSON.stringify(other.observations)).not.toContain('主动让出')
    } finally {
      store.close()
    }
    await f.runtime.close()
    runtimes.splice(runtimes.indexOf(f.runtime), 1)
    const restored = await WorldHostRuntime.create(f.options)
    runtimes.push(restored)
    expect((await restored.state()).activity).toEqual(pending.activity)
    expect(f.inputs).toHaveLength(1)
    await restored.escape()
    expect((await restored.state()).availableActions?.some(a => a.actionType === 'move')).toBe(true)
  })
  it('host escape bypasses creator policy and exit rules, works while paused, and remains idempotent', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s =>
        s
          .replace("operations: ['guess', 'pass', 'quit']", 'operations: []')
          .replace('const game = JSON.parse(JSON.stringify(state.game));', "throw new Error('creator denies exit');"),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect(start.activity?.options).toEqual([])
    await f.runtime.pause()
    const escaped = await f.runtime.escape()
    expect(escaped.paused).toBe(false)
    expect((escaped.activity!.game as WorldJsonObject).phase).toBe('host-aborted')
    expect(escaped.availableActions?.some(a => a.actionType === 'move')).toBe(true)
    expect((await f.runtime.escape()).debug.headSeq).toBe(escaped.debug.headSeq)
    expect(f.inputs).toHaveLength(0)
  })
  it('can escape after the creator policy itself fails without waiting on stuck work', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s => s.replace('policy() {', "policy(view) { if (view.revision > 1) throw new Error('creator policy failed');"),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await expect(f.runtime.activityAction(request(start, 'pass'))).rejects.toMatchObject({
      name: 'PluginFault',
      pluginId: 'official-activities',
      operation: 'policy',
    })
    const escaped = await f.runtime.escape()
    expect((escaped.activity!.game as WorldJsonObject).phase).toBe('host-aborted')
    expect(escaped.availableActions?.some(a => a.actionType === 'move')).toBe(true)
    expect(f.inputs).toHaveLength(0)
  })
  it('cancels a pending model call before escaping and cannot commit its late output', async () => {
    let entered!: () => void, release!: () => void
    const enteredPromise = new Promise<void>(r => {
        entered = r
      }),
      releasePromise = new Promise<void>(r => {
        release = r
      })
    const f = await fixture(async input => {
      entered()
      await releasePromise
      return action(input)
    })
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const pending = f.runtime.activityAction(request(start, 'pass'))
    await enteredPromise
    const escaped = await f.runtime.escape()
    expect((escaped.activity!.game as WorldJsonObject).active).toBe(false)
    release()
    await pending
    expect(f.events().filter(e => e.eventType === 'activity.updated')).toHaveLength(3)
    expect(
      f.events().some(e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'guess'),
    ).toBe(false)
  }, 15000)

  it('records authorized experience without waking a model and recalls it after host escape', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s => s.replace('return view.game.active &&', 'return false &&'),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    expect(f.inputs).toHaveLength(0)
    await f.runtime.escape()
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    const memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), store)
    try {
      const recalled = sourcesMatching(
        memory,
        f.runtime.address,
        brandId('character:gpt', 'CharacterId'),
        '偏小',
        store.head(f.runtime.address).headSeq,
      )
      expect(recalled.some(m => m.text.includes('猜了10') && m.text.includes('偏小'))).toBe(true)
      expect(JSON.stringify(recalled)).not.toContain('"answer"')
      expect(
        sourcesMatching(
          memory,
          f.runtime.address,
          brandId('character:claude', 'CharacterId'),
          '偏小',
          store.head(f.runtime.address).headSeq,
        ),
      ).toEqual([])
    } finally {
      memory.close()
      store.close()
    }
  })
  it('keeps a self-only player result out of other participants authorized sources', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s =>
        s
          .replace(
            "return { game, description, audience: 'participants' };",
            "return { game, description: '仅玩家收到的私密反馈', audience: 'self' };",
          )
          .replace('return view.game.active &&', 'return false &&'),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    expect(f.inputs).toHaveLength(0)
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      const head = store.head(f.runtime.address).headSeq,
        builder = new CharacterViewBuilder(store)
      expect(
        JSON.stringify(
          builder.rebuildAt(f.runtime.address, brandId('character:player', 'CharacterId'), head).observations,
        ),
      ).toContain('仅玩家收到的私密反馈')
      expect(
        JSON.stringify(
          builder.rebuildAt(f.runtime.address, brandId('character:gpt', 'CharacterId'), head).observations,
        ),
      ).not.toContain('仅玩家收到的私密反馈')
      await f.runtime.activityAction(request(await f.runtime.state(), 'quit'))
      const closed = builder.rebuildAt(
        f.runtime.address,
        brandId('character:gpt', 'CharacterId'),
        store.head(f.runtime.address).headSeq,
      )
      expect(JSON.stringify(closed.observations)).not.toContain('"active":false')
    } finally {
      store.close()
    }
  })
  it('does not turn a technical model failure into a pass', async () => {
    const f = await fixture(() => {
      throw new Error('provider unavailable')
    })
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const after = await f.runtime.activityAction(request(start, 'pass'))
    expect(after.error).toBe(true)
    expect(after.activity?.revision).toBe(2)
    expect((after.activity!.game as WorldJsonObject).turn).toBe('character:gpt')
    expect(
      f.events().filter(e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'pass'),
    ).toHaveLength(1)
    await f.runtime.escape()
  })
  it('groups free speech and a world move inside an activity before the settlement marker', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s => s.replace('narration: false, move: false', 'narration: false, move: true'),
    )
    await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const before = f.events()
    const initial = before.at(-1)!.seq
    const base = playerRoundNumber(before, initial, false).round
    let prefix: ReturnType<typeof f.events> | undefined
    const progress = Object.assign(() => {}, {
      step(index: number, status: string) {
        if (index === 1 && status === 'committed') prefix = f.events()
      },
    })
    const result = await f.runtime.perform(
      { actionType: 'move', parameters: { locationId: 'location:living-room' } },
      { speech: { text: '我去客厅。', scope: 'scene_public', addresseeIds: [] }, order: 'before' },
      'speech-move',
      progress,
    )
    expect(result.world.currentScene?.locationName).toBe('客厅')
    const actions = prefix!.filter(
      e => e.seq > initial && e.eventType === 'action.resolved' && (e.data as WorldJsonObject).sourceRole === 'player',
    )
    expect(new Set(actions.map(e => e.transactionId)).size).toBe(2)
    expect(playerRoundNumber(prefix!, initial, false)).toEqual({ round: base + 1, turnCommits: 2 })
    expect(playerRoundNumber(prefix!, prefix!.at(-1)!.seq, false)).toEqual({ round: base + 1, turnCommits: 0 })
  })
  it('allows a creator-permitted world move and preserves Rulebook constraints', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s => s.replace('narration: false, move: false', 'narration: false, move: true'),
    )
    await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect((await f.runtime.state()).availableActions?.some(a => a.actionType === 'move')).toBe(true)
    await expect(
      f.runtime.perform({ actionType: 'move', parameters: { locationId: 'location:missing' } }),
    ).rejects.toThrow()
    const moved = await f.runtime.perform({ actionType: 'move', parameters: { locationId: 'location:living-room' } })
    expect(moved.world.currentScene?.locationName).toBe('客厅')
    expect(moved.activity?.revision).toBe(1)
    expect(f.inputs).toHaveLength(0)
  })
  it('routes the public gateway through the real Core and rejects invented moves without committing facts', async () => {
    const f = await fixture(),
      token = 'd'.repeat(64)
    const server = createHostServer(f.runtime, token)
    servers.push(server)
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no endpoint')
    const url = 'http://127.0.0.1:' + address.port
    const send = (optionId: string, actionId: string) =>
      fetch(url + '/frontend-api/v1/action', {
        method: 'POST',
        headers: { 'x-playtest-token': token, 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: 'request:' + actionId,
          actionId,
          operation: 'perform',
          payload: { optionId },
        }),
      })
    const before = f.events().length
    expect((await send('move:location:missing', 'invalid')).status).toBe(400)
    expect(f.events()).toHaveLength(before)
    const response = await send('move:location:living-room', 'move')
    expect(response.status).toBe(200)
    const view = await response.json()
    expect(view.scene.locationName).toBe('客厅')
    expect(view).not.toHaveProperty('debug')
    const committed = f.events().length
    expect(committed).toBeGreaterThan(before)
    expect(await (await send('move:location:living-room', 'move')).json()).toEqual(view)
    expect(f.events()).toHaveLength(committed)
    expect((await send('move:location:bedroom', 'return')).status).toBe(200)
    await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const blocked = f.events().length
    expect((await send('move:location:living-room', 'blocked')).status).toBe(400)
    expect(f.events()).toHaveLength(blocked)
  })

  it('serves escape in the host frame and protects the override endpoint', async () => {
    const f = await fixture(),
      token = 'b'.repeat(64),
      web = await import('../../apps/host/src/runtime/pack-frontend.ts')
    const server = createHostServer(f.runtime, token, await web.loadPackWeb(f.pack))
    servers.push(server)
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no endpoint')
    const url = 'http://127.0.0.1:' + address.port
    const outer = await fetch(url),
      inner = await fetch(url + '/frontend/default.html')
    expect(outer.headers.get('content-security-policy')).toContain('frame-src ' + url + '/frontend/')
    expect(inner.headers.get('x-frame-options')).toBeNull()
    expect(inner.headers.get('content-security-policy')).toContain('frame-ancestors ' + url)
    const page = await outer.text()
    expect(page).toContain('id="escape"')
    // Only the trusted host owns override controls and the Core token.
    expect(page).toContain('sandbox="allow-scripts"')
    expect(await inner.text()).not.toContain('id="escape"')
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const denied = await fetch(url + '/api/escape', { method: 'POST' })
    expect(denied.status).toBe(401)
    await denied.text()
    expect((await f.runtime.state()).activity?.revision).toBe(start.activity?.revision)
    const response = await fetch(url + '/api/escape', { method: 'POST', headers: { 'x-playtest-token': token } })
    expect(response.status).toBe(200)
    expect((await response.json()).activity.game.active).toBe(false)
  }, 60_000) // Includes host asset loading, HTTP requests and committed escape.
})

function activityOperation(input: WorldJsonObject, id: string, parameters: WorldJsonObject = {}) {
  const context = input.context as WorldJsonObject,
    activity = context.activity as WorldJsonObject
  return {
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'character', id: (context.character as WorldJsonObject).characterId },
      bindingId: activity.id,
      definitionRef: { id: 'activity:' + id, version: 1 },
      arguments: { activityId: activity.id, revision: activity.revision, ...parameters },
    },
  }
}
const hostedPack = packFixture('ai-girls-hosted-guess')
describe('script-defined participants and moderator judgement', () => {
  const decide = (input: WorldJsonObject) => {
    if (input.continuation) return { decision: 'abstain' }
    const game = ((input.context as WorldJsonObject).activity as WorldJsonObject).game as WorldJsonObject
    if (game.phase === 'opening') return activityOperation(input, 'open')
    if (game.phase === 'judging') return activityOperation(input, 'judge', { verdict: '偏小' })
    return activityOperation(input, 'guess', { value: 50 })
  }
  it('runs host → guesser → host without exposing the host answer to guessers or other roles', async () => {
    const f = await fixture(decide, s => s, hostedPack)
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect(start.activity?.participants).toEqual(['character:player', 'character:gpt', 'character:claude'])
    expect((start.activity!.game as WorldJsonObject).turn).toBe('character:player')
    expect(JSON.stringify(start.activity)).not.toContain('"answer"')
    expect(f.inputs).toHaveLength(2)
    const after = await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    expect(after.activity?.revision).toBe(6)
    expect((after.activity!.game as WorldJsonObject).turn).toBe('character:player')
    expect(
      f.inputs.slice(2).map(i => ((i.context as WorldJsonObject).character as WorldJsonObject).characterId),
    ).toEqual([
      'character:claude',
      'character:claude',
      'character:gpt',
      'character:gpt',
      'character:claude',
      'character:claude',
    ])
    for (const input of f.inputs) {
      const context = input.context as WorldJsonObject,
        actor = (context.character as WorldJsonObject).characterId
      if (actor === 'character:claude')
        expect(((context.activity as WorldJsonObject).game as WorldJsonObject).private).toMatchObject({ answer: 73 })
      else expect(JSON.stringify(input)).not.toContain('"answer"')
    }
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      const other = new CharacterViewBuilder(store).rebuildAt(
        f.runtime.address,
        brandId('character:deepseek', 'CharacterId'),
        store.head(f.runtime.address).headSeq,
      )
      expect(JSON.stringify(other.observations)).not.toContain('裁决为')
      const judged = f
        .events()
        .filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('裁决为'))
      expect(judged.length).toBeGreaterThan(0)
      for (const event of judged) {
        const content = ((event.data as WorldJsonObject).value as WorldJsonObject).content as WorldJsonObject
        expect(content.resultMetadata).toMatchObject({
          activity: { id: start.activity!.id, active: true, lifecycle: 'updated' },
        })
        expect(JSON.stringify(content.resultMetadata)).not.toContain('answer')
      }
    } finally {
      store.close()
    }
    await expect(f.runtime.activityAction(request(after, 'judge', { verdict: '猜中' }))).rejects.toThrow(/允许/u)
    await f.runtime.escape()
  })
  it('records a deliberately wrong model verdict without a hidden numeric correction', async () => {
    const f = await fixture(
      input => {
        if (input.continuation) return { decision: 'abstain' }
        const game = ((input.context as WorldJsonObject).activity as WorldJsonObject).game as WorldJsonObject
        return activityOperation(
          input,
          game.phase === 'opening' ? 'open' : 'judge',
          game.phase === 'opening' ? {} : { verdict: '猜中' },
        )
      },
      s => s,
      hostedPack,
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const end = await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    const game = end.activity!.game as WorldJsonObject
    expect(game).toMatchObject({
      active: false,
      phase: 'finished',
      public: { winner: 'character:player', history: [{ value: 10, verdict: '猜中' }] },
    })
    expect(end.transcript.some(line => line.text.includes('猜测 10 裁决为“猜中”'))).toBe(true)
    expect(end.availableActions?.some(a => a.actionType === 'move')).toBe(true)
    const store = new WorldStore(join(f.data, 'world.sqlite')),
      memory = new AuthorizedSourceStore(join(f.data, 'memory.sqlite'), store)
    try {
      const recalled = sourcesMatching(
        memory,
        f.runtime.address,
        brandId('character:gpt', 'CharacterId'),
        '裁决',
        store.head(f.runtime.address).headSeq,
      )
      expect(recalled.some(m => m.text.includes('猜测 10'))).toBe(true)
      expect(recalled.some(m => m.text.includes('"active":false'))).toBe(true)
      expect(JSON.stringify(recalled)).not.toContain('answer')
      const endObservations = f
        .events()
        .filter(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('裁决为'))
      expect(endObservations.length).toBeGreaterThan(0)
      for (const event of endObservations) {
        const content = ((event.data as WorldJsonObject).value as WorldJsonObject).content as WorldJsonObject
        expect(content.resultMetadata).toMatchObject({
          activity: { id: start.activity!.id, active: false, lifecycle: 'ended' },
        })
      }
    } finally {
      memory.close()
      store.close()
    }
  })
  it('retains a pending host judgement across restart and can escape from that phase', async () => {
    const f = await fixture(
      input => {
        const game = ((input.context as WorldJsonObject).activity as WorldJsonObject).game as WorldJsonObject
        return !input.continuation && game.phase === 'opening'
          ? activityOperation(input, 'open')
          : { decision: 'abstain' }
      },
      s => s,
      hostedPack,
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const pending = await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    expect(pending.activity!.game as WorldJsonObject).toMatchObject({
      phase: 'judging',
      turn: 'character:claude',
      public: { pending: { value: 10 } },
    })
    await f.runtime.close()
    runtimes.splice(runtimes.indexOf(f.runtime), 1)
    const restored = await WorldHostRuntime.create(f.options)
    runtimes.push(restored)
    expect((await restored.state()).activity).toEqual(pending.activity)
    const escaped = await restored.escape()
    expect((escaped.activity!.game as WorldJsonObject).phase).toBe('host-aborted')
  })
  it('caps creator-requested repeated activations and rejects waking an undeclared participant', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s =>
        s.replace(
          'onOutcome(result, view) {',
          "onOutcome(result, view) { return {kind:'activate',characterId:'character:claude'};",
        ),
      hostedPack,
    )
    const pending = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect(f.inputs).toHaveLength(4)
    expect(pending.notice).toContain('预算上限')
    expect(pending.activity?.revision).toBe(1)
    await f.runtime.escape()
    const g = await fixture(
      () => ({ decision: 'abstain' }),
      s => s.replace('schedule(view) {', "schedule(view) { return {kind:'activate',characterId:'character:deepseek'};"),
      hostedPack,
    )
    await expect(g.runtime.activityAction(request(await g.runtime.state(), 'start'))).rejects.toThrow(/未授权/u)
    expect(g.inputs).toHaveLength(0)
    await g.runtime.escape()
  })
})

describe('activity simulated model responses', () => {
  const hook = (body: string) => (source: string) =>
    source + '\nglobalThis.activityScript.simulate = function(request) {' + body + '};'
  it('performs then publishes through normal events without calling the provider or seeing another private state', async () => {
    const f = await fixture(
      () => {
        throw new Error('must not call provider')
      },
      hook(`
      if (JSON.stringify(request).includes('player-only') || JSON.stringify(request).includes('"answer"')) throw new Error('private leak');
      if (!request.context.activity.game.private.secret.includes('npc-only')) throw new Error('missing own private');
      if (request.continuation) return {decision:'publish',segments:[{type:'speech',text:'程序已经反馈：'+request.result.description}]};
      const a=request.context.activity;
      return {decision:'perform',actionType:'interact',parameters:{targetRef:{kind:'character',id:'character:gpt'},
        bindingId:a.id,definitionRef:{id:'activity:guess',version:1},arguments:{activityId:a.id,revision:a.revision,value:50}}};
    `),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const after = await f.runtime.activityAction(request(start, 'pass'))
    expect(after.error).toBe(false)
    expect(after.activity?.revision).toBe(3)
    expect(f.inputs).toHaveLength(0)
    expect(after.debug.providerCalls).toBe(0)
    expect(
      f.events().some(e => e.eventType === 'character.speak' && JSON.stringify(e.data).includes('程序已经反馈')),
    ).toBe(true)
    expect(
      f
        .events()
        .some(
          e =>
            e.eventType === 'action.resolved' &&
            (e.data as WorldJsonObject).actorId === 'character:gpt' &&
            (e.data as WorldJsonObject).accepted === true,
        ),
    ).toBe(true)
    expect(
      f.events().some(e => e.eventType === 'observation.upsert' && JSON.stringify(e.data).includes('程序已经反馈')),
    ).toBe(true)
  })
  it('uses the provider when the optional hook returns null', async () => {
    const f = await fixture(
      input => (input.continuation ? { decision: 'abstain' } : action(input)),
      hook('return null;'),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const after = await f.runtime.activityAction(request(start, 'pass'))
    expect(after.error).toBe(false)
    expect(f.inputs).toHaveLength(2)
    expect(after.activity?.revision).toBe(3)
  })
  it.each([
    [
      'mixed output',
      "return {decision:'publish',segments:[{type:'speech',text:'不应发布'}],actionType:'move',parameters:{locationId:'location:living-room'}};",
    ],
    [
      'unavailable addressee',
      "return {decision:'publish',segments:[{type:'speech',text:'不应发布'}],addresseeIds:['character:missing']};",
    ],
    ['script failure', "throw new Error('fixture failure');"],
  ])('rejects %s without committing the response or falling back to a model', async (_name, body) => {
    const f = await fixture(() => {
      throw new Error('must not call provider')
    }, hook(body))
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const after = await f.runtime.activityAction(request(start, 'pass'))
    expect(after.error).toBe(true)
    expect(after.activity?.revision).toBe(2)
    expect(f.inputs).toHaveLength(0)
    expect(
      f
        .events()
        .some(e => e.eventType === 'character.speak' && (e.data as WorldJsonObject).actorId === 'character:gpt'),
    ).toBe(false)
    expect(f.events().some(e => e.eventType === 'character.moved')).toBe(false)
    await f.runtime.escape()
  })
  it('retains Rulebook rejection for a simulated move forbidden by activity policy', async () => {
    const f = await fixture(() => {
      throw new Error('must not call provider')
    }, hook("return {decision:'perform',actionType:'move',parameters:{locationId:'location:living-room'}};"))
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await expect(f.runtime.activityAction(request(start, 'pass'))).rejects.toThrow('活动期间禁止移动')
    expect((await f.runtime.state()).activity?.revision).toBe(2)
    expect(f.inputs).toHaveLength(0)
    expect(f.events().some(e => e.eventType === 'character.moved')).toBe(false)
    await f.runtime.escape()
  })
  it('routes a permitted simulated world move through Rulebook and normal observations', async () => {
    const f = await fixture(
      () => {
        throw new Error('must not call provider')
      },
      s =>
        hook(`
      return request.continuation?{decision:'abstain'}:{decision:'perform',actionType:'move',parameters:{locationId:'location:living-room'}};
    `)(s.replace('narration: false, move: false', 'narration: false, move: true')),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    await f.runtime.activityAction(request(start, 'pass'))
    const moved = f
      .events()
      .filter(e => e.eventType === 'character.moved' && (e.data as WorldJsonObject).characterId === 'character:gpt')
    expect(moved).toHaveLength(1)
    expect((moved[0]!.data as WorldJsonObject).toLocationId).toBe('location:living-room')
    expect(
      f
        .events()
        .some(
          e =>
            e.eventType === 'action.resolved' &&
            (e.data as WorldJsonObject).actorId === 'character:gpt' &&
            (e.data as WorldJsonObject).actionType === 'move' &&
            (e.data as WorldJsonObject).accepted === true,
        ),
    ).toBe(true)
    expect(f.inputs).toHaveLength(0)
  })
  it('does not publish a fixed continuation when its action transaction fails', async () => {
    const f = await fixture(
      () => {
        throw new Error('must not call provider')
      },
      hook(`
      if(request.continuation)return {decision:'publish',segments:[{type:'speech',text:'不应发布'}]};
      const a=request.context.activity;
      return {decision:'perform',actionType:'interact',parameters:{targetRef:{kind:'character',id:'character:gpt'},
        bindingId:a.id,definitionRef:{id:'activity:guess',version:1},arguments:{activityId:a.id,revision:a.revision,value:50}}};
    `),
    )
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const original = WorldStore.prototype.commitRound
    vi.spyOn(WorldStore.prototype, 'commitRound').mockImplementation(function (this: WorldStore, r) {
      if (r.events.some(e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'guess'))
        throw new Error('simulated commit failed')
      return original.call(this, r)
    })
    await expect(f.runtime.activityAction(request(start, 'pass'))).rejects.toThrow('simulated commit failed')
    expect((await f.runtime.state()).activity?.revision).toBe(2)
    expect(
      f.events().some(e => e.eventType === 'activity.updated' && (e.data as WorldJsonObject).operation === 'guess'),
    ).toBe(false)
    expect(JSON.stringify(f.events())).not.toContain('不应发布')
    expect(f.inputs).toHaveLength(0)
  })
  it('keeps the simulated response source for an already-enabled publication correction', async () => {
    const records: Array<{ repaired: boolean; repairAttempted: boolean }> = []
    const f = await fixture(
      () => {
        throw new Error('must not call provider')
      },
      hook(`
      return request.context.publicationCorrection?{decision:'abstain'}:
        {decision:'publish',segments:[{type:'narration',text:'同行者已经保管了黄铜钥匙。'}]};
    `),
      packFixture('scripted-performance'),
      'ollama',
      {
        plugins: {
          decisions: [
            jevPublicationAudit({
              mode: 'correct',
              items: [{ entityId: 'entity:brass-key', name: '黄铜钥匙' }],
              write: r => records.push(r),
              classify: async q => ({
                placement: { kind: 'NONE', probabilities: { NONE: 1 }, confidence: 1 },
                model: 'fixture',
                inputTokens: 1,
                outputTokens: 1,
                costUsd: 0,
                claims: q.characters.map(c => ({
                  characterId: c.characterId,
                  kind: c.characterId === 'character:companion' ? 'OBJECTIVE_NOW' : 'NONE',
                  referenceSeq: null,
                  probabilities: { NONE: 1 },
                  referenceProbabilities: { NONE: 1 },
                  confidence: 1,
                })),
              }),
            }),
          ],
        },
      },
    )
    await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    expect(records[0]).toMatchObject({ repairAttempted: true, repaired: true })
    expect(f.inputs).toHaveLength(0)
    expect(JSON.stringify(f.events())).not.toContain('已经保管了黄铜钥匙')
  })
  it.each(['hear', 'leave'])(
    'runs the fixed opening and %s ending, then returns to provider responses',
    async choice => {
      const f = await fixture(
        () => ({ decision: 'publish', segments: [{ type: 'speech', text: '模型恢复后的回应。' }] }),
        s => s,
        packFixture('scripted-performance'),
      )
      const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
      expect(start.error).toBe(false)
      expect((start.activity!.game as WorldJsonObject).phase).toBe('choice')
      expect(
        f
          .events()
          .filter(e => e.eventType === 'character.speak' && (e.data as WorldJsonObject).actorId !== 'character:player'),
      ).toHaveLength(2)
      const end = await f.runtime.activityAction(request(start, 'choose', { choice }))
      expect(end.error).toBe(false)
      expect(end.activity!.game as WorldJsonObject).toMatchObject({ active: false, phase: 'finished' })
      expect(end.debug.providerCalls).toBe(0)
      expect(f.inputs).toHaveLength(0)
      const serialized = JSON.stringify(end.transcript)
      expect(serialized).toContain(choice === 'leave' ? '好，今天到这里' : '如果你还记得，明晚请来')
      expect(serialized).not.toContain(choice === 'leave' ? '如果你还记得，明晚请来' : '好，今天到这里')
      const restored = await f.runtime.submit('你现在想说什么？')
      expect(f.inputs.length).toBeGreaterThan(0)
      expect(JSON.stringify(restored.transcript)).toContain('模型恢复后的回应')
      const input = f.inputs.find(i => JSON.stringify(i).includes('有封信，我一直没念'))
      expect(input).toBeDefined()
    },
  )
})

describe('activity results that move participants and items', () => {
  const VAULT = 'location:living-room',
    HOME = 'location:kitchen'
  // The pack's activity returns `extra` with its result for one operation; the items wait in a closed-off room.
  const moving = (operation: string, extra: WorldJsonObject) =>
    fixture(
      input => (input.continuation ? { decision: 'abstain' } : action(input, 'pass')),
      s =>
        s.replace(
          "return { game, description, audience: 'participants' };",
          `return { game, description, audience: 'participants', ...(operation === '${operation}' ? ${JSON.stringify(extra)} : {}) };`,
        ),
      packFixture('ai-girls-awaken-v10'),
      'ollama',
      {},
      pack =>
        writeFileSync(
          join(pack, 'entities.json'),
          JSON.stringify({
            schemaVersion: 'worldpack-entities/v2',
            entities: ['entity:key', 'entity:coin', 'entity:map'].map(entityId => ({
              entityId,
              locationId: VAULT,
              kind: 'loot',
            })),
          }),
        ),
    )
  const home = [
    { characterId: 'character:player', locationId: HOME },
    { characterId: 'character:gpt', locationId: HOME },
  ]
  const loot = [
    { entityId: 'entity:key', to: { locationId: HOME } },
    { entityId: 'entity:coin', to: { holderId: 'character:player' } },
    { entityId: 'entity:map', to: { holderId: 'character:gpt' }, kind: '旧地图' },
  ]

  it('an activity result moves its participants and items in one commit', async () => {
    const f = await moving('quit', { moves: home, items: loot })
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    const end = await f.runtime.activityAction(request(start, 'quit'))
    expect(end.world.currentScene?.locationName).toBe('厨房')
    const events = f.events()
    const update = events.findLast(e => e.eventType === 'activity.updated')!
    const commit = events.filter(e => e.transactionId === update.transactionId)
    const moved = commit.filter(e => e.eventType === 'character.moved').map(e => e.data as WorldJsonObject)
    const movementSource = {
      kind: 'activity',
      activityKey: 'default',
      operation: 'quit',
      phase: 'quit',
      actorId: 'character:player',
      actionId: expect.any(String),
    }
    expect(moved).toEqual([
      { characterId: 'character:player', fromLocationId: 'location:bedroom', toLocationId: HOME, movementSource },
      { characterId: 'character:gpt', fromLocationId: 'location:bedroom', toLocationId: HOME, movementSource },
    ])
    const transfers = commit.filter(e => e.eventType === 'entity.transferred').map(e => e.data as WorldJsonObject)
    expect(transfers.map(t => [t.entityId, t.toHolderId, t.toLocationId])).toEqual([
      ['entity:key', null, HOME],
      ['entity:coin', 'character:player', null],
      ['entity:map', 'character:gpt', null],
    ])
    expect(commit.some(e => e.eventType === 'entity.upsert' && (e.data as WorldJsonObject).kind === '旧地图')).toBe(
      true,
    )
    const joined = commit
      .filter(e => e.eventType === 'scene.member_joined')
      .map(e => (e.data as WorldJsonObject).characterId)
    expect(joined).toEqual(['character:player', 'character:gpt'])
    expect(commit.filter(e => e.eventType === 'scene.member_left')).toHaveLength(2)
  })

  it('rejects moving a non-participant or to an unknown location', async () => {
    for (const [extra, id] of [
      [{ moves: [{ characterId: 'character:claude', locationId: HOME }], items: loot }, 'character:claude'],
      [{ moves: [{ characterId: 'character:gpt', locationId: 'location:nowhere' }] }, 'location:nowhere'],
      [
        { moves: home, items: [{ entityId: 'entity:key', to: { locationId: 'location:nowhere' } }] },
        'location:nowhere',
      ],
      [{ items: [{ entityId: 'entity:ghost', to: { locationId: HOME } }] }, 'entity:ghost'],
    ] as const) {
      const f = await moving('quit', extra as unknown as WorldJsonObject)
      const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
      const before = f.events().length
      await expect(f.runtime.activityAction(request(start, 'quit'))).rejects.toThrow(id)
      expect(f.events()).toHaveLength(before)
    }
  })

  it('hooks see where in history the player last arrived, so a fresh arrival differs from staying', async () => {
    const f = await fixture(
      () => ({ decision: 'abstain' }),
      s =>
        s
          .replace(
            'initialize({ playerId, npcIds }) {',
            'initialize({ playerId, npcIds, world }) { globalThis.__at = world.arrivedAtSeq;',
          )
          .replace("public: { range: '1–100',", "public: { arrivedAtSeq: globalThis.__at, range: '1–100',"),
    )
    const arrived = async () => {
      const start = await f.runtime.activityAction({
        activityId: null,
        revision: 0,
        operation: 'start',
        parameters: {},
        requestId: randomUUID(),
      })
      const at = ((start.activity!.game as WorldJsonObject).public as WorldJsonObject).arrivedAtSeq
      await f.runtime.activityAction(request(start, 'quit'))
      return at
    }
    expect(await arrived()).toBe(0)
    expect(await arrived()).toBe(0)
    await f.runtime.submit('/act move {"locationId":"location:kitchen"}')
    await f.runtime.submit('/act move {"locationId":"location:bedroom"}')
    const back = f
      .events()
      .findLast(
        e => e.eventType === 'character.moved' && (e.data as WorldJsonObject).characterId === 'character:player',
      )!
    expect(await arrived()).toBe(back.seq)
  })

  it('a moved participant left behind sees nothing of the activity afterwards', async () => {
    const f = await moving('guess', { moves: home })
    const start = await f.runtime.activityAction(request(await f.runtime.state(), 'start'))
    // The player's guess sends both players to the kitchen; the model then passes and the player wins there.
    const after = await f.runtime.activityAction(request(start, 'guess', { value: 10 }))
    expect((after.activity!.game as WorldJsonObject).turn).toBe('character:player')
    const teleport = f.events().find(e => e.eventType === 'character.moved')!.seq
    await f.runtime.activityAction(request(after, 'guess', { value: 73 }))
    const store = new WorldStore(join(f.data, 'world.sqlite'))
    try {
      const view = new CharacterViewBuilder(store).rebuildAt(
        f.runtime.address,
        brandId('character:claude', 'CharacterId'),
        store.head(f.runtime.address).headSeq,
      )
      const later = view.observations
        .filter(o => o.sourceSeq >= teleport)
        .map(o => (o.value as WorldJsonObject).content as WorldJsonObject)
      // She saw both leave, and nothing of the game that went on in the kitchen.
      expect(later.map(content => [content.actionType, content.actorId])).toEqual([
        ['moved', 'character:gpt'],
        ['moved', 'character:player'],
      ])
      expect(JSON.stringify(later)).not.toContain('猜')
    } finally {
      store.close()
    }
  })
})
