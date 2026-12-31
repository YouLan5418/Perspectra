import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { object, rows, text, validateUnits } from './archive.ts'
import { createCoreRuntime } from './runtime.ts'

const { encode } = vi.hoisted(() => ({
  encode: vi.fn(async (texts: readonly string[]) => ({
    vectors: texts.map(() => Array.from({ length: 384 }, (_, i) => Number(i === 0))),
  })),
}))
vi.mock('./e5-client.ts', () => ({ createE5Worker: () => ({ encode, close: async () => {} }) }))

const address = { tenantId: 't', worldId: 'w', branchId: 'b' }
const characterId = 'character:friend'
const scope = (asOfWorldSeq: number) => ({ worldAddress: address, characterId, asOfWorldSeq })
const source = (seq: number, content: string, kind = 'direct_observation'): WorldJsonObject => ({
  sourceId: 'event:' + seq,
  sourceHash: 'hash:' + seq,
  worldSeq: seq,
  knownTick: seq,
  characterId,
  worldAddress: address,
  epistemicKind: kind,
  text: content,
})
const claim = (seq: number, projectionId: string, content: string, stance = 'believed') => ({
  ...source(seq, content, 'subjective_inference'),
  attribution: { projectionId, stance },
})
const atom = (seq: number) => 'atom:event:' + seq + ':0'
const ids = (value: WorldJsonValue | undefined) => rows(value).map(row => text(row.id))
const observation = (id: string | null, body: string, support: string[], counter: string[] = []) => ({
  observation_id: id,
  text: body,
  supporting_atom_ids: support,
  contradicting_atom_ids: counter,
})

/** Exercise the actual build and the compacted model requests without loading a model. */
function fixture() {
  const assetDirectory = mkdtempSync(join(tmpdir(), 'memory-incremental-'))
  writeFileSync(
    join(assetDirectory, 'tokenizer.json'),
    JSON.stringify({
      version: '1.0',
      truncation: null,
      padding: null,
      added_tokens: [],
      normalizer: null,
      pre_tokenizer: { type: 'Whitespace' },
      post_processor: null,
      decoder: null,
      model: { type: 'WordLevel', vocab: { '[UNK]': 0 }, unk_token: '[UNK]' },
    }),
  )
  writeFileSync(join(assetDirectory, 'tokenizer_config.json'), '{}')
  const runtime = createCoreRuntime({
    model: { protocol: 'openai', model: 'fixture', endpoint: 'http://127.0.0.1:9/v1/chat/completions' },
    assetDirectory,
  })
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    await runtime.close()
    rmSync(assetDirectory, { recursive: true, force: true })
  })
  const calls: { stage: string; user: string }[] = []
  const reply: { groups?: WorldJsonObject[]; observations?: WorldJsonObject[] } = {}
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async (_url, init) => {
      const [system, user] = JSON.parse(String(init?.body)).messages.map((m: { content: string }) => m.content)
      const data = JSON.parse(user)
      const stage = system.startsWith('Split authorized evidence')
        ? 'retain'
        : system.startsWith('Organize Event Atoms')
          ? 'group'
          : 'consolidate'
      calls.push({ stage, user })
      const answer =
        stage === 'retain'
          ? { atoms: [] }
          : stage === 'group'
            ? {
                groups: reply.groups ?? ids(data.newAtoms).map(id => ({ episode_id: null, label: id, atom_ids: [id] })),
              }
            : { observations: reply.observations ?? ids(data.atoms).map(id => observation(null, id, [id])) }
      return Response.json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] })
    }),
  )
  const build = (
    through: number,
    sources: WorldJsonObject[],
    retainedPrefix?: WorldJsonValue,
    aliasHistory: WorldJsonObject[] = [],
  ) =>
    runtime.run(
      {
        operation: 'build',
        scope: scope(through),
        sources,
        aliasHistory,
        ...(retainedPrefix === undefined ? {} : { retainedPrefix }),
      },
      new AbortController().signal,
    )
  const payload = (stage: string): WorldJsonObject => JSON.parse(calls.find(row => row.stage === stage)!.user)
  return { build, calls, payload, reply }
}

it('loads a cold local E5 session once before tokenization and skips it for empty indexes', async () => {
  const { build } = fixture()
  encode.mockClear()
  await build(1, [])
  expect(encode).not.toHaveBeenCalled()
  const sources = [source(2, '小满约在车站见面。')]
  const first = await build(2, sources)
  expect(encode.mock.calls.map(([texts]) => texts.length)).toEqual([0, 2])
  await build(3, sources, first.archive)
  expect(encode.mock.calls.map(([texts]) => texts.length)).toEqual([0, 2, 2])
})

