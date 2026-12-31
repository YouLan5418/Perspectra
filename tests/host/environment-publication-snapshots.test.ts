import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { CharacterViewBuilder } from '@perspectra/core/store'
import { authoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { digest, exportDigest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { ExperimentTime } from '../../apps/host/src/simulation/debug/experiment.ts'
import { options } from '../../apps/host/src/simulation/debug/player-menu.ts'
import { WorldTrace } from '../../apps/host/src/simulation/debug/timeline.ts'
import {
  DEFAULT_PAGE_MAX_BYTES,
  type EnvironmentMethod,
  type EnvironmentParams,
  type EnvironmentSnapshotRef,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { decodeEnvironmentRequest, EnvironmentFault } from '../../apps/host/src/simulation/environment/validate.ts'
import {
  openFrozenPublication,
  type FrozenPublication,
} from '../../apps/host/src/simulation/environment/publication.ts'
import {
  EnvironmentSnapshotStore,
  playerMenuDigest,
  type EnvironmentSnapshotPrefix,
  type PreparedRestore,
} from '../../apps/host/src/simulation/environment/snapshots.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import type { SnapshotCommand } from '../workers/environment-snapshot-worker.ts'

const determinism = {
  clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
  seed: '0000000000002026',
  generator: 'splitmix64/v1',
  profile: 'recorded',
} as const
const protocols = { default: 'native_multi' } as const
const fault = (code: string) => expect.objectContaining({ diagnostic: expect.objectContaining({ code }) })
const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 5 })
function scratch() {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'env-store-')))
  onTestFinished(() => remove(path))
  return path
}

