// Cross-check real public-fixture saves from two installed checkouts. Run in Bash from the new checkout:
//   script="$PWD/tests/experiments/state-save-reopen.mjs"; root=$(mktemp -d)
//   (cd "$OLD_CHECKOUT" && node --import tsx "$script" "$root" old)
//   node --import tsx "$script" "$root" new
// To also verify an initially absent status adapter or a retained independent calendar, repeat
// both commands with "blank" or "calendar" appended, using a new directory for each pair.
// Each new run gets fresh copies. Only the generated fixture in this temporary directory is opened.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const [directory, mode, profile = 'porch-note'] = process.argv.slice(2)
assert(['porch-note', 'blank', 'calendar'].includes(profile))
assert(directory && ['old', 'new'].includes(mode), 'Expected a fresh directory and old|new')
const root = realpathSync(directory)
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const baseline = '8ed23ecab15a713ebb98bd94ab9923d5f906a575'
if (mode === 'old') {
  assert.equal(sha, baseline)
  assert.deepEqual(readdirSync(root), [])
}
const log = result => console.log(JSON.stringify({ mode, profile, ...result }))
log({ sha, node: process.version })

// This driver lives only in the newer checkout. Resolve even workspace package exports from cwd.
const resolver = createRequire(join(process.cwd(), 'package.json'))
const load = specifier => import(pathToFileURL(resolver.resolve(specifier)).href)
const { WorldHostRuntime } = await load('./apps/host/src/runtime/world-runtime.ts')
const { projectPlayerView } = await load('./apps/host/src/runtime/frontend-adapter.ts')
const { preflightSave } = await load('./apps/host/src/save-preflight.ts')
const { PLUGIN_SET_FILE } = await load('./apps/host/src/runtime/plugin-set.ts')
const { WorldStore } = await load('@perspectra/core/store')
const { playerRoundNumber } = await load('@perspectra/sdk/contracts')
const { startFakeProvider, fakeModels } = await load('./tests/support/fake-provider.ts')
const { writeFixture } = await load('./tests/fixtures/world-source.ts')
const { createWorld } = await load('./apps/host/src/editor/workspace.ts')
const { saveRule } = await load('./apps/host/src/editor/rules.ts')
const { saveInteractionsDraft, interactionsDraft } = await load('./apps/host/src/editor/interaction-script.ts')
const { gameplayFile, interactionSource } = await load('./apps/host/src/editor/interaction-compiler.ts')
const { exportProject } = await load('./apps/host/src/editor/export.ts')
const { baseStatusFields } = await load('./apps/host/src/official-pack-metadata.ts')

const source = join(root, 'source'),
  published = join(root, 'published'),
  original = join(root, 'save')
const proof = join(root, 'proof.json')
const open = 'z-campus-open',
  slot = 'a-slot',
  counter = 'local-counter'
const keys = [counter, open, slot]
const values = { [counter]: [0, 1, 2], [open]: [false, true, false], [slot]: ['dawn', 'evening', 'dawn'] }
const actions = ['porch:open-campus', 'porch:close-campus']
const statusFile = 'scripts/status.js'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const history = events => digest(JSON.stringify(events))
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
function hashes(dir) {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(f => f.isFile())
      .map(f => {
        const path = join(f.parentPath, f.name)
        return [relative(dir, path), digest(readFileSync(path))]
      }),
  )
}

async function author(dir, removeOpen = false) {
  if (profile === 'porch-note') writeFixture(dir, 'porch-note')
  else await createWorld(dir, { title: '迎春', player: '学员', companion: '同学', location: '大堂' })
  const declare = row => saveRule(dir, { kind: 'variable', base: null, row })
  declare({ key: slot, label: '时段', type: 'string', initial: 'dawn', options: ['dawn', 'evening'] })
  if (!removeOpen) declare({ key: open, label: '校庆开幕', type: 'boolean', initial: false })
  if (profile === 'calendar') {
    declare({ key: 'day', label: '日期', type: 'number', initial: 1 })
    declare({ key: 'phase', label: '时段', type: 'string', initial: '晨', options: ['晨', '晚'] })
    declare({ key: 'bell', label: '钟声', type: 'boolean', initial: false })
    saveRule(dir, {
      kind: 'event',
      base: null,
      row: {
        id: 'bell', type: 'bell.rings@1', observation: '钟声', location: 'location:start',
        set: { key: 'bell', value: true },
        when: { crossesPackTime: { dayKey: 'day', slotKey: 'phase', slots: ['晨', '晚'], at: { day: 2, slot: '晚' } } },
      },
    })
  }
  const predicate = removeOpen ? slot : open
  const draft = {
    version: 1,
    travelLocks: [],
    variables: [{ key: counter, label: '登记次数', type: 'number', initial: 0 }],
    interactions: actions.map((id, i) => ({
      id,
      label: i ? '收起校庆迎宾牌' : '竖起校庆迎宾牌',
      targetKind: 'self',
      allowNpc: false,
      responders: 'none',
      when: { kind: 'world', ref: predicate, value: values[predicate][i] },
      effects: keys
        .filter(k => !removeOpen || k !== open)
        .map(ref => ({ kind: 'set-world-var', ref, value: values[ref][i + 1] })),
    })),
  }
  await saveInteractionsDraft(dir, { base: interactionsDraft(dir).base, draft })
}

