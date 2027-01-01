import { useModelInput } from '../support/decision-inputs.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { brandId, playerRoundNumber, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { CognitionProjectionRebuilder, WorldStore } from '@perspectra/core/store'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const inputFromWire = useModelInput()

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const PLAYER = 'character:player',
  COMPANION = 'character:companion',
  FRIEND = 'character:friend'
const obj = (value: unknown) => value as WorldJsonObject
const SEEN = '你看见门缝里那张催租单。',
  THOUGHT = '你忽然想起这个月的房租好像是你经手的。'
const always = `when: () => [['总是', true]]`
const stimuli = `stimuli: [
  { characterId: '${COMPANION}', kind: 'perception', text: '${SEEN}' },
  { characterId: '${COMPANION}', kind: 'thought', text: '${THOUGHT}' },
]`
const definition = (beats: Record<string, string>) =>
  JSON.stringify({
    cycleRounds: 16,
    chance: 1,
    cooldownRounds: { low: 0, medium: 0, high: 0 },
    recoveryRounds: 0,
    beats: Object.fromEntries(Object.keys(beats).map(id => [id, { intensity: 'low' }])),
  })

/** The market fixture with a pacing script; every round draws, and the draws are fixed. */
async function world(
  beats: Record<string, string>,
  reflection?: {
    invalid?: boolean
    beatId?: string
    config?: unknown
    extraNpc?: boolean
    respond?: (input: WorldJsonObject) => unknown
  },
  gameplayKey?: string,
) {
  const root = mkdtempSync(join(tmpdir(), 'pacing-beats-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))
  const packPath = join(root, 'pack')
  cpSync(packFixture('prototype-g1'), packPath, { recursive: true })
  if (reflection?.extraNpc) {
    const charactersPath = join(packPath, 'characters.json')
    const cast = JSON.parse(readFileSync(charactersPath, 'utf8'))
    cast.characters.push({ ...cast.characters[2], characterId: 'character:guest', displayName: '来访者' })
    writeFileSync(charactersPath, JSON.stringify(cast))
    const scenesPath = join(packPath, 'scenes.json')
    const scenes = JSON.parse(readFileSync(scenesPath, 'utf8'))
    scenes.scenes[0].participantIds.push('character:guest')
    writeFileSync(scenesPath, JSON.stringify(scenes))
  }
  mkdirSync(join(packPath, 'scripts'), { recursive: true })
  writeFileSync(join(packPath, 'scripts/status.js'), readFileSync(resolve('tests/fixtures/status-market.js'), 'utf8'))
  writeFileSync(
    join(packPath, 'scripts/pacing.js'),
    `globalThis.pacingScript = { definition: ${definition(beats)}, beats: { ${Object.entries(beats)
      .map(([id, body]) => `'${id}': { ${body} }`)
      .join(', ')} } }`,
  )
  const file = join(packPath, 'worldpack.source.json'),
    manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.assetFiles = ['scripts/status.js', 'scripts/pacing.js']
  if (reflection) {
    manifest.assetFiles.push('cognition-reflection.json')
    writeFileSync(
      join(packPath, 'cognition-reflection.json'),
      JSON.stringify(
        reflection.config ?? {
          [reflection.beatId ?? 'sleep']: [COMPANION, FRIEND],
        },
      ),
    )
  }
  if (gameplayKey) {
    manifest.assetFiles.push('scripts/gameplay.cjs')
    manifest.scripts = { gameplay: { entry: 'scripts/gameplay.cjs' } }
    const key = JSON.stringify(gameplayKey)
    writeFileSync(
      join(packPath, 'scripts/gameplay.cjs'),
      `
      module.exports = {
        id: 'test-native-status', version: '1', dataVersion: 1, requiredServices: ['status'],
        configSchema: { type: 'object', additionalProperties: false },
        states: [{ key: ${key}, label: '原生计数', type: 'number', schema: { type: 'number' },
          owner: 'public', alwaysKnown: true, playerTruth: true, bar: false }],
        initializeState: ({ characterIds }) => ({
          public: { [${key}]: 5 }, characters: Object.fromEntries(characterIds.map(id => [id, {}])),
        }),
        operations: [],
      }
    `,
    )
  } else {
    delete manifest.scripts
  }
  manifest.plugins = { ...manifest.plugins, 'official-pacing': {}, 'pack-scripts': {} }
  writeFileSync(file, JSON.stringify(manifest))
  const requests: { actor: string; text: string }[] = []
  const reflections: { text: string; maximum: unknown }[] = []
  const server = await startFakeProvider('openai', call => {
    const input = inputFromWire(call.body) as WorldJsonObject
    if (Array.isArray(input.evidence)) {
      reflections.push({ text: call.userText, maximum: call.body.max_tokens ?? call.body.max_completion_tokens })
      if (reflection?.respond) return { tool: { updates: reflection.respond(input) } }
      const evidence = input.evidence.map(obj).find(row => String(row.excerpt).includes(SEEN))
      return {
        tool: {
          updates: evidence
            ? [
                {
                  kind: 'open-loop',
                  text: '明早找机会问清催租单。',
                  evidenceSeq: reflection?.invalid ? 99999 : evidence.seq,
                  status: 'open',
                },
              ]
            : [],
        },
      }
    }
    requests.push({ actor: String(obj(obj(input.context).character).characterId), text: call.userText })
    return { tool: { decision: 'abstain' } }
  })
  cleanups.push(() => server.close())
  const runtime = await createRoleplayCore({
    packPath,
    dataDirectory: join(root, 'data'),
    models: fakeModels(server.endpoint),
    timeoutMs: 5000,
  })
  cleanups.push(() => runtime.close())
  const worldPath = join(root, 'data', 'world.sqlite')
  const store = new WorldStore(worldPath)
  cleanups.push(() => store.close())
  const events = () => store.readEvents(runtime.address)
  const beats_ = () => events().filter(e => e.eventType === 'status.updated' && obj(obj(e.data).source).kind === 'beat')
  const observations = (observerId: string) =>
    events()
      .filter(e => e.eventType === 'observation.upsert' && obj(obj(e.data).value).observerId === observerId)
      .map(e => JSON.stringify(e.data))
      .join('\n')
  const round = async (draws: number[], text = '你好。') => {
    runtime.beginRoundRandom(draws)
    await runtime.submit(text)
  }
  const decision = () => obj(runtime.creatorInspection().pacing)
  return { runtime, events, beats: beats_, observations, round, decision, requests, reflections, store, worldPath }
}

it('pacing reads distinct legacy and native states in one world', async () => {
  const f = await world(
    {
      mixed: `when: truth => [['两种状态都可读', truth.public['native-count'] === 5 && typeof truth.public.time === 'number']],
        apply: () => ({ sceneNotice: '两种状态共同匹配。' })`,
    },
    undefined,
    'native-count',
  )
  await f.round([0, 0, 0])
  expect(f.observations(PLAYER)).toContain('两种状态共同匹配。')
})

it('rejects a legacy and native state sharing the same unqualified key', async () => {
  await expect(world({}, undefined, 'time')).rejects.toThrow('玩法状态键重复：time')
})

it('reflects only at the authored sleep beat and reuses private cognition on the next turn', async () => {
  const f = await world({ sleep: `${always}, apply: () => ({ ${stimuli} })` }, {})
  const initial = f.events().at(-1)!.seq
  await f.round([0, 0, 0])
  expect(f.store.logicalTime(f.runtime.address)).toBe(0)
  expect(f.reflections).toHaveLength(2)
  expect(f.reflections.filter(call => call.text.includes(SEEN))).toHaveLength(1)
  expect(f.reflections.map(call => call.maximum)).toEqual([2_048, 2_048])
  const [reflection] = f.events().filter(event => event.eventType === 'character.reflect')
  expect(obj(reflection?.data).actorId).toBe(COMPANION)
  expect(obj(reflection?.data).triggerSeq).toBe(f.beats()[0]?.seq)
  expect(
    f
      .events()
      .filter(event => event.transactionId === reflection!.transactionId)
      .map(event => event.eventType),
  ).toEqual(['character.reflect', 'world.tick-advanced'])
  expect(playerRoundNumber(f.events(), initial, false).round).toBe(1)
  const authority = f.store.readRoundAuthority(f.runtime.address, reflection!.transactionId)
  expect(JSON.stringify(authority)).toContain(String(obj(reflection?.data).contextReceiptId))
  expect(JSON.stringify(authority)).not.toContain(SEEN)
  const prefix = f.events().at(-1)!.seq
  const reopened = new WorldStore(f.worldPath)
  try {
    const projection = new CognitionProjectionRebuilder(reopened)
    expect(
      projection.rebuildCharacterAt(f.runtime.address, brandId(COMPANION, 'CharacterId'), prefix).openLoops,
    ).toMatchObject([{ value: { summary: '明早找机会问清催租单。' } }])
    expect(projection.rebuildCharacterAt(f.runtime.address, brandId(FRIEND, 'CharacterId'), prefix).openLoops).toEqual(
      [],
    )
  } finally {
    reopened.close()
  }
  f.reflections.length = 0
  await f.runtime.setPacing(false)
  await f.round([0, 0, 0], '早上好。')
  expect(f.reflections).toEqual([])
  expect(f.requests.findLast(call => call.actor === COMPANION)?.text).toContain('明早找机会问清催租单。')
  expect(f.requests.findLast(call => call.actor === FRIEND)?.text).not.toContain('明早找机会问清催租单。')
})

it('drops an update citing unauthorized evidence while keeping the sleep beat', async () => {
  const f = await world({ sleep: `${always}, apply: () => ({ ${stimuli} })` }, { invalid: true })
  await f.round([0, 0, 0])
  expect(f.beats()).toHaveLength(1)
  expect(f.reflections.some(call => call.text.includes(SEEN))).toBe(true)
  expect(f.events().some(event => event.eventType === 'character.reflect')).toBe(false)
  expect((await f.runtime.state()).debug.execution).toMatchObject({ status: 'completed' })
})

it('reflects on a known status transition with pacing off and carries remaining witnesses to the next cycle', async () => {
  const f = await world(
    { unused: `${always}, apply: () => ({})` },
    {
      extraNpc: true,
      config: { maxCallsPerCycle: 1, triggers: [{ kind: 'status', key: 'time', to: 100, actors: 'witnesses' }] },
      respond: input => {
        const anchor = (input.evidence as readonly WorldJsonObject[]).find(row => row.kind === 'known_status')
        return anchor
          ? [{ kind: 'open-loop', status: 'open', text: '记得时间已经到了。', evidenceSeq: anchor.seq }]
          : []
      },
    },
  )
  await f.runtime.setPacing(false)
  await f.round([], '/status set-time {"value":100}')
  expect(f.reflections).toHaveLength(1)
  expect(JSON.parse(f.reflections[0]!.text).knownStatus).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: 'time' })]),
  )
  await f.round([])
  expect(f.reflections).toHaveLength(2)
  await f.round([])
  expect(f.reflections).toHaveLength(3)
  await f.round([])
  expect(f.reflections).toHaveLength(3)
  expect(f.beats()).toEqual([])
  const updates = f
    .events()
    .filter(event => event.eventType === 'character.reflect')
    .map(event => obj(event.data))
  expect(updates.map(event => event.actorId).sort()).toEqual([COMPANION, FRIEND, 'character:guest'])
  expect(new Set(updates.map(event => event.triggerSeq)).size).toBe(1)
})