it('freezes one publication, binds only approved non-secret plugin defaults/settings and detects disk drift', async () => {
  const home = scratch()
  const root = join(home, 'pack')
  writeFixture(root, 'investigation')
  const file = join(root, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  manifest.plugins.probe = { version: '1.0.0' }
  writeFileSync(file, JSON.stringify(manifest))
  const entry = join(home, 'probe.mjs')
  const sidecar = join(home, 'probe.plugin.json')
  const settingsFile = join(home, 'settings.json')
  const plugin = { id: 'probe', version: '1.0.0' }
  const config = {
    ratio: { type: 'number', title: '比例', default: 0.25 },
    enabled: { type: 'boolean', title: '启用' },
    apiKey: { type: 'string', title: '凭据', secret: true },
  }
  const descriptor = { ...plugin, services: ['rules'], name: 'Probe', config }
  writeFileSync(sidecar, JSON.stringify(descriptor))
  writeFileSync(
    entry,
    `
    export const hostApi = '2.0'
    export const packPlugin = {id:'probe', version:'1.0.0', dataVersion:2}
    export default function apply(ctx, config) {
      if (!config.enabled || config.ratio !== 0.25) throw new Error('wrong behavior config')
    }
  `,
  )
  const setting = { id: 'installed-probe', path: entry, enabled: true, nativeAllowed: true, config: { enabled: true } }
  const unrelated = {
    ...setting,
    id: 'other',
    path: join(home, 'other.mjs'),
    enabled: false,
    config: { token: 'private-value' },
  }
  const credentials = { ...setting, config: { apiKey: 'private-value' } }
  await expect(openFrozenPublication(root, { plugins: [credentials] })).rejects.toThrow(fault('INVALID_PLUGIN_CONFIG'))
  writeFileSync(
    sidecar,
    JSON.stringify({
      ...descriptor,
      config: { ...config, apiKey: { ...config.apiKey, secret: false } },
    }),
  )
  await expect(openFrozenPublication(root, { plugins: [credentials] })).rejects.toThrow(fault('INVALID_PLUGIN_CONFIG'))
  writeFileSync(sidecar, JSON.stringify(descriptor))
  writeFileSync(settingsFile, JSON.stringify([setting, unrelated]))
  const frozen = await openFrozenPublication(root, { settingsFile })
  try {
    expect(frozen.path).toContain('perspectra-env-publication-')
    expect(frozen.pack.plugins).toEqual([
      {
        ...plugin,
        artifactDigest: digest(readFileSync(entry)),
        dataVersion: 2,
        configDigest: digest(
          Buffer.from(
            JSON.stringify([
              ['enabled', true],
              ['ratio', 0.25],
            ]),
          ),
        ),
      },
    ])
    expect(JSON.stringify(frozen.pack)).not.toMatch(/private-value|apiKey|token|probe\.mjs/u)
    expect(Object.isFrozen(frozen.pack.plugins[0])).toBe(true)
    expect(frozen.withPlugins(() => authoringPlugins().map(p => p.id))).toEqual([setting.id])
    const other = await openFrozenPublication(root, { plugins: [{ ...setting, config: { enabled: false } }] })
    try {
      expect(other.pack.plugins[0]!.configDigest).not.toBe(frozen.pack.plugins[0]!.configDigest)
      writeFileSync(file, 'not valid JSON')
      const { instance, time } = await openWorld(frozen)
      const store = new EnvironmentSnapshotStore(root, home)
      try {
        const ref = await store.save('configured', instance, frozen.engine, {
          ...prefix,
          ...(await inspect(instance)),
          pack: {
            ...frozen.pack,
            plugins: frozen.pack.plugins.map(plugin => ({ ...plugin, config: credentials.config, path: entry })),
          },
          nextStepCount: 0,
          queue: instance.previewRuntime.experiment!.queue()!,
          cursor: time.cursor(),
        })
        const checkpoint = join(
          home,
          '.perspectra-env',
          'snapshots',
          digest(Buffer.from(realpathSync(root))).slice(7),
          ref.publicationId,
          'checkpoint.json',
        )
        expect(readFileSync(checkpoint, 'utf8')).not.toMatch(/private-value|apiKey|token|probe\.mjs/u)
        store.prepareRestore(ref, frozen.pack, frozen.engine, determinism, undefined, protocols).release()
        expect(() => store.prepareRestore(ref, other.pack, other.engine, determinism, undefined, protocols)).toThrow(
          fault('INCOMPATIBLE_SNAPSHOT'),
        )
        expect(store.drop(ref).dropped).toBe(true)
      } finally {
        await instance.close()
      }
    } finally {
      other.close()
    }
    for (let i = 0; i < 3; i++) {
      frozen.verifyLivePlugins()
      expect(await exportDigest(frozen.path)).toBe(frozen.pack.exportDigest)
    }
    writeFileSync(settingsFile, JSON.stringify([{ ...setting, config: { enabled: false } }]))
    expect(frozen.verifyLivePlugins).toThrow(fault('PLUGINS_CHANGED'))
    writeFileSync(settingsFile, JSON.stringify([setting]))
    frozen.verifyLivePlugins()
    writeFileSync(sidecar, JSON.stringify({ ...descriptor, version: '1.0.1' }))
    expect(frozen.verifyLivePlugins).toThrow(fault('PLUGINS_CHANGED'))
    writeFileSync(sidecar, JSON.stringify(descriptor))
    appendFileSync(entry, '\n// different bytes')
    expect(() =>
      frozen.withPlugins(() => {
        throw new Error('opened stale plugin')
      }),
    ).toThrow(fault('PLUGINS_CHANGED'))
  } finally {
    frozen.close()
  }
  frozen.close()
  expect(existsSync(frozen.path)).toBe(false)
  expect(frozen.verifyLivePlugins).toThrow(fault('PUBLICATION_CLOSED'))
  writeFileSync(file, JSON.stringify(manifest))
  await expect(openFrozenPublication(root, { settingsFile })).rejects.toThrow(fault('PLUGINS_CHANGED'))
}, 30000)

it('hashes stable player choices and expression rights independently of transient menu labels and indices', () => {
  const menu = {
    candidates: [{ selector: { move: 'room' }, argumentSchema: { type: 'object' }, label: '门厅', choice: 1 }],
    expression: { speech: 'free', narration: true },
    canWait: false,
  }
  const hash = playerMenuDigest(menu)
  const changed = [{ ...menu.candidates[0]!, label: '入口', choice: 77 }]
  expect(playerMenuDigest({ ...menu, candidates: changed })).toBe(hash)
  expect(playerMenuDigest({ ...menu, canWait: true })).not.toBe(hash)
  expect(playerMenuDigest({ ...menu, expression: { speech: 'none', narration: true } })).not.toBe(hash)
  expect(playerMenuDigest({ ...menu, candidates: [{ ...changed[0]!, selector: { move: 'out' } }] })).not.toBe(hash)
  expect(playerMenuDigest({ ...menu, candidates: [{ ...changed[0]!, argumentSchema: { type: 'string' } }] })).not.toBe(
    hash,
  )
})

let root: string
let publication: FrozenPublication
let sim: LensSimulation
let prefix: EnvironmentSnapshotPrefix

async function openWorld(frozen: FrozenPublication, reader?: PreparedRestore) {
  const time = new ExperimentTime(determinism, () => {}, reader?.value.cursor)
  const instance = await frozen.withPlugins(() =>
    LensSimulation.open(frozen.path, reader?.value.start ?? {}, undefined, {
      dispatch: async () => ({ calls: [], settle() {} }),
      modes: new Map(),
      timeout: ms => AbortSignal.timeout(ms),
      ...(reader ? { restore: reader.restore } : {}),
      experiment: {
        now: time.now,
        random: source => time.random(source),
        wakeAt: at => time.wakeAt(at),
        ...(reader ? { resume: reader.value.queue } : {}),
      },
    }),
  )
  return { instance, time }
}

async function inspect(instance: LensSimulation) {
  const trace = new WorldTrace(instance)
  try {
    const state = await instance.state()
    const menu = playerMenuDigest({
      candidates: options(state, trace.opened),
      expression: projectPlayerView(state).expression,
      canWait: state.canWait === true,
    })
    return { head: trace.journal.head, activeActivities: trace.origins(), playerMenuDigest: menu }
  } finally {
    trace.close()
  }
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'env-pack-')))
  writeFixture(root, 'investigation')
  publication = await openFrozenPublication(root)
  const { instance, time } = await openWorld(publication)
  sim = instance
  const result = await sim.step({ kind: 'say', text: '现在开始调查。' })
  expect(result.error).toBeUndefined()
  prefix = {
    ...(await inspect(sim)),
    start: {},
    pack: publication.pack,
    queue: sim.previewRuntime.experiment!.queue()!,
    determinism,
    protocols,
    cursor: time.cursor(),
    nextStepCount: 1,
    sourceProjectId: 'original',
    sourceCreateSeq: 7,
    sourceRequestId: 'save-1',
  }
}, 60000)

