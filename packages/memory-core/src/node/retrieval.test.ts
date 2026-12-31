import { expect, it, vi } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { aliasTable, clean, lexicalTerms, queryProjection } from './queries.ts'
import { atomSearchText, retrievalProjection } from './projections.ts'
import { retain } from './episodes.ts'
import { buildIndex, recallQuality } from './retrieval.ts'
import { object, same, sourceRef } from './archive.ts'

const scope = {
  worldAddress: { tenantId: 't', worldId: 'w', branchId: 'b' },
  characterId: 'character:friend',
  asOfWorldSeq: 20,
}
const source: WorldJsonObject = {
  sourceId: 'event:1',
  sourceHash: 'hash:1',
  worldSeq: 1,
  knownTick: 1,
  characterId: scope.characterId,
  worldAddress: scope.worldAddress,
  epistemicKind: 'observed_action',
  text: '{}',
}

it('counts a short passage once and keeps Unicode boundaries and counts for split passages', async () => {
  const quote = '星期四🌙我想学琴'
  const speech = { ...source, epistemicKind: 'reported_speech', text: 'character:player said: ' + quote }
  const data = await retain({ scope, sources: [speech] }, async () => ({ atoms: [] }))
  const count = vi.fn((value: string) => [...value].length)
  const project = async (limit: number) => (await retrievalProjection(data, count, aliasTable(data), limit)).facts
  expect(await project(8)).toMatchObject([{ text: quote, searchTokens: 8 }])
  expect(count).toHaveBeenCalledTimes(1)
  expect(await project(4)).toMatchObject([
    { text: '星期四🌙', searchTokens: 4 },
    { text: '我想学琴', searchTokens: 4 },
  ])
  await expect(project(0)).rejects.toThrow('Search token budget too small')
})

function retrievalIndex(): WorldJsonObject {
  const ref = sourceRef(source),
    units = [
      {
        id: 'retrieval:0',
        kind: 'fact',
        memoryId: 'atom:action',
        projectionLevel: 'event_atom',
        atomIds: ['atom:action'],
        sourceRefs: [ref],
        channels: ['action'],
        entities: ['entity:chest'],
        entityRoles: [{ id: 'entity:chest', roles: ['interaction:entityId'] }],
        text: '铜箱已经打开。',
        retrievalText: '铜箱已经打开。',
      },
      {
        id: 'retrieval:1',
        kind: 'fact',
        memoryId: 'atom:speech',
        projectionLevel: 'event_atom',
        atomIds: ['atom:speech'],
        sourceRefs: [ref],
        channels: ['speech'],
        entities: ['entity:chest'],
        entityRoles: [{ id: 'entity:chest', roles: ['mentioned'] }],
        text: '铜箱里仍有一把钥匙。',
        retrievalText: '铜箱里仍有一把钥匙。',
      },
    ]
  return {
    scope,
    sources: [source],
    units,
    vectors: [Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)), Array(384).fill(0)],
    links: [],
    stats: {},
  }
}

it('keeps semantic neighbors optional without changing ranking or the selected evidence', async () => {
  const index = retrievalIndex()
  const facts = Array.from({ length: 64 }, (_, i) => ({
    ...(index.units as WorldJsonObject[])[0]!,
    id: 'view:' + i,
    memoryId: 'atom:' + i,
    atomIds: ['atom:' + i],
    retrievalText: '车站' + i,
  }))
  const passages = { scope, sources: [source], facts }
  const vector = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0))
  let componentReads = 0
  Object.defineProperty(vector, 0, {
    get() {
      componentReads++
      return 1
    },
  })
  const encode = async (values: readonly string[]) => values.map(() => vector)
  const base = await buildIndex(passages, encode)
  expect(componentReads).toBeLessThanOrEqual(64 * 2)
  expect(base.stats).toMatchObject({ semanticEdges: 0 })
  const diagnostics = await buildIndex(passages, encode, undefined, undefined, { semanticEdges: true })
  expect(diagnostics.stats).toMatchObject({ semanticEdges: 64 * 8 })
  const query = { mode: 'search', semanticQuery: '车站', keywordTerms: ['车站'], entitySeeds: [] }
  const recall = await recallQuality(base, scope, query, encode)
  const detailed = await recallQuality(diagnostics, scope, query, encode)
  expect(detailed.expansionPaths).not.toEqual([])
  expect(recall.results).toHaveLength(32)
  expect(recall.results).toEqual(detailed.results)
  expect(recall.rawScores).toEqual(detailed.rawScores)
})