it('retains early conversation evidence and accepts relationship targets identified by name', async () => {
  const firstLine = '留守者替我们守住了入口，这件事我一直记着。'
  const f = await world(
    { unused: `${always}, apply: () => ({})` },
    {
      config: { triggers: [{ kind: 'conversation', minimumObservations: 10, actors: 'present' }] },
      respond: input => {
        if (input.character !== '同行者') return []
        const previous = (input.cognition as readonly WorldJsonObject[]).find(
          row => row.kind === 'relationship-attitude',
        )
        if (previous) {
          const anchor = (input.evidence as readonly WorldJsonObject[]).find(row =>
            String(row.excerpt).includes('其实没有守门'),
          )
          return anchor
            ? [
                {
                  kind: 'relationship-attitude',
                  recordId: previous.id,
                  target: FRIEND,
                  attitude: 'distrust',
                  status: 'active',
                  text: '他的说法变了，暂时不能信他。',
                  evidenceSeq: anchor.seq,
                  strengthPermille: 850,
                },
              ]
            : []
        }
        const anchor = (input.evidence as readonly WorldJsonObject[]).find(row =>
          String(row.excerpt).includes(firstLine),
        )
        if (!anchor) return []
        expect(anchor.people).toContainEqual({ id: FRIEND, name: '留守者' })
        return [
          {
            kind: 'relationship-attitude',
            target: FRIEND,
            attitude: 'respect',
            status: 'active',
            text: '认可他守门时的担当。',
            evidenceSeq: anchor.seq,
            strengthPermille: 190,
            confidencePermille: 710,
          },
          {
            kind: 'inner-tension',
            status: 'resolved',
            text: '是否需要亲自回去确认入口。',
            counterpoint: '可以相信同伴。',
            evidenceSeq: anchor.seq,
            strengthPermille: 380,
          },
          { kind: 'open-loop', status: 'open', text: '下次见面道谢。', evidenceSeq: anchor.seq },
        ]
      },
    },
  )
  await f.runtime.setPacing(false)
  await f.round([], firstLine)
  for (let index = 0; index < 8; index++) await f.round([], '继续整理第' + index + '项。')
  expect(f.reflections).toHaveLength(0)
  await f.round([], '都整理好了。')
  expect(f.reflections).toHaveLength(2)
  const update = f.events().find(event => event.eventType === 'character.reflect')
  expect(obj(update?.data).operations).toMatchObject([
    {
      kind: 'relationship-attitude',
      value: { target: FRIEND, type: 'respect', intensityPermille: 190, confidencePermille: 710 },
    },
    { kind: 'inner-tension', value: { status: 'resolved', pressurePermille: 380 } },
    { kind: 'open-loop' },
  ])
  await f.round([], '留守者刚才承认他其实没有守门。')
  for (let index = 0; index < 9; index++) await f.round([], '确认第' + index + '件事。')
  const relations = new CognitionProjectionRebuilder(f.store)
    .historyAt(f.runtime.address, f.events().at(-1)!.seq)
    .filter(record => record.kind === 'relationship-attitude')
  expect(relations).toHaveLength(2)
  expect(relations[0]!.id).toBe(relations[1]!.id)
  expect(relations[1]!.value).toMatchObject({ type: 'distrust', intensityPermille: 850, confidencePermille: 710 })
})
it('commits the change, the words and the stimuli as one beat, advancing the tick once', async () => {
  const f = await world({
    rent: `${always}, apply: truth => ({
      changes: [{ holderId: null, key: 'time', value: truth.public.time + 100 }],
      reveals: [{ observerId: '${FRIEND}', holderId: null, key: 'time' }],
      notice: '门缝里塞进来一张纸。', sceneNotice: '门缝里塞进来一张催租单。', ${stimuli} })`,
  })
  await f.round([0, 0, 0])
  const [beat] = f.beats()
  expect(obj(beat!.data).source).toEqual({ kind: 'beat', beatId: 'rent' })
  const same = f.events().filter(e => e.transactionId === beat!.transactionId)
  expect(same.filter(e => e.eventType === 'world.tick-advanced')).toHaveLength(1)
  expect(same.some(e => e.eventType === 'action.resolved')).toBe(false)
  expect(f.observations(COMPANION)).toContain(SEEN)
  expect(f.observations(PLAYER)).toContain('门缝里塞进来一张纸。')
  const state = await f.runtime.state()
  expect(JSON.stringify(obj(state).transcript)).toContain('门缝里塞进来一张纸。')
  expect(f.decision()).toMatchObject({ kind: 'beat', key: 'rent' })
})