async function withHost(packPath, dataDirectory, check) {
  const stub = await startFakeProvider('openai', () => ({ tool: { decision: 'abstain' } }))
  try {
    const host = await WorldHostRuntime.create({
      packPath,
      dataDirectory,
      models: fakeModels(stub.endpoint),
      serialScheduling: true,
      timeoutMs: 5000,
    })
    try {
      const store = new WorldStore(join(host.dataDirectory, 'world.sqlite'))
      try {
        const events = () => store.readEvents(host.address)
        async function inspect(turn) {
          const view = projectPlayerView(await host.state())
          const action = id => view.actions.find(a => a.action.parameters.definitionRef?.id === id)?.action
          const next = action(actions[turn % 2])
          assert(next && !action(actions[1 - (turn % 2)]), 'Expected only the next campus action')
          const rows = events()
          const head = store.verifyBranchIntegrity(host.address).headSeq
          const tick = store.head(host.address).tick
          const round = playerRoundNumber(rows, head, false).round
          assert.equal(round, turn)
          const inputs = rows.filter(e => e.eventType === 'action.resolved' && e.data.sourceRole === 'player')
          assert.equal(inputs.length, turn)
          const truth = host.creatorInspection().statusTruth.public
          if (profile === 'calendar') {
            assert.deepEqual([truth.day,truth.phase,truth.bell],[1,'晨',false])
            assert(!rows.some(e=>e.eventType==='bell.rings@1'))
          }
          const updates = rows.filter(e => e.eventType === 'status.updated')
          for (const key of keys) {
            assert.equal(truth[key], values[key][turn])
            const writes = updates.flatMap(e =>
              e.data.changes.filter(c => c.key === key).map(c => ({ tx: e.transactionId, value: c.value })),
            )
            assert.deepEqual(
              writes.map(w => w.value),
              values[key].slice(0, turn + 1),
              key,
            )
            assert.deepEqual(
              writes.slice(1).map(w => w.tx),
              inputs.map(e => e.transactionId),
              'all slots must commit with the input',
            )
          }
          return { next, snapshot: { address: host.address, head, tick, round, history: history(rows) } }
        }
        return await check({ inspect, events, perform: (action, id) => host.perform(action, undefined, id) })
      } finally {
        store.close()
      }
    } finally {
      await host.close()
    }
  } finally {
    await stub.close()
  }
}

async function create() {
  await author(source)
  const files = hashes(source)
  assert(files['creator-rules.json'] && files['creator-interactions.json'] && !files[gameplayFile])
  await exportProject(source, published)
  const assets = readJson(join(published,'worldpack.source.json'))
  assert.equal(assets.assetFiles.includes(statusFile),profile!=='blank')
  if (profile==='blank') assert.deepEqual(assets.plugins,{})
  const plan = interactionSource(published).generated
  assert.deepEqual(
    plan.draft.variables.map(v => v.key),
    keys,
  )
  assert(!plan.stateReferences)
  const first = await withHost(published, original, async ({ inspect, perform }) => {
    const { next } = await inspect(0)
    await perform(next, 'campus-start')
    return (await inspect(1)).snapshot
  })
  const saved = readJson(join(original, PLUGIN_SET_FILE)).gameplayData['pack-interactions']
  assert.equal(saved.dataVersion, 1)
  assert.deepEqual(
    saved.statuses.map(v => v.key),
    keys,
  )
  const save = hashes(original)
  assert(save['world.sqlite'])
  writeFileSync(proof, JSON.stringify({ sha, profile, files, first, save, pack: hashes(published) }), { flag: 'wx' })
  log({ stage: 'saved', first, sqlite: save['world.sqlite'], owned: keys })
}