afterAll(async () => {
  try {
    await sim?.close()
  } finally {
    publication?.close()
    if (root) remove(root)
  }
})

function stores() {
  const home = scratch()
  const first = new EnvironmentSnapshotStore(root, home)
  const second = new EnvironmentSnapshotStore(join(root, '.'), home)
  const dir = join(home, '.perspectra-env', 'snapshots', digest(Buffer.from(root)).slice(7))
  const args = (ref: EnvironmentSnapshotRef) =>
    [ref, publication.pack, publication.engine, determinism, undefined, protocols] as const
  const save = () => first.save('same', sim, publication.engine, prefix)
  const prepare = (ref: EnvironmentSnapshotRef) => second.prepareRestore(...args(ref))
  return { home, first, second, dir, save, prepare }
}

function wire<M extends EnvironmentMethod>(method: M, params: EnvironmentParams<M>): EnvironmentParams<M> {
  const decoded = decodeEnvironmentRequest(
    JSON.stringify({ projectId: 'original', requestId: 'req-1', method, params }),
  )
  expect(decoded.method).toBe(method)
  return decoded.params as EnvironmentParams<M>
}

it('round-trips the same six fields through save, list, create, restore and drop with canonical protocols', async () => {
  const { first, second, save } = stores()
  const expected = {
    instance: 'inst',
    branch: 'main',
    generation: 1,
    revision: 0,
    headSeq: prefix.head.headSeq,
    headHash: prefix.head.headHash,
  }
  const { id, title } = wire('snapshot.save', { expected, id: 'named', title: '调查第一天' })
  const ref = await first.save(id, sim, publication.engine, {
    ...prefix,
    protocols: {},
    title: title!,
    sourceRequestId: 'req-1',
  })
  const other = await save()
  expect(ref.prefixDigest).toBe(other.prefixDigest)
  expect(ref.digest).not.toBe(other.digest)
  expect(Object.keys(ref).sort()).toEqual([
    'digest',
    'format',
    'id',
    'prefixDigest',
    'producerEngineDigest',
    'publicationId',
  ])
  const page = second.list(wire('snapshot.list', { after: 0 }))
  const item = page.snapshots.find(row => row.snapshot.id === id)!
  expect(item).toStrictEqual({
    snapshot: ref,
    title,
    origin: { sourceProjectId: 'original', sourceCreateSeq: 7, sourceRequestId: 'req-1' },
    savedAt: expect.any(String),
    head: prefix.head,
    nextStepCount: 1,
  })
  const create = wire('create', {
    createSeq: 8,
    start: { snapshot: item.snapshot },
    pack: publication.pack,
    determinism,
  })
  if (!('snapshot' in create.start)) throw new Error('expected snapshot start')
  const reader = second.prepareRestore(
    create.start.snapshot,
    create.pack,
    publication.engine,
    create.determinism,
    create.mind,
    create.protocols,
  )
  expect(reader.value.protocols).toEqual(protocols)
  reader.release()
  expect(() => reader.verify(sim, prefix.head, prefix.playerMenuDigest)).toThrow(fault('RESTORE_NOT_COMPLETED'))
  expect(first.drop(wire('snapshot.drop', { snapshot: item.snapshot }).snapshot)).toEqual({ dropped: true })
  second.prepareRestore(other, publication.pack, publication.engine, determinism).release()
  expect(first.drop(other)).toEqual({ dropped: true })
  const implicit = { ...prefix }
  delete implicit.protocols
  delete implicit.sourceCreateSeq
  const fork = await second.save('fork', sim, publication.engine, implicit)
  expect(fork.prefixDigest).toBe(ref.prefixDigest)
  expect(first.list().snapshots[0]!.origin).toEqual({ sourceProjectId: 'original', sourceRequestId: 'save-1' })
  first.prepareRestore(fork, publication.pack, publication.engine, determinism, undefined, {}).release()
  expect(second.drop(fork)).toEqual({ dropped: true })
})