it('commits nothing of a beat with an invalid value, and names why', async () => {
  const f = await world({
    bad: `${always}, apply: () => ({ changes: [{ holderId: null, key: 'time', value: 'x' }], ${stimuli} })`,
  })
  await f.round([0, 0, 0])
  expect(f.beats()).toEqual([])
  expect(f.observations(COMPANION)).not.toContain(SEEN)
  expect((await f.runtime.state()).debug.execution).toMatchObject({ status: 'failed' })
  expect((await f.runtime.state()).notice).toContain('插件 official-pacing')
})

it.each([
  ['an undeclared character', `stimuli: [{ characterId: 'character:nobody', kind: 'perception', text: '看见了' }]`],
  ['the player', `stimuli: [{ characterId: '${PLAYER}', kind: 'thought', text: '想起了' }]`],
  ['an empty text', `stimuli: [{ characterId: '${COMPANION}', kind: 'thought', text: ' ' }]`],
  ['a long text', `stimuli: [{ characterId: '${COMPANION}', kind: 'thought', text: 'x'.repeat(501) }]`],
  ['too many', `stimuli: Array(9).fill({ characterId: '${COMPANION}', kind: 'thought', text: '想' })`],
  ['an instruction kind', `stimuli: [{ characterId: '${COMPANION}', kind: 'instruction', text: '请提起房租' }]`],
  ['an activity-scoped status', `changes: [{ holderId: '${PLAYER}', key: 'hp', value: 1 }]`],
])('refuses a beat with %s', async (_name, body) => {
  const f = await world({ bad: `${always}, apply: () => ({ ${body} })` })
  await f.round([0, 0, 0])
  expect(f.beats()).toEqual([])
  expect((await f.runtime.state()).debug.execution).toMatchObject({ status: 'failed' })
  expect((await f.runtime.state()).notice).toContain('插件 official-pacing')
})