async function verify() {
  const { sha: previous, profile: expectedProfile, files, first, save, pack } = readJson(proof)
  assert.equal(profile,expectedProfile)
  assert.equal(previous, baseline)
  assert.deepEqual(hashes(source), files)
  assert.deepEqual(hashes(published), pack)
  assert.deepEqual(hashes(original), save)
  const temp = mkdtempSync(join(root, 'verify-'))
  const reexported = join(temp, 'reexported'),
    recompiled = join(temp, 'recompiled')
  const missing = join(temp, 'missing-key'),
    changed = join(temp, 'edited-source')
  await exportProject(published, reexported)
  assert.deepEqual(hashes(reexported),pack)
  for (const file of [gameplayFile, statusFile].filter(file=>Object.hasOwn(pack,file)))
    assert(readFileSync(join(published, file)).equals(readFileSync(join(reexported, file))), file)
  log({ stage: 'byte-identical', gameplay: pack[gameplayFile], status: pack[statusFile] })
  await exportProject(source, recompiled)
  const plan = interactionSource(recompiled).generated
  assert.deepEqual(
    plan.draft.variables.map(v => v.key),
    [counter],
  )
  assert.deepEqual(
    plan.stateReferences.map(v => [v.scope, v.key, v.access]),
    [
      ['world', slot, 'propose'],
      ['world', open, 'read-write'],
    ],
  )
  const fields = baseStatusFields(readFileSync(join(recompiled, statusFile), 'utf8'))
  for (const key of [slot, open]) assert.deepEqual(fields.find(f => f.key === key)?.proposers, ['pack-interactions'])
  log({ stage: 'recompiled', references: plan.stateReferences })
  await author(changed, true)
  await exportProject(changed, missing)
  // A genuine change outside the two generated declarations must never open a second world.
  const drift = join(temp, 'changed-asset')
  cpSync(recompiled, drift, { recursive: true })
  const file = join(drift, statusFile)
  writeFileSync(file, '// 作者改动\n' + readFileSync(file, 'utf8'))
  async function rejectChange(data, other) {
    const before = hashes(data)
    await assert.rejects(preflightSave(other, data), /世界包与存档中的世界不一致/)
    await assert.rejects(
      withHost(other, data, () => assert.fail('Opened a changed status implementation')),
      profile==='calendar' ? /世界包与存档中的世界不一致|日历规则需要创建此存档时锁定的世界包/ : /世界包与存档中的世界不一致/,
    )
    const rejected = hashes(data)
    // SQLite can initialize an empty WAL and its transient shared-memory index on a read-only open.
    // Require zero frames, compare all durable files, and verify the complete history again below.
    if (!Object.hasOwn(before, 'world.sqlite-wal') && Object.hasOwn(rejected, 'world.sqlite-wal')) {
      assert.equal(rejected['world.sqlite-wal'], digest(Buffer.alloc(0)))
      delete rejected['world.sqlite-wal']
      if (!Object.hasOwn(before, 'world.sqlite-shm')) delete rejected['world.sqlite-shm']
    }
    assert.deepEqual(rejected, before, 'rejected package must not modify the save')
  }
  const originalDrift = join(temp, 'modified-published')
  cpSync(published, originalDrift, { recursive: true })
  if (profile==='blank') {
    const world=join(originalDrift,'world.json')
    writeFileSync(world,JSON.stringify({...readJson(world),title:'已变更的世界'}))
  } else {
    const oldFile = join(originalDrift, statusFile)
    writeFileSync(oldFile, '// 作者改动\n' + readFileSync(oldFile, 'utf8'))
  }
  if (profile==='calendar') {
    const source=join(drift,'world-events.json')
    // Keep the status adapter intact so only the changed calendar can invalidate the proof.
    cpSync(join(recompiled,statusFile),file)
    const book=readJson(source)
    book.rules[0].when.crossesPackTime.at.day=3
    writeFileSync(source,JSON.stringify(book))
  }
  const fresh = join(temp, 'new-save')
  const afterStart = await withHost(recompiled, fresh, async ({ inspect, perform }) => {
    const { next } = await inspect(0)
    await perform(next, 'campus-start')
    return (await inspect(1)).snapshot
  })
  await rejectChange(fresh, published)
  await withHost(recompiled, fresh, async ({ inspect }) => assert.deepEqual((await inspect(1)).snapshot, afterStart))
  log({ stage: 'downgrade-rejected', originalBranchPreserved: true })
  let expectedTick
  let identity
  for (const [name, path] of Object.entries({ published, reexported, recompiled })) {
    const data = join(temp, name + '-save')
    cpSync(original, data, { recursive: true, errorOnExist: true, force: false })
    assert.deepEqual(hashes(data), save)
    const checked = await preflightSave(path, data)
    identity ??= checked.packHash
    assert.equal(checked.kind, 'resume')
    assert.equal(checked.activationPackHash ?? checked.packHash, identity)
    assert.equal(checked.packHash !== identity, name === 'recompiled')
    log({ stage: 'opening', name, checked })
    const second = await withHost(path, data, async ({ inspect, events, perform }) => {
      const { next, snapshot } = await inspect(1)
      assert.deepEqual(snapshot, first)
      await perform(next, 'campus-close')
      const { snapshot: after } = await inspect(2)
      assert.deepEqual(after.address, first.address)
      assert.equal(history(events().slice(0, first.head)), first.history)
      assert(after.head > first.head)
      await perform(next, 'campus-close')
      assert.equal(history(events()), after.history, 'retry must not repeat the turn')
      return after
    })
    expectedTick ??= second.tick
    assert.equal(second.tick, expectedTick)
    const before = hashes(data)
    await assert.rejects(
      withHost(missing, data, () => assert.fail('Opened a pack without the saved key')),
      /z-campus-open/,
    )
    assert.deepEqual(hashes(data), before, 'rejection before preflight must not modify the save')
    await rejectChange(data, name === 'published' ? originalDrift : drift)
    await withHost(path, data, async ({ inspect }) => assert.deepEqual((await inspect(2)).snapshot, second))
    log({ stage: 'reopened', name, second, missingKeyRejected: true, driftRejected: true })
  }
  assert.deepEqual(hashes(original), save)
  assert.deepEqual(hashes(source), files)
}

if (mode === 'old') await create()
else await verify()