it('binds character protocol overrides and rejects unsupported snapshot identities at the store too', async () => {
  const { first, second, dir } = stores()
  const save = (id: string, change: Partial<EnvironmentSnapshotPrefix>) =>
    first.save(id, sim, publication.engine, { ...prefix, ...change })
  for (const id of ['a'.repeat(81), 'x/y', 'a.b', '空格'])
    await expect(save(id, {})).rejects.toThrow(fault('INVALID_SNAPSHOT'))
  await expect(
    save('ok', { determinism: { ...determinism, profile: 'strict' } as unknown as typeof determinism }),
  ).rejects.toThrow(fault('INVALID_SNAPSHOT'))
  await expect(
    save('ok', {
      pack: {
        ...publication.pack,
        plugins: [{ id: 'probe', version: '1', artifactDigest: publication.engine.digest, configDigest: '' }],
      },
    }),
  ).rejects.toThrow(fault('INVALID_SNAPSHOT'))
  expect(readdirSync(dir)).toEqual([])
  const characters = { 'character:investigator': 'legacy_single' } as const
  const ref = await save('A'.repeat(80), { protocols: { characters } })
  const restore = (modes: EnvironmentSnapshotPrefix['protocols']) =>
    second.prepareRestore(ref, publication.pack, publication.engine, determinism, undefined, modes)
  expect(() => restore({})).toThrow(fault('INCOMPATIBLE_SNAPSHOT'))
  restore({ ...protocols, characters }).release()
  expect(() => first.drop({ ...ref, id: 'a'.repeat(81) })).toThrow(EnvironmentFault)
  first.drop(ref)
})

it('pins a snapshot listing to its initial upper bound and accounts for UTF-8 result bytes', async () => {
  const { first, second, save } = stores()
  await save()
  await first.save('second', sim, publication.engine, { ...prefix, title: '分页边界🧭'.repeat(20) })
  await save()
  const batch = first.list()
  const keys = batch.snapshots.map(item => item.savedAt + item.snapshot.publicationId)
  expect(keys).toEqual([...keys].sort())
  const two = first.list({ limit: 2 })
  const bytes = Buffer.byteLength(JSON.stringify(two))
  expect(second.list({ maxBytes: bytes })).toEqual(two)
  expect(first.list({ maxBytes: bytes - 1 }).snapshots).toHaveLength(1)
  const one = first.list({ maxBytes: 1 })
  expect(one.snapshots).toHaveLength(1)
  expect(one.more).toBe(true)
  const rest = second.list({ after: one.cursor })
  expect(rest.more).toBe(false)
  expect([...one.snapshots, ...rest.snapshots]).toEqual(batch.snapshots)
  await save()
  expect(second.list({ after: one.cursor })).toEqual(rest)
  expect(first.list().snapshots).toHaveLength(4)
  expect(first.list({ after: rest.cursor })).toEqual({ snapshots: [], cursor: '', more: false })
  for (const page of [
    { after: 'bad' },
    { limit: 0 },
    { limit: 501 },
    { maxBytes: DEFAULT_PAGE_MAX_BYTES + 1 },
    { maxBytes: 0 },
  ])
    expect(() => first.list(page)).toThrow(fault('INVALID_PAGE'))
})