it('revises the same self and relationship views using original dated evidence across episodes', async () => {
  const { build, reply, calls, payload } = fixture()
  const old = [source(1, '排练时我漏了一段。'), source(2, '她没赴约。')]
  reply.observations = [
    { ...observation(null, '一次漏记。', [atom(1)]), perspective: 'self' },
    { ...observation(null, '未见她来。', [atom(2)]), perspective: 'relationship' },
  ]
  const first = await build(2, old)
  const original = rows(payload('consolidate').atoms)
  calls.length = 0
  reply.observations = [
    { ...observation('obs:1', '分段练习后，我不容易漏记了。', [atom(1), atom(5)]), perspective: 'self' },
    { ...observation('obs:2', '她其实提前请过假，我后来才知道。', [atom(2), atom(6)]), perspective: 'relationship' },
  ]
  const next = await build(
    6,
    [...old, source(5, '分段练习没有漏记。'), source(6, '读到她第一天发的请假条。')],
    first.archive,
  )
  const update = payload('consolidate')
  expect(rows(update.atoms).slice(0, 2)).toEqual(original)
  expect(rows(update.atoms).map(a => a.knownTick)).toEqual([1, 2, 5, 6])
  expect(rows(update.existingObservationsWithEvidence).map(o => o.perspective)).toEqual(['self', 'relationship'])
  expect(rows(object(next.archive).observations)).toMatchObject([
    { id: 'obs:1', perspective: 'self', episodeIds: ['episode:1', 'episode:3'], knownTickStart: 1, knownTickEnd: 5 },
    {
      id: 'obs:2',
      perspective: 'relationship',
      episodeIds: ['episode:2', 'episode:4'],
      knownTickStart: 2,
      knownTickEnd: 6,
    },
  ])
  expect(calls.map(c => c.stage)).toEqual(['retain', 'group', 'consolidate'])
})

it('advances the scope without utility calls, but reprojects newly authorized names from the same evidence', async () => {
  const { build, calls } = fixture()
  const sources = [source(8, '小满约在车站见面。')]
  const first = await build(8, sources)
  expect(calls.map(row => row.stage)).toEqual(['retain', 'group', 'consolidate'])
  const before = structuredClone(object(first.archive))
  calls.length = 0
  const next = await build(9, sources, first.archive, [
    { scope: scope(9), worldSeq: 9, people: [{ characterId: 'character:xiao', name: '小满' }] },
    { scope: scope(10), worldSeq: 10, people: [{ characterId: 'character:later', name: '车站' }] },
  ])
  expect(calls).toEqual([])
  expect(next.grouping).toEqual([])
  expect(next.consolidation).toEqual([])
  expect(first.archive).toEqual(before)
  expect(next.archive).toEqual({ ...before, scope: scope(9) })
  const index = object(next.index)
  expect(index.scope).toEqual(scope(9))
  expect(index.retrievalAliases).toMatchObject({
    scope: scope(9),
    people: [{ characterId: 'character:xiao', knownByWorldSeq: 9 }],
  })
  expect(rows(index.units)[0]).toMatchObject({
    entities: ['character:xiao'],
    retrievalText: '约在车站见面。',
    knownTickStart: 8,
    knownTickEnd: 8,
  })
  expect(JSON.stringify(index)).not.toContain('character:later')
})

it('accepts a first empty prefix, then rejects changes, withdrawal, a future prefix or a different owner before utility work', async () => {
  const { build, calls } = fixture()
  const initial = await build(0, [])
  expect(calls).toEqual([])
  const s = claim(8, 'bridge', '桥梁开放。')
  const first = await build(8, [s], initial.archive)
  expect(calls.map(row => row.stage)).toEqual(['retain', 'group', 'consolidate'])
  calls.length = 0
  const before = structuredClone(first.archive)
  await expect(build(9, [], first.archive)).rejects.toThrow('prefix changed')
  await expect(
    build(9, [{ ...s, attribution: { ...s.attribution, stance: 'denied' } }], first.archive),
  ).rejects.toThrow('prefix changed')
  for (const previous of [
    { ...scope(0), characterId: 'character:other' },
    { ...scope(0), worldAddress: { ...address, branchId: 'other' } },
    scope(10),
  ])
    await expect(build(9, [], { ...object(initial.archive), scope: previous })).rejects.toThrow('scope mismatch')
  expect(calls).toEqual([])
  expect(first.archive).toEqual(before)
})