it('keeps a stimulus from everyone it does not name', async () => {
  const f = await world({ rent: `${always}, apply: () => ({ ${stimuli} })` })
  await f.round([0, 0, 0])
  expect(f.observations(FRIEND)).not.toContain(SEEN)
  expect(f.observations(PLAYER)).not.toContain(SEEN)
  expect(JSON.stringify(await f.runtime.state())).not.toContain(SEEN)
  expect(JSON.stringify(await f.runtime.state())).not.toContain(THOUGHT)
  const others = f.requests.filter(r => r.actor !== COMPANION).map(r => r.text)
  expect(others.join('')).not.toContain(SEEN)
  expect(others.join('')).not.toContain(THOUGHT)
  expect(f.requests.filter(r => r.actor === COMPANION).at(-1)!.text).toContain(SEEN)
})

it('gives the named character a chance it may decline, and no physical change', async () => {
  const f = await world({ rent: `${always}, apply: () => ({ ${stimuli} })` })
  const before = f.events().filter(e => e.eventType === 'character.moved').length
  await f.round([0, 0, 0])
  const received = f.requests.filter(r => r.text.includes(THOUGHT))
  expect(received.map(r => r.actor)).toEqual([COMPANION])
  expect(f.events().filter(e => e.eventType === 'character.moved')).toHaveLength(before)
})