it('defaults to 50 snapshots and continues at the 51st publication', async () => {
  const { first, second, save } = stores()
  for (let index = 0; index < 51; index++) await save()
  const page = first.list()
  expect(page.snapshots).toHaveLength(50)
  expect(page.more).toBe(true)
  const next = second.list({ after: page.cursor })
  expect(next.snapshots).toHaveLength(1)
  expect(next.more).toBe(false)
  expect([...page.snapshots, ...next.snapshots]).toEqual(first.list({ after: 0, limit: 500 }).snapshots)
}, 30000)

it('excludes a later publication whose timestamp ties the ceiling and whose UUID sorts inside the batch', async () => {
  const { first, second, save, dir } = stores()
  vi.useFakeTimers({ toFake: ['Date'] })
  let refs: EnvironmentSnapshotRef[]
  try {
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'))
    refs = [await save(), await save(), await save(), await save()]
  } finally {
    vi.useRealTimers()
  }
  // Simulate a producer that has written its checkpoint but hasn't renamed its stage yet.
  const ids = refs.map(ref => ref.publicationId).sort()
  const late = join(dir, ids[1]!)
  const staged = join(dir, '.pending-late')
  renameSync(late, staged)
  const firstPage = first.list({ limit: 1 })
  expect(firstPage.snapshots[0]!.snapshot.publicationId).toBe(ids[0])
  const before = second.list({ after: firstPage.cursor })
  expect(before.snapshots.map(row => row.snapshot.publicationId)).toEqual(ids.slice(2))
  renameSync(staged, late)
  expect(first.list({ after: firstPage.cursor })).toEqual(before)
  expect(first.list().snapshots.map(row => row.snapshot.publicationId)).toEqual(ids)
})

it('publishes a minimal prefix and restores a real isolated Host after the producer closes', async () => {
  const { first, second, dir, prepare } = stores()
  const producer = await openWorld(publication)
  const extra = {
    ...prefix,
    ...(await inspect(producer.instance)),
    cursor: producer.time.cursor(),
    queue: producer.instance.previewRuntime.experiment!.queue()!,
    steps: [{ id: 'never-persist' }],
    token: 'never-persist',
  }
  const ref = await first
    .save('starting-point', producer.instance, publication.engine, extra)
    .finally(() => producer.instance.close())
  const location = join(dir, ref.publicationId)
  expect(readdirSync(location).sort()).toEqual(['checkpoint.json', 'readers', 'tail'])
  const bytes = readFileSync(join(location, 'checkpoint.json'))
  expect(digest(bytes)).toBe(ref.digest)
  expect(bytes.toString()).not.toMatch(/never-persist|"steps"/u)
  expect(second.list().snapshots).toMatchObject([
    {
      snapshot: ref,
      title: 'starting-point',
      origin: { sourceProjectId: 'original', sourceCreateSeq: 7, sourceRequestId: 'save-1' },
    },
  ])
  const reader = prepare(ref)
  try {
    expect(reader.value).toMatchObject({ nextStepCount: 1, protocols, playerMenuDigest: extra.playerMenuDigest })
    expect(() => first.drop(ref)).toThrow(fault('SNAPSHOT_BUSY'))
    const { instance, time } = await openWorld(publication, reader)
    try {
      expect(time.cursor()).toEqual(extra.cursor)
      const { head, playerMenuDigest: menu } = await inspect(instance)
      reader.verify(instance, head, menu)
      const state = await instance.state()
      const trace = new WorldTrace(instance)
      try {
        const candidates = options(state, trace.opened)
        expect(candidates.length).toBeGreaterThan(0)
        candidates[0]!.argumentSchema = { ...candidates[0]!.argumentSchema, required: ['extra'] }
        const changedMenu = playerMenuDigest({
          candidates,
          expression: projectPlayerView(state).expression,
          canWait: state.canWait === true,
        })
        expect(() => reader.verify(instance, head, changedMenu)).toThrow(fault('RESTORE_DIVERGED'))
      } finally {
        trace.close()
      }
      const lines = instance.perceived()
      const read = CharacterViewBuilder.prototype.readFieldsFromEvents
      const view = vi.spyOn(CharacterViewBuilder.prototype, 'readFieldsFromEvents').mockImplementationOnce(function (
        this: CharacterViewBuilder,
        ...args
      ) {
        return { ...read.call(this, ...args), locationId: 'changed' }
      })
      try {
        expect(instance.perceived()).toEqual(lines)
        expect(() => reader.verify(instance, head, menu)).toThrow(fault('RESTORE_DIVERGED'))
      } finally {
        view.mockRestore()
      }
      reader.verify(instance, head, menu)
      expect(() => reader.verify(instance, head, digest(Buffer.from('wrong')))).toThrow(fault('RESTORE_DIVERGED'))
      expect(() => reader.verify(instance, { ...head, tick: head.tick + 1 }, menu)).toThrow(fault('RESTORE_DIVERGED'))
      expect(readdirSync(join(location, 'readers'))).toEqual([])
      expect(first.drop(ref)).toEqual({ dropped: true })
      const result = await instance.step({ kind: 'say', text: '现在开始调查。' })
      expect(result.error).toBeUndefined()
      expect(instance.perceived()).toEqual(sim.perceived())
    } finally {
      await instance.close()
    }
  } finally {
    reader.release()
  }
}, 30000)