it('compares canonical UTF-8 bytes without expanding each byte into a JSON property', () => {
  const left = { z: '中文🗝'.repeat(200), a: 1 }
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    expect(same(left, { a: 1, z: left.z })).toBe(true)
    expect(same(left, { a: 2, z: left.z })).toBe(false)
    expect(stringify.mock.calls.filter(([value]) => value instanceof Uint8Array)).toHaveLength(0)
  } finally {
    stringify.mockRestore()
  }
})

it('matches Python casefold tokenization and whitespace rules for Unicode text', () => {
  expect(lexicalTerms('Straße ſhade ﬃancée')).toEqual(['strasse', 'shade', 'ffianc', 'e'])
  const aliases: WorldJsonObject = { people: [], characterIds: [] }
  expect(clean('甲\u0085乙\ufeff', aliases)).toBe('甲 乙\ufeff')
})

it('matches the formal bridge action projection including its result description', () => {
  expect(
    atomSearchText({
      evidence: {
        channel: 'action',
        context: JSON.stringify({
          actorId: 'character:player',
          actionType: 'interact',
          status: 'accepted',
          interaction: { interactionId: 'interaction:inspect', entityId: 'entity:chest' },
          resultDescription: '不进入 Python 的 action_text 投影',
        }),
      },
    }),
  ).toBe('观察到行动结果：player，inspect，对象chest 不进入 Python 的 action_text 投影')
})

it('encodes repeated retrieval passages once in first-seen order and maps vectors back', async () => {
  const ref = sourceRef(source),
    projected: WorldJsonObject = {
      scope,
      sources: [source],
      facts: ['same', 'same', 'other'].map((value, i) => ({
        id: `retrieval:${i}`,
        kind: 'fact',
        memoryId: `atom:${i}`,
        projectionLevel: 'event_atom',
        atomIds: [`atom:${i}`],
        sourceRefs: [ref],
        entities: [],
        text: value,
        retrievalText: value,
      })),
      episodes: [],
      observations: [],
    },
    sameVector = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)),
    otherVector = Array(384).fill(0),
    encode = vi.fn(async (texts: readonly string[]) => texts.map(text => (text === 'same' ? sameVector : otherVector))),
    index = await buildIndex(projected, encode)
  expect(encode).toHaveBeenCalledExactlyOnceWith(['same', 'other'], false)
  expect(index.vectors).toEqual([sameVector, sameVector, otherVector])
})

it('counts a Han unigram only in documents where it occurs, independently of dense similarity', async () => {
  const index = retrievalIndex()
  const units = Array.from({ length: 100 }, (_, i) => ({
    ...(index.units as WorldJsonObject[])[0]!,
    id: 'view:' + i,
    memoryId: 'atom:' + i,
    atomIds: ['atom:' + i],
    retrievalText: i === 0 ? '猫' : '狗',
  }))
  const vectors = units.map(() => [1, 0])
  const query = { mode: 'search', semanticQuery: '猫 狗', keywordTerms: ['猫', '狗'], entitySeeds: [] }
  const result = await recallQuality(
    { ...index, units, vectors, stats: { embeddingModel: 'fixture', dimensions: 2 } },
    scope,
    query,
    async () => [[0, 1]],
  )
  const scores = result.rawScores as WorldJsonObject[]
  expect(scores[0]).toMatchObject({ matchedTerms: ['猫'], semanticSimilarity: 0, accepted: true })
  expect(scores[0]!.bm25Score).toBeCloseTo(Math.log(1 + (100 - 1 + 0.5) / (1 + 0.5)), 8)
  expect(scores[1]!.bm25Score).toBeCloseTo(Math.log(1 + (100 - 99 + 0.5) / (99 + 0.5)), 8)
  expect(scores[1]!.accepted).toBe(false)
  expect(result.results).toMatchObject([{ id: 'atom:0' }])
})