it.each([0, 1])('defers missing episode assignments until the next addition (covered=%i)', async covered => {
  const { build, calls, payload } = fixture()
  const prior = [claim(1, 'east', '东站检修。'), claim(2, 'west', '西站营业。')]
  const legacy = structuredClone(object((await build(2, prior)).archive))
  legacy.episodes = rows(legacy.episodes).slice(0, covered)
  legacy.observations = rows(legacy.observations).slice(0, covered)
  validateUnits(legacy)
  calls.length = 0
  const same = await build(2, prior, legacy)
  const advanced = await build(3, prior, same.archive)
  expect(calls).toEqual([])
  expect(object(advanced.archive).episodes).toEqual(legacy.episodes)
  const next = await build(4, [...prior, claim(4, 'pool', '泳池关门。')], advanced.archive)
  expect(ids(payload('group').newAtoms)).toEqual([atom(1), atom(2), atom(4)].slice(covered))
  expect(payload('consolidate').newAtomIds).toEqual([atom(4)])
  const archive = object(next.archive)
  expect(rows(archive.episodes).map(e => e.eventAtomIds)).toEqual([[atom(1)], [atom(2)], [atom(4)]])
  expect(rows(archive.observations).map(o => o.supportingAtomIds)).toEqual([
    ...rows(legacy.observations).map(o => o.supportingAtomIds),
    [atom(4)],
  ])
  validateUnits(archive)
})

it('limits updates to related evidence while preserving old counter-evidence, unrelated IDs and constant input cost', async () => {
  const { build, calls, reply, payload } = fixture()
  const measurements: string[][] = []
  for (const count of [1, 50]) {
    const unrelated = Array.from({ length: count }, (_, i) => claim(i + 3, 'other:' + i, '北门今晚开放。'))
    const prior = [claim(1, 'gate', '北门今晚开放。'), claim(2, 'warning', '收到封路告示。'), ...unrelated]
    delete reply.groups
    reply.observations = [
      observation(null, '通行时间存疑。', [atom(1)], [atom(2)]),
      ...unrelated.map((_, i) => observation(null, '保留其他命题 ' + i, [atom(i + 3)])),
    ]
    const first = await build(90, prior)
    const before = structuredClone(object(first.archive))
    calls.length = 0
    reply.groups = [
      { episode_id: null, label: '改口', atom_ids: [atom(100)] },
      { episode_id: 'episode:3', atom_ids: [atom(101)] },
    ]
    reply.observations = [
      observation('obs:1', '先前的说法已被否认。', [atom(100)], [atom(1), atom(2)]),
      observation('obs:2', '未经提供的认识。', [atom(100)]),
      observation(null, '未经提供的证据。', [atom(3), atom(100)]),
      observation(null, '重复旧材料。', [atom(1)]),
      observation(null, '新约定。', [atom(101)]),
      observation(null, '新约定。', [atom(101)]),
    ]
    const result = await build(
      101,
      [...prior, claim(100, 'gate', '先前的说法有误，应绕行。', 'denied'), claim(101, 'ticket', '两周后买票。')],
      first.archive,
    )
    const archive = object(result.archive)
    measurements.push(calls.map(c => c.user))
    const sent = calls,
      grouped = payload('group'),
      update = payload('consolidate')
    expect(sent.map(c => c.stage)).toEqual(['retain', 'group', 'consolidate'])
    expect(rows(JSON.parse(sent[0]!.user)).map(r => r.sourceId)).toEqual(['event:100', 'event:101'])
    expect(ids(grouped.newAtoms)).toEqual([atom(100), atom(101)])
    expect(ids(grouped.existingEpisodes)).not.toContain('episode:3')
    expect(ids(update.atoms)).toEqual([atom(1), atom(2), atom(100), atom(101)])
    expect(ids(update.existingObservationsWithEvidence)).toEqual(['obs:1'])
    const reviewed = rows(rows(update.existingObservationsWithEvidence)[0]!.eventAtoms)
    expect(ids(reviewed)).toEqual([atom(1), atom(2)])
    expect(reviewed.map(a => object(a.evidence).context)).toEqual(['北门今晚开放。', '收到封路告示。'])
    // The prompt already cites each source in atoms. Nested archive provenance need not be sent twice.
    expect(sent[2]!.user).not.toContain('"sourceHash"')
    expect(rows(archive.episodes).slice(0, prior.length)).toEqual(before.episodes)
    expect(ids(archive.episodes).slice(prior.length)).toEqual(['episode:' + (count + 3), 'episode:' + (count + 4)])
    const revised = rows(archive.observations)
    expect(revised[0]).toMatchObject({
      id: 'obs:1',
      supportingAtomIds: [atom(100)],
      contradictingAtomIds: [atom(1), atom(2)],
      knownTickStart: 1,
      knownTickEnd: 100,
    })
    expect(revised.slice(1, -1)).toEqual(rows(before.observations).slice(1))
    expect(revised.at(-1)).toMatchObject({ id: 'obs:' + (count + 2), supportingAtomIds: [atom(101)] })
    expect(result.consolidation).toHaveLength(2)
    expect(first.archive).toEqual(before)
    validateUnits(archive)
  }
  // Only newly allocated global episode numbers can widen as the unrelated history grows.
  const normalized = measurements.map(batch => batch.map(input => input.replace(/episode:\d+/g, 'episode:#')))
  expect(normalized[1]).toEqual(normalized[0])
})

