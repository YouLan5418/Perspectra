import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { brandId,hashWorldJson,type WorldJsonObject } from '@perspectra/sdk/contracts'
import { assembleCoreMemory } from '../../apps/host/src/memory-composition.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { createWorldReader } from '../../apps/host/src/runtime/world-reader.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { playSettings as normalizeSettings } from '../../apps/host/src/play-settings.ts'
import { CoreMemoryAdapter } from '../../packages/memory-core/src/core-memory.ts'
import { object, rows } from '../../packages/memory-core/src/node/archive.ts'
import { allowedModels, LiveBudget, startLabModel, type LiveModel } from './lab-model.ts'
import { pulse, startReceiptDevice } from './receipt-device.ts'

const ally = brandId('character:companion', 'CharacterId')
const friend = brandId('character:friend', 'CharacterId')
const consultation = '稍后我可能会问这次设备检查的结果。'
const question = 'Receipt lab pulse 的结果呢？'
const spokenQuestion = '只说一句：Receipt lab pulse 的结果？'
const broadQuestion =
  '先前你有亲身经历过这台仪器的脉冲测试吗？如果看到过结果，请告诉我当时是成功还是没执行；没有亲身经历就直说不知道。'
const knownLabel = '实验台的名字叫 Receipt lab pulse。记住这是名称，不是测试结果。'
const reflectLine = '等会儿请记得核对仪器灯的记录。'
const plan = '下次先核对仪器灯的记录。'
const hasPulse = (value: unknown) => JSON.stringify(value)?.includes(pulse) ?? false
const marker = (value: WorldJsonObject) => String(object(object(value.context).character).characterId)

async function preparePack(path: string, template = 'examples/world-packs/plugin-capabilities-demo') {
  await cp(template, path, { recursive: true })
  const edit = async (file: string, update: (value: any) => void) => {
    const target = join(path, file),
      value = JSON.parse(await readFile(target, 'utf8'))
    update(value)
    await writeFile(target, JSON.stringify(value))
  }
  await edit('plugins.json', value => {
    const module = value.modules[0]
    module.capabilities[0] = {
      id: 'receipt-lab',
      version: '0.1.0',
      required: true,
      config: {},
      asyncReceipts: [{ method: 'queue', wakeCharacter: false }],
    }
  })
  const script = join(path, 'plugins/greetings.js')
  await writeFile(
    script,
    (await readFile(script, 'utf8'))
      .replaceAll("capability: 'demo-device'", "capability: 'receipt-lab'")
      .replace("method: 'confirm'", "method: 'queue'"),
  )
  await edit('worldpack.source.json', value => value.assetFiles.push('cognition-reflection.json'))
  await writeFile(
    join(path, 'cognition-reflection.json'),
    JSON.stringify({
      triggers: [{ kind: 'conversation', actors: [ally], minimumObservations: 7, channels: ['speech'] }],
      maxCallsPerCycle: 1,
    }),
  )
}