it('counts repeated Han terms once for document frequency and twice for term frequency', async () => {
  const index = retrievalIndex()
  const units = ['猫猫', '猫', '狗'].map((retrievalText, i) => ({
    ...(index.units as WorldJsonObject[])[0]!,
    id: 'view:' + i,
    memoryId: 'atom:' + i,
    atomIds: ['atom:' + i],
    retrievalText,
  }))
  const vectors = units.map(() => [1, 0])
  const query = { mode: 'search', semanticQuery: '猫', keywordTerms: ['猫'], entitySeeds: [] }
  const result = await recallQuality(
    { ...index, units, vectors, stats: { embeddingModel: 'fixture', dimensions: 2 } },
    scope,
    query,
    async () => [[0, 1]],
  )
  const scores = result.rawScores as WorldJsonObject[]
  const idf = Math.log(1 + (3 - 2 + 0.5) / (2 + 0.5))
  // The first document has one bigram and two occurrences of the requested unigram.
  const average = (3 + 1 + 1) / 3
  expect(scores[0]!.bm25Score).toBeCloseTo((idf * 2 * 2.5) / (2 + 1.5 * (0.25 + (0.75 * 3) / average)), 8)
  expect(scores[1]!.bm25Score).toBeCloseTo((idf * 2.5) / (1 + 1.5 * (0.25 + 0.75 / average)), 8)
  expect(scores[2]!.bm25Score).toBe(0)
})

it('keeps one searchable Han character below the Python low-information threshold', async () => {
  const projection = await queryProjection(
    {
      context: { character: { characterId: scope.characterId }, scene: {}, stimulus: [] },
      recallEvidence: { query: '钥' },
    },
    undefined,
    value => value.length,
  )
  expect(projection).toMatchObject({
    semanticQuery: '',
    keywordTerms: [],
    mode: 'skip',
    contentChars: 1,
    tokenCount: 0,
  })
})

it('projects exact accepted object actions and retrieves only non-action evidence without an E5 query', async () => {
  const query = await queryProjection(
      {
        context: {
          character: { characterId: 'character:player', name: '旅人' },
          scene: {},
          stimulus: [
            {
              value: {
                content: {
                  actorId: 'character:player',
                  actionType: 'interact',
                  status: 'accepted',
                  interaction: { entityId: 'entity:chest' },
                },
              },
            },
          ],
        },
      },
      undefined,
      value => value.length,
    ),
    encode = vi.fn(async () => {
      throw new Error('exact object recall must not encode a query')
    }),
    result = await recallQuality(retrievalIndex(), scope, query, encode)
  expect(query).toMatchObject({ mode: 'entity', requiredEntityIds: ['entity:chest'] })
  expect(encode).not.toHaveBeenCalled()
  expect(result.memoryArmResults).toMatchObject({ semantic: [], bm25: [], graph: ['atom:speech'], temporal: [] })
  expect(result.results).toMatchObject([{ id: 'atom:speech' }])
})

it('validates temporal and semantic diagnostics before returning a skipped query', async () => {
  const index = { ...retrievalIndex(), links: [['retrieval:0', 'foreign', 'temporal', 0.5, null]] }
  await expect(
    recallQuality(index, scope, { mode: 'skip', semanticQuery: '', skipReason: 'low information' }, async () => []),
  ).rejects.toThrow('Invalid or foreign graph edge')
})

it('rejects alias history from another character, branch, or future knowledge tick', () => {
  const doc = { scope, sources: [source] },
    entry: WorldJsonObject = {
      scope: { worldAddress: scope.worldAddress, characterId: scope.characterId },
      worldSeq: 1,
      people: [{ characterId: 'character:friend', name: '夏遥' }],
    }
  expect(() =>
    aliasTable(doc, [{ ...entry, scope: { ...object(entry.scope), characterId: 'character:other' } }]),
  ).toThrow()
  expect(() =>
    aliasTable(doc, [
      { ...entry, scope: { ...object(entry.scope), worldAddress: { ...scope.worldAddress, branchId: 'other' } } },
    ]),
  ).toThrow()
  expect(aliasTable(doc, [{ ...entry, worldSeq: 21 }]).people).toEqual([])
})