it.each([false, true])(
  'preserves an older conflicting account and untouched observations without a shared text key (mixed=%s)',
  async mixed => {
    const { build, calls, reply, payload } = fixture()
    const speech = (seq: number, line: string) => ({
      ...source(seq, line, 'reported_speech'),
      attribution: { speakerId: 'character:player', segments: [{ type: 'speech', text: line }] },
    })
    const prior = [
      speech(1, '南边的通道已经打开。'),
      speech(2, '守卫当时仍然拦着行人。'),
      claim(3, 'lamp', '青灯放在仓库里。'),
    ]
    reply.observations = [
      observation(null, '出口也许开放。', [atom(1)], [atom(2)]),
      observation(null, '灯的位置。', [atom(3)]),
    ]
    const first = await build(3, prior)
    calls.length = 0
    reply.observations = [
      observation('obs:1', '通行的承诺已取消。', [atom(4)], [atom(1), atom(2)]),
      observation(null, '重复归纳旧内容。', [atom(3)]),
      observation('obs:2', '只改写旧内容。', [atom(3)]),
      observation('obs:2', '未经回看旧证据。', [atom(4)]),
      observation('obs:1', '抹掉旧反证。', [atom(4)]),
    ]
    const next = await build(
      5,
      [...prior, speech(4, '刚才的话我收回，请绕路。'), ...(mixed ? [claim(5, 'other', '新地点。')] : [])],
      first.archive,
    )
    const sent = rows(payload('consolidate').existingObservationsWithEvidence)
    expect(ids(sent)).toEqual(['obs:1', 'obs:2'])
    expect(ids(sent[0]!.eventAtoms)).toEqual([atom(1), atom(2)])
    const updated = rows(object(next.archive).observations)
    expect(updated).toHaveLength(2)
    expect(updated[0]).toMatchObject({
      id: 'obs:1',
      supportingAtomIds: [atom(4)],
      contradictingAtomIds: [atom(1), atom(2)],
    })
    expect(updated[1]).toEqual(rows(object(first.archive).observations)[1])
    expect(next.consolidation).toHaveLength(1)
  },
)

it('adds an activity ending to the same episode and rebinds the original opening and ending sources', async () => {
  const { build, calls, reply, payload } = fixture()
  const action = (seq: number, ended: boolean) =>
    source(
      seq,
      JSON.stringify({
        actorId: 'character:player',
        actionType: 'interact',
        status: 'accepted',
        resultDescription: ended ? '散场了。' : '比赛开始。',
        activity: {
          id: 'activity:tea',
          revision: seq,
          round: seq - 1,
          phase: ended ? 'closed' : 'running',
          lifecycle: ended ? 'ended' : 'started',
          active: !ended,
        },
      }),
      'observed_action',
    )
  const first = await build(1, [action(1, false)])
  calls.length = 0
  reply.groups = [{ episode_id: 'episode:1', atom_ids: [atom(2)] }]
  reply.observations = []
  const next = await build(2, [action(1, false), action(2, true)], first.archive)
  expect(calls.map(c => c.stage)).toEqual(['group', 'consolidate'])
  expect(ids(payload('group').existingEpisodes)).toEqual(['episode:1'])
  expect(object(next.archive).episodes).toMatchObject([
    {
      id: 'episode:1',
      eventAtomIds: [atom(1), atom(2)],
      activityLinks: [
        {
          activityId: 'activity:tea',
          status: 'ended',
          openingAtomId: atom(1),
          endingAtomId: atom(2),
          sourceRefs: [{ sourceId: 'event:1' }, { sourceId: 'event:2' }],
        },
      ],
    },
  ])
  expect(object(next.archive).observations).toEqual(object(first.archive).observations)
})