it('classifies a perception and a thought differently in the record', async () => {
  const f = await world({ rent: `${always}, apply: () => ({ ${stimuli} })` })
  await f.round([0, 0, 0])
  const values = f
    .events()
    .filter(e => e.eventType === 'observation.upsert' && String(obj(e.data).id).includes(':stimulus:'))
    .map(e => obj(obj(e.data).value))
  expect(values.map(v => v.epistemicKind)).toEqual(['direct_observation', 'subjective_inference'])
})

it('leaves out only the beat whose condition throws, and carries on next round', async () => {
  const f = await world({
    broken: `when: () => { throw new Error('坏了') }, apply: () => ({})`,
    fine: `${always}, apply: () => ({})`,
  })
  await f.round([0, 0, 0])
  expect(f.beats().map(e => obj(obj(e.data).source).beatId)).toEqual(['fine'])
  expect(obj(f.decision().reason).excluded).toMatchObject([{ beatId: 'broken' }])
  await f.round([0, 0, 0])
  expect(f.beats()).toHaveLength(2)
})

it('does not commit when apply throws, and tries again next round', async () => {
  const f = await world({
    flaky: `${always}, apply: truth => { if (truth.public.time < 20) throw new Error('还不行'); return {} }`,
  })
  await f.round([0, 0, 0])
  expect(f.beats()).toEqual([])
  expect((await f.runtime.state()).debug.execution).toMatchObject({ status: 'failed' })
  expect((await f.runtime.state()).notice).toContain('插件 official-pacing')
  expect(JSON.stringify(await f.runtime.state())).not.toContain('还不行')
  await f.round([0, 0, 0])
  expect(f.beats()).toHaveLength(1)
})

it('records a beat with no change, and it counts for the cooldown', async () => {
  const f = await world({ quiet: `${always}, apply: () => ({})` })
  await f.round([0, 0, 0])
  expect(f.beats()).toHaveLength(1)
  expect(obj(f.beats()[0]!.data).changes).toEqual([])
})

it('does not disturb the player round count', async () => {
  const f = await world({ quiet: `${always}, apply: () => ({})` })
  const rounds = () =>
    f
      .events()
      .filter(e => e.eventType === 'status.updated' && obj(obj(e.data).source).kind === 'round')
      .map(e => obj(obj(e.data).source).round)
  await f.round([0, 0, 0])
  await f.round([0, 0, 0])
  await f.round([0, 0, 0])
  expect(rounds()).toEqual([1, 2, 3])
})

it('gives a script the seat of every character and the recorded random', async () => {
  const f = await world({
    seats: `${always}, apply: (truth, world) => ({
      notice: String(world.places['${COMPANION}']) + ':' + Math.random() })`,
  })
  await f.round([0, 0, 0.25])
  expect(f.observations(PLAYER)).toContain(':0.25')
  expect(f.observations(PLAYER)).not.toContain('null:')
  expect(f.runtime.roundRandom()).toEqual([0, 0, 0.25])
})