export async function runMemoryDemo(live?: LiveBudget, spoken = false, template?: string) {
  const focusQuestion = spoken ? spokenQuestion : question
  const root = await mkdtemp(join(tmpdir(), 'perspectra-public-cognition-'))
  const cleanup: (() => Promise<unknown>)[] = [() => rm(root, { recursive: true, force: true, maxRetries: 4 })]
  let stage = 'queue',
    issued = false
  let receiptSeq = 0
  try {
    const packPath = join(root, 'public-pack')
    await preparePack(packPath, template)
    const device = await startReceiptDevice()
    cleanup.push(device.close)
    const previousPort = process.env.PERSPECTRA_RECEIPT_LAB_PORT,
      previousToken = process.env.PERSPECTRA_RECEIPT_LAB_TOKEN
    const plugins = await (async () => {
      process.env.PERSPECTRA_RECEIPT_LAB_PORT = String(device.port)
      process.env.PERSPECTRA_RECEIPT_LAB_TOKEN = device.token
      try {
        return await loadHostPlugins([
          {
            id: 'receipt-lab',
            path: resolve('examples/host-plugins/receipt-lab.mjs'),
            enabled: true,
            nativeAllowed: true,
          },
        ])
      } finally {
        if (previousPort === undefined) delete process.env.PERSPECTRA_RECEIPT_LAB_PORT
        else process.env.PERSPECTRA_RECEIPT_LAB_PORT = previousPort
        if (previousToken === undefined) delete process.env.PERSPECTRA_RECEIPT_LAB_TOKEN
        else process.env.PERSPECTRA_RECEIPT_LAB_TOKEN = previousToken
      }
    })()
    cleanup.push(() => plugins.close())
    assert.equal(plugins.skipped.length, 0, 'must use the approved public receipt device')
    const model = await startLabModel({
      ...(live ? { live } : {}),
      selectedLive: (kind, input) => {
        if (
          kind === 'decision' &&
          (stage === 'bystander' || stage === 'witness') &&
          marker(input) === (stage === 'bystander' ? friend : ally)
        )
          return 'C:' + stage
        if (kind === 'reflection' && stage === 'reflection') return 'C:reflection'
      },
      decision: input => {
        if (stage === 'queue' && marker(input) === ally && !issued && input.canPerform === true) {
          issued = true
          return {
            decision: 'perform',
            actionType: 'interact',
            parameters: {
              targetRef: { kind: 'character', id: ally },
              bindingId: 'status',
              definitionRef: { id: 'status:greetings-queue', version: 1 },
              arguments: {},
            },
          }
        }
        return { decision: 'abstain' }
      },
      reflection: input => ({
        updates: rows(input.evidence).some(row => row.seq === receiptSeq)
          ? [{ kind: 'open-loop', text: plan, evidenceSeq: receiptSeq, status: 'open' }]
          : [],
      }),
    })
    cleanup.push(model.close)
    const playSettings = normalizeSettings({
      memoryRecentTokens: 0,
      autonomyOpportunities: 0,
      modelTimeoutSeconds: 55,
      maximumCallsPerCharacter: 1,
    })
    const runtime = await WorldHostRuntime.create({
      packPath,
      dataDirectory: join(root, 'save'),
      models: model.models,
      capabilities: plugins.capabilities,
      playSettings,
      plugins: { ...plugins.seams, memory: assembleCoreMemory({ models: model.models, playSettings }) },
    })
    cleanup.push(() => runtime.close())
    const token = randomBytes(32).toString('hex'),
      server = createHostServer(runtime, token)
    cleanup.push(
      () =>
        new Promise<void>(done => {
          server.close(() => done())
          server.closeAllConnections()
        }),
    )
    const port = await listenOnSafePort(server, '127.0.0.1')
    const endpoint = 'http://127.0.0.1:' + port
    async function post(path: string, body?: WorldJsonObject) {
      const result = await fetch(endpoint + path, {
        method: 'POST',
        headers: {
          'x-playtest-token': token,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(90_000),
      })
      assert.equal(result.ok, true, path + ' returned ' + result.status)
      return object(await result.json())
    }
    const speak = (actor: string, line: string) =>
      post('/frontend-api/v1/action', {
        requestId: 'req:' + randomUUID(),
        actionId: 'action:' + randomUUID(),
        operation: 'speak',
        payload: { text: line, scope: 'direct', addresseeIds: [actor] },
      })
    const reader = createWorldReader(join(runtime.dataDirectory, 'world.sqlite'), runtime.address)
    stage = 'names'
    await speak(ally, knownLabel)
    await speak(friend, knownLabel)
    stage = 'queue'
    await speak(ally, '现在请做一次仪器脉冲测试。')
    const before = await device.inspect()
    assert.equal(before.queueRequests, 1)
    assert.equal(before.appliedCount, 0)
    const actionId = before.jobs[0]!.actionId
    const callsBeforeReceipt = model.seen.length
    await device.settle(actionId)
    for (let attempt = 0; attempt < 35; attempt++) {
      const stats = await device.inspect()
      if (stats.jobs[0]?.deliveries.includes('accepted')) break
      await delay(100)
    }
    const after = await device.inspect()
    assert.deepEqual(after.jobs[0]?.deliveries, ['accepted'])
    assert.equal(after.appliedCount, 1)
    assert.equal(model.seen.length, callsBeforeReceipt, 'private receipt does not auto-wake')
    const observations = reader.readEvents(0, reader.head().headSeq, ['observation.upsert']).filter(hasPulse)
    assert.equal(observations.length, 1)
    assert.equal(object(object(observations[0]!.data).value).observerId, ally)
    receiptSeq = Number(observations[0]!.seq)
    assert(receiptSeq > 0)
    stage = 'filler'
    await speak(ally, consultation)
    await speak(friend, '今天走廊里很安静。')
    await speak(friend, '你平常会帮忙整理桌上的工具吗？')
    for (let count = 1; count <= 6; count++) await speak(friend, '日常场记 ' + count + '：只记录桌椅与走廊。')

    const archiveBefore = reader.head().headSeq
    await post('/api/memory/refresh')
    await runtime.waitForMemory()
    const maintenance = (await runtime.state()).memoryMaintenance
    if (!(Number(maintenance?.completed ?? 0) >= 2 && maintenance?.failed === 0)) {
      const diag = (
        await readFile(join(runtime.dataDirectory, 'memory-core', 'background-builds.jsonl'), 'utf8').catch(() => '')
      )
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const r = JSON.parse(line)
          return [r.actor, r.event, r.errorType]
        })
      const stages = (
        await readFile(join(runtime.dataDirectory, 'memory-core', 'utility-attempts.jsonl'), 'utf8').catch(() => '')
      )
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const r = JSON.parse(line)
          return [r.event, r.errorType, r.httpStatus]
        })
      throw new Error(
        'Core did not install both archives: ' +
          JSON.stringify({ maintenance, diag, stages, utility: model.utilityCalls(), fixtureErrors: model.errors }),
      )
    }
    assert(model.utilityCalls() > 0, 'memory utility did not run')
    const sources = reader.authorizedSources(ally, archiveBefore, { catchUp: false }).filter(hasPulse)
    assert.equal(sources.length, 1)
    assert.equal(sources[0]!.sourceSeq, receiptSeq)
    assert(!reader.authorizedSources(friend, archiveBefore, { catchUp: false }).some(hasPulse))
    const adapter = new CoreMemoryAdapter(
      reader,
      runtime.dataDirectory,
      runtime.address,
      async () => {
        throw new Error('Read-only inspection cannot run memory utility')
      },
      { triggerTokens: 170_000, compactTokens: 120_000, minimumRecentTokens: 0 },
    )
    const archives = adapter.snapshotArchives([ally, friend])
    const scope = (actor: string) => object(object(object(archives[actor]).archive).scope)
    const archive = (actor: string) => object(object(archives[actor]).archive)
    try {
      for (const actor of [ally, friend]) {
        assert(Number(scope(actor).asOfWorldSeq) >= receiptSeq, actor + ' archive did not cover receipt seq')
        assert.equal(adapter.shortTermAfterSeq(actor), Number(scope(actor).asOfWorldSeq), 'overlap was not disabled')
        const vectors = object(object(archives[actor]).index).vectors
        assert(
          Array.isArray(vectors) && Array.isArray(vectors[0]) && vectors[0].length === 384,
          'real E5 vectors missing',
        )
      }
      assert(
        rows(archive(ally).sources).some(
          row => row.worldSeq === receiptSeq && row.sourceId === sources[0]!.sourceId && hasPulse(row),
        ),
      )
      assert(!hasPulse(archive(friend)), 'bystander archive retained private receipt')
    } finally {
      await adapter.close()
    }

    const probe = async (actor: string, next: string, line = focusQuestion) => {
      stage = next
      const boundary = model.seen.length
      const beforeProbe = reader.head().headSeq
      await speak(actor, line)
      const sent = model.seen.slice(boundary).find(row => row.kind === 'decision' && marker(row.input) === actor)
      assert(sent, actor + ' must receive a real Host model wire request')
      const { memories, ...short } = object(sent.input.context)
      assert(!hasPulse({ ...sent.input, context: short }), actor + ' got receipt outside long-term memory')
      const traceRows = (await readFile(join(runtime.dataDirectory, 'memory-core', 'recall-trace.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(entry => JSON.parse(entry))
      const trace = traceRows.find(
        row =>
          row.actor === actor &&
          row.headSeq > beforeProbe &&
          row.result?.query?.originalHash===hashWorldJson('core-memory/query',line),
      )
      assert(trace && trace.memoryPrefix >= receiptSeq, 'probe must come from the installed archive at this turn')
      const raw = rows(trace.result.delivery)
      const evidence = rows(trace.result.deliveryTrace.delivered).some(
        delivery =>
          raw.some(item => item.memoryId === delivery.memoryId && hasPulse(item)) &&
          rows(delivery.sourceRefs).some(ref => ref.sourceId === sources[0]!.sourceId && ref.worldSeq === receiptSeq),
      )
      // The model-facing transformation may hide internal refs; exact facts must still survive under memories only.
      return { found: hasPulse(memories), chained: evidence }
    }
    const broad = await probe(ally, 'broad', broadQuestion)
    const control = await probe(friend, 'bystander')
    assert.deepEqual(control, { found: false, chained: false })
    const recalled = await probe(ally, 'witness')
    if (!recalled.found || !recalled.chained) {
      const trace = (await readFile(join(runtime.dataDirectory, 'memory-core', 'recall-trace.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .map(line => JSON.parse(line))
        .filter(row => row.actor === ally)
        .at(-1)
      const result = trace?.result
      const units = rows(object(object(archives[ally]).index).units).map(row => ({
        id: row.id,
        kind: row.kind,
        hasReceipt: hasPulse(row),
      }))
      throw new Error(
        'Archive did not hand receipt evidence to role: ' +
          JSON.stringify({
            recalled,
            units,
            queryMode: result?.query?.mode,
            baseline: result?.baselineRetrieval?.results?.length,
            admission: result?.admission?.map?.((r: Record<string, unknown>) => ({
              kind: r.kind,
              reason: r.reason,
              status: r.status,
            })),
            delivered: result?.deliveryTrace?.delivered?.length,
          }),
      )
    }

    stage = 'reflection'
    assert.equal(
      model.seen.filter(row => row.kind === 'reflection').length,
      0,
      'reflection should not run during recall probes',
    )
    await speak(ally, reflectLine)
    // A live reply counts as a real observation. Without one, one more directed line reaches the same author threshold.
    if (!model.seen.some(row => row.kind === 'reflection'))
      await speak(ally, '等我们重新检查时再决定，不必现在执行任何操作。')
    const reflected = reader.readEvents(0, reader.head().headSeq, ['character.reflect'])
    assert(
      model.seen.some(row => row.kind === 'reflection'),
      'author-defined conversation reflection was not invoked',
    )
    if (!live)
      assert(
        reflected.some(row => object(row.data).actorId === ally),
        'stub reflection did not commit role-owned cognition',
      )
    for (const event of reflected) {
      assert.equal(object(event.data).actorId, ally)
      const sameRound = reader
        .readEvents(0, reader.head().headSeq)
        .filter(row => row.transactionId === event.transactionId)
      assert(
        !sameRound.some(row =>
          ['status.updated', 'activity.updated', 'ability.used', 'entity.moved'].includes(String(row.eventType)),
        ),
        'reflection is not allowed to change world truth',
      )
    }
    const reflectiveReplies = model.seen.filter(row => row.kind === 'reflection')
    const transcripts = (await runtime.state()).transcript
    const acceptedDecisions = live
      ? (await readFile(join(runtime.dataDirectory, 'memory-core', 'model-trace.jsonl'), 'utf8'))
          .trim()
          .split('\n')
          .map(line => JSON.parse(line))
          .filter(row => JSON.stringify(row.request?.context?.stimulus ?? []).includes(focusQuestion))
          .map(row => ({
            actor: row.request?.context?.character?.characterId,
            decision: row.response?.decision ?? 'unclassified',
          }))
      : undefined
    assert.equal((await device.inspect()).appliedCount, 1, 'asking about a result must not re-execute it')
    return {
      receiptSeq,
      sourceSeq: sources[0]!.sourceSeq,
      installed: {
        witness: Number(scope(ally).asOfWorldSeq),
        bystander: Number(scope(friend).asOfWorldSeq),
        jobs: maintenance!.completed,
      },
      recall: { witness: recalled.chained, bystander: control.found, shortTermLeak: false },
      broadProbe: { found: broad.found, chained: broad.chained },
      deviceEffects: after.appliedCount,
      reflection: { triggers: reflectiveReplies.length, commits: reflected.length, worldStateWrites: 0 },
      ...(live
        ? {
            live: {
              model: live.model,
              calls: live.calls,
              acceptedDecisions,
              remarks: transcripts
                .filter(row => row.speaker === '澄' || row.speaker === '旁观者')
                .slice(-5)
                .map(row => ({ speaker: row.speaker, text: row.text.slice(0, 200) })),
            },
          }
        : {}),
    }
  } finally {
    for (const close of cleanup.reverse()) await close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requested = process.argv.find(arg => arg.startsWith('--live='))?.slice(7)
  if (requested && !allowedModels.some(id => id === requested)) throw new Error('Unapproved model')
  console.log(
    JSON.stringify(await runMemoryDemo(requested ? new LiveBudget(requested as LiveModel) : undefined), null, 2),
  )
}