it('never reuses publication identities, paginates live entries and cannot delete a replacement', async () => {
  const { first, second, dir, save, home, prepare } = stores()
  const a = await save()
  const b = await save()
  expect(a.publicationId).not.toBe(b.publicationId)
  expect(a.prefixDigest).toBe(b.prefixDigest)
  mkdirSync(join(dir, '.pending-incomplete'))
  mkdirSync(join(dir, '.trash-retired'))
  const page = first.list({ after: 0, limit: 1 })
  expect(page.more).toBe(true)
  const next = second.list({ after: page.cursor, limit: 1 })
  expect(next.more).toBe(false)
  expect([...page.snapshots, ...next.snapshots].map(item => item.snapshot)).toEqual(expect.arrayContaining([a, b]))
  expect(new EnvironmentSnapshotStore(home, home).list()).toEqual({ snapshots: [], cursor: '', more: false })
  expect(() => first.drop({ ...a, publicationId: b.publicationId })).toThrow(fault('SNAPSHOT_CORRUPT'))
  expect(first.drop(a).dropped).toBe(true)
  const c = await save()
  expect(c.publicationId).not.toBe(a.publicationId)
  expect(second.drop(a).dropped).toBe(false)
  expect(() => prepare(a)).toThrow(fault('UNKNOWN_SNAPSHOT'))
  expect(first.list().snapshots.map(i => i.snapshot)).toEqual(expect.arrayContaining([b, c]))
  const r1 = prepare(b)
  const r2 = prepare(b)
  r1.release()
  expect(() => first.drop(b)).toThrow(fault('SNAPSHOT_BUSY'))
  r2.release()
  expect(first.drop(b).dropped).toBe(true)
  expect(second.drop(c).dropped).toBe(true)
  expect(first.list().snapshots).toEqual([])
})

it('rejects changed pack, plugins, seed, engine, modes, forged references and paths without leaving a reader', async () => {
  const { first, second, prepare, dir, save } = stores()
  const ref = await save()
  const { pack, engine } = publication
  const other = digest(Buffer.from('other'))
  const plugins = [{ id: 'probe', version: '1', artifactDigest: other, configDigest: other }]
  const check = (...args: Parameters<typeof first.prepareRestore>) =>
    expect(() => second.prepareRestore(...args)).toThrow(fault('INCOMPATIBLE_SNAPSHOT'))
  check(ref, { ...pack, packHash: other }, engine, determinism, undefined, protocols)
  check(ref, { ...pack, plugins }, engine, determinism, undefined, protocols)
  check(ref, pack, { ...engine, digest: other }, determinism, undefined, protocols)
  check(ref, pack, engine, { ...determinism, seed: '0000000000000027' }, undefined, protocols)
  check(ref, pack, engine, determinism, 'reflect', protocols)
  check(ref, pack, engine, determinism, undefined, { default: 'batch_single' })
  for (const publicationId of [
    '..',
    '../other',
    'C:\\tmp',
    ref.publicationId + '/..',
    '/etc',
    ref.publicationId + '\0',
  ]) {
    expect(() => prepare({ ...ref, publicationId })).toThrow(fault('INVALID_SNAPSHOT'))
    expect(() => first.drop({ ...ref, publicationId })).toThrow(fault('INVALID_SNAPSHOT'))
  }
  for (const changed of [
    { id: 'other' },
    { digest: other },
    { prefixDigest: other },
    { producerEngineDigest: other },
  ]) {
    expect(() => prepare({ ...ref, ...changed })).toThrow(fault('SNAPSHOT_CORRUPT'))
    expect(() => first.drop({ ...ref, ...changed })).toThrow(fault('SNAPSHOT_CORRUPT'))
  }
  expect(readdirSync(join(dir, ref.publicationId, 'readers'))).toEqual([])
  expect(first.drop(ref).dropped).toBe(true)
})

it('rejects modified metadata and corrupted backup bytes, releasing on both failure paths', async () => {
  const { first, dir, save, prepare, home } = stores()
  const ref = await save()
  const path = join(dir, ref.publicationId)
  const file = join(path, 'checkpoint.json')
  const bytes = readFileSync(file)
  for (const change of [
    { nextStepCount: 42 },
    { id: 'other' },
    { title: 'edited' },
    { sourceProjectId: 'foreign' },
    { sourceCreateSeq: 9 },
    { sourceRequestId: 'forged' },
    { savedAt: '2099-01-01T00:00:00.000Z' },
  ]) {
    writeFileSync(file, JSON.stringify({ ...JSON.parse(bytes.toString()), ...change }))
    expect(first.list().snapshots).toEqual([])
    expect(() => prepare(ref)).toThrow(fault('SNAPSHOT_CORRUPT'))
    expect(() => prepare({ ...ref, digest: digest(readFileSync(file)) })).toThrow(fault('SNAPSHOT_CORRUPT'))
    expect(readdirSync(join(path, 'readers'))).toEqual([])
  }
  writeFileSync(file, bytes)
  const world = readdirSync(join(path, 'tail')).find(name => name.startsWith('world.sqlite'))!
  appendFileSync(join(path, 'tail', world), 'changed')
  const reader = prepare(ref)
  await expect(reader.restore(join(home, 'target'))).rejects.toThrow(fault('SNAPSHOT_CORRUPT'))
  expect(() => reader.verify(sim, prefix.head, prefix.playerMenuDigest)).toThrow(fault('RESTORE_NOT_COMPLETED'))
  expect(readdirSync(join(path, 'readers'))).toEqual([])
  await expect(reader.restore(join(home, 'retry'))).rejects.toThrow(fault('READER_CLOSED'))
})

it('protects an in-flight copy from early release, and never republishes after a failed physical cleanup', async () => {
  const { first, dir, save, prepare, home } = stores()
  const ref = await save()
  const handle = prepare(ref)
  const copying = handle.restore(join(home, 'target'))
  handle.release()
  expect(() => first.drop(ref)).toThrow(fault('SNAPSHOT_BUSY'))
  await copying
  const trash = join(dir, '.trash-' + ref.publicationId)
  mkdirSync(trash)
  writeFileSync(join(trash, 'block-rename'), 'occupied')
  expect(() => first.drop(ref)).toThrow(fault('SNAPSHOT_CLEANUP_FAILED'))
  expect(() => prepare(ref)).toThrow(fault('UNKNOWN_SNAPSHOT'))
  expect(first.list().snapshots).toEqual([])
  expect(first.drop(ref)).toEqual({ dropped: false })
  expect(existsSync(join(dir, ref.publicationId, 'readers'))).toBe(false)
})

it('reports missing snapshot storage as environment faults before listing or starting a backup', async () => {
  const { first, dir, save } = stores()
  remove(dir)
  expect(() => first.list()).toThrow(EnvironmentFault)
  await expect(save()).rejects.toBeInstanceOf(EnvironmentFault)
  expect(() => new EnvironmentSnapshotStore(dir)).toThrow(EnvironmentFault)
})

it('removes pending state when a real backup cannot be bound to the requested world head', async () => {
  const { first, dir } = stores()
  await expect(
    first.save('stale', sim, publication.engine, {
      ...prefix,
      head: { ...prefix.head, headSeq: prefix.head.headSeq + 1 },
    }),
  ).rejects.toThrow(fault('HEAD_CHANGED'))
  expect(readdirSync(dir)).toEqual([])
})

type Reply = { code: string; errno?: string }
function worker(home: string) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'tests/workers/environment-snapshot-worker.ts', root, home],
    {
      windowsHide: true,
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  )
  const exited = once(child, 'exit')
  function request(command?: SnapshotCommand) {
    return new Promise<Reply>((resolve, reject) => {
      const stopped = (code: number | null) => reject(new Error('snapshot worker exited ' + code))
      child.once('exit', stopped)
      child.once('message', (message: Reply) => {
        child.off('exit', stopped)
        resolve(message)
      })
      if (command) child.send(command)
    })
  }
  return {
    request,
    ready: request(),
    async close() {
      if (child.connected) child.disconnect()
      expect(await exited).toEqual([0, null])
    },
  }
}

it('races two independent Node processes for each immutable publication on the local filesystem', async () => {
  const { home, first, dir, save } = stores()
  expect(first.canOnlineDrop).toBe(true)
  const reader = worker(home)
  const writer = worker(home)
  const counts: Record<string, number> = {}
  const count = (reply: Reply) => {
    const key = reply.code + (reply.errno ? '/' + reply.errno : '')
    counts[key] = (counts[key] ?? 0) + 1
  }
  try {
    expect(await Promise.all([reader.ready, writer.ready])).toEqual([{ code: 'READY' }, { code: 'READY' }])
    const shared = await save()
    const acquire: SnapshotCommand = {
      action: 'prepare',
      args: [shared, publication.pack, publication.engine, determinism, undefined, protocols],
    }
    const workers = [reader, writer]
    expect(await Promise.all(workers.map(worker => worker.request(acquire)))).toEqual([
      { code: 'ACQUIRED' },
      { code: 'ACQUIRED' },
    ])
    expect(() => first.drop(shared)).toThrow(fault('SNAPSHOT_BUSY'))
    expect(await Promise.all(workers.map(worker => worker.request({ action: 'copy' })))).toEqual([
      { code: 'RESTORED' },
      { code: 'RESTORED' },
    ])
    expect(first.drop(shared).dropped).toBe(true)
    // Force both legal orders once, then launch 30 unscheduled collisions. A winning
    // reader keeps its reservation through the drop response so sequential success
    // after a finished restore cannot be mistaken for a violation of exclusion.
    for (let round = 0; round < 32; round++) {
      const ref = await save()
      const prepare = () =>
        reader.request({
          action: 'prepare',
          args: [ref, publication.pack, publication.engine, determinism, undefined, protocols],
        })
      const drop = () => writer.request({ action: 'drop', args: [ref] })
      let read: Reply, deleted: Reply
      if (round === 0) {
        read = await prepare()
        deleted = await drop()
      } else if (round === 1) {
        deleted = await drop()
        read = await prepare()
      } else if (round % 2) {
        ;[deleted, read] = await Promise.all([drop(), prepare()])
      } else {
        ;[read, deleted] = await Promise.all([prepare(), drop()])
      }
      count(deleted)
      if (round === 0) expect(deleted.code).toBe('SNAPSHOT_BUSY')
      if (round === 1) expect(deleted.code).toBe('DROPPED')
      if (deleted.code === 'SNAPSHOT_BUSY') {
        expect(read.code).toBe('ACQUIRED')
        const copied = await reader.request({ action: 'copy' })
        expect(copied.code).toBe('RESTORED')
        count(copied)
        expect(first.drop(ref).dropped).toBe(true)
      } else {
        expect(deleted.code).toBe('DROPPED')
        expect(read.code).toBe('UNKNOWN_SNAPSHOT')
        count(read)
      }
      expect(readdirSync(dir)).toEqual([])
    }
  } finally {
    await Promise.all([reader.close(), writer.close()])
    console.info('snapshot race', process.platform, counts)
  }
}, 90000)
