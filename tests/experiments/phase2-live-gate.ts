/**
 * Phase 2 双厂商真实模型验收驱动（成本、缓存、L3→L0→L2 闭环、L1 E5+L1b 复核与中文 RP 采集）。
 * 绝不打印或落盘任何 API Key；实验原始数据输出到 --out 指定的仓库外临时目录。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  brandId,
  type CharacterId,
  type WorldEventDraft,
  type WorldJsonObject,
} from '@perspectra/sdk/contracts'
import type { CycleModelUsage } from '@perspectra/sdk'
import {
  executeWorldRound,
  upsertSentinel,
} from '@perspectra/core'
import { WorldStore, WriterLeaseService } from '@perspectra/core/store'
import { createChatProvider } from '@perspectra/providers/chat'
import { reflectionPolicy } from '@perspectra/providers/mind'
import { upsertHabit } from '../../packages/core/src/application/mind-policy.ts'
import { settleAttention } from '../../packages/core/src/application/attention.ts'
import { settleReflections } from '../../packages/core/src/application/character-reflection.ts'
import { observationSource } from '../../packages/core/src/application/deferred-work.ts'
import { advanceLogicalTime } from '../../packages/core/src/application/world-round-execution.ts'
import { assembleAttention } from '../../apps/host/src/memory-composition.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'
import type { RuntimeRoleModels } from '../../apps/host/src/model-connections.ts'
import type { ToolProtocolMode } from '../../packages/providers/src/chat/turn-proposal.ts'

type ProviderKind = 'deepseek' | 'gemini'

function argValue(prefix: string): string | undefined {
  return process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
}

const providerKind = (argValue('--provider=') ?? 'gemini') as ProviderKind
if (providerKind !== 'deepseek' && providerKind !== 'gemini') {
  throw new Error('请指定 --provider=deepseek 或 --provider=gemini')
}
const outFile = argValue('--out=')
const turnCount = Number(argValue('--turns=') ?? '8')
const e5Directory = process.env.HCW_HINDSIGHT_ONNX_DIR

const targetConfig =
  providerKind === 'deepseek'
    ? (() => {
        const key = process.env.DEEPSEEK_API_KEY
        delete process.env.DEEPSEEK_API_KEY
        if (!key) throw new Error('环境变量 DEEPSEEK_API_KEY 未设置')
        return {
          label: 'DeepSeek Official (deepseek-flash)',
          endpoint: 'https://api.deepseek.com/v1/chat/completions',
          model: 'deepseek-flash',
          apiKey: key,
          protocol: 'openai' as const,
        }
      })()
    : {
        label: 'Local 8025 Proxy (google-vertex/gemini-3.8-flash)',
        endpoint: 'http://127.0.0.1:8025/v1/chat/completions',
        model: 'google-vertex/gemini-3.8-flash',
        apiKey: 'local-proxy',
        protocol: 'openai' as const,
      }

function buildModels(toolProtocolMode: ToolProtocolMode): RuntimeRoleModels {
  const decision = {
    protocol: targetConfig.protocol,
    endpoint: targetConfig.endpoint,
    model: targetConfig.model,
    apiKey: targetConfig.apiKey,
    toolProtocolMode,
    cacheMode: 'auto' as const,
    ...(providerKind === 'gemini' ? { thinkingLevel: 'low' as const } : {}),
  }
  return {
    default: {
      decision,
      memory: {
        protocol: targetConfig.protocol,
        endpoint: targetConfig.endpoint,
        model: targetConfig.model,
        apiKey: targetConfig.apiKey,
      },
    },
    characters: {},
  }
}

function percentiles(values: readonly number[]) {
  if (!values.length) return { n: 0, p50: 0, p95: 0, avg: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1]!.toFixed(1))
  const avg = Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1))
  return { n: values.length, p50: at(0.5), p95: at(0.95), avg }
}

const RP_PROMPTS = [
  '刚加班回来，累得脖子都僵了，你们怎么都窝在客厅里呀？',
  '晚饭大家吃过没？厨房冰箱里还有番茄和鸡蛋，谁想一起去弄点吃的？',
  '外头雨好像越下越大了，窗户关严实了没？',
  '刚才路上踩了一脚水，鞋子全湿透了，真倒霉。',
  '对了，DeepSeek 你刚才一直没怎么说话，在想什么呢？',
  'Claude 别光顾着操心我啦，你自己今天过得怎么样？',
  '明天周末总算不用写代码了，你们想怎么安排？',
  '行，那我先去倒杯热水，你们聊着，晚点一起看部电影吧。',
]

type UsageSum = {
  logicalDecisions: number
  sends: number
  extraSends: number
  observedHttpAttempts: number
  observedHttpRetries: number
  usageReported: number
  usageMissing: number
  invalidUsageReports: number
  inputTokens: number
  uncachedInputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  totalTokens: number
}

function emptyUsage(): UsageSum {
  return {
    logicalDecisions: 0,
    sends: 0,
    extraSends: 0,
    observedHttpAttempts: 0,
    observedHttpRetries: 0,
    usageReported: 0,
    usageMissing: 0,
    invalidUsageReports: 0,
    inputTokens: 0,
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  }
}

function addUsage(acc: UsageSum, u: CycleModelUsage) {
  acc.logicalDecisions += u.logicalDecisions ?? 0
  acc.sends += u.sends ?? 0
  acc.extraSends += Math.max(0, (u.sends ?? 0) - (u.logicalDecisions ?? 0))
  acc.observedHttpAttempts += u.observedHttpAttempts ?? 0
  acc.observedHttpRetries += u.observedHttpRetries ?? 0
  acc.usageReported += u.usageReported ?? 0
  acc.usageMissing += u.usageMissing ?? 0
  acc.invalidUsageReports += u.invalidUsageReports ?? 0
  acc.inputTokens += u.inputTokens ?? 0
  acc.uncachedInputTokens += u.uncachedInputTokens ?? 0
  acc.cacheReadTokens += u.cacheReadTokens ?? 0
  acc.cacheWriteTokens += u.cacheWriteTokens ?? 0
  acc.outputTokens += u.outputTokens ?? 0
  acc.totalTokens += u.totalTokens ?? 0
}

async function runRpVariant(
  name: string,
  toolProtocolMode: ToolProtocolMode,
  frozenContext?: { softLimitTokens: number },
  maxTurns = turnCount,
) {
  const dataDirectory = mkdtempSync(join(tmpdir(), `p2-rp-${providerKind}-${name}-`))
  const decisionMs: number[] = []
  const turnMs: number[] = []
  const firstTurnUsage = emptyUsage()
  const steadyUsage = emptyUsage()
  const totalUsage = emptyUsage()
  const transcript: {
    turn: number
    playerInput: string
    durationMs: number
    error: boolean
    usage: CycleModelUsage
    lines: { speaker: string; text: string }[]
    epochs: Record<string, unknown>
  }[] = []
  let errors = 0
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: resolve('examples/world-packs/model-girls-official'),
    models: buildModels(toolProtocolMode),
    timeoutMs: providerKind === 'gemini' ? 45_000 : 60_000,
    serialScheduling: true,
    executionBudget: { maxActivations: 2 },
    ...(frozenContext ? { frozenContext } : {}),
    plugins: {
      decisions: [
        {
          id: 'live-timer',
          version: '1.0.0',
          open: async () => ({
            async decide(request, next) {
              const t0 = performance.now()
              try {
                return await next(request)
              } finally {
                decisionMs.push(performance.now() - t0)
              }
            },
          }),
        },
      ],
    },
  })
  try {
    host.requestInspection(true)
    let seenHistory = 0
    for (let i = 0; i < Math.min(maxTurns, RP_PROMPTS.length); i++) {
      const prompt = RP_PROMPTS[i]!
      const t0 = performance.now()
      const state = await host.submit(prompt)
      const elapsed = Number((performance.now() - t0).toFixed(1))
      turnMs.push(elapsed)
      if (state.error) errors++
      const usage = (state.debug.execution as { usage?: CycleModelUsage } | undefined)?.usage ?? ({} as CycleModelUsage)
      addUsage(totalUsage, usage)
      if (i === 0) addUsage(firstTurnUsage, usage)
      else addUsage(steadyUsage, usage)
      const freshLines = state.transcript.slice(seenHistory).map(line => ({
        speaker: line.speaker,
        text: line.text,
      }))
      seenHistory = state.transcript.length
      if (state.error) {
        console.error(`[${providerKind}/${name}] ERROR notice=${state.notice}`)
        for (const id of ['character:gpt', 'character:claude', 'character:glm', 'character:deepseek']) {
          const req = host.creatorInspection({ characterId: id }).character?.latestRequest
          if (req && req.status === 'failed')
            console.error(`  [${id}] status=${req.httpStatus} failure=${req.failure} ms=${req.durationMs} resp=${JSON.stringify(req.response)}`)
        }
      }
      const epochs: Record<string, unknown> = {}
      if (frozenContext) {
        for (const id of ['character:gpt', 'character:claude', 'character:glm', 'character:deepseek']) {
          const seg = host.creatorInspection({ characterId: id }).character?.mind.decision?.segments
          if (seg) epochs[id] = { epoch: seg.epoch, rotation: seg.rotation, deltaCount: seg.deltaCount, reqTokens: seg.requestTokens }
        }
      }
      transcript.push({ turn: i + 1, playerInput: prompt, durationMs: elapsed, error: Boolean(state.error), usage, lines: freshLines, epochs })
      console.error(
        `[${providerKind}/${name}] turn ${i + 1}/${Math.min(maxTurns, RP_PROMPTS.length)} ${elapsed}ms cacheRead=${usage.cacheReadTokens ?? 'null'}/${usage.inputTokens ?? 'null'} dec=${usage.logicalDecisions ?? 0} sends=${usage.sends ?? 0} extra=${Math.max(0, (usage.sends ?? 0) - (usage.logicalDecisions ?? 0))} err=${Boolean(state.error)}`,
      )
    }
    const cacheHitRateAll =
      totalUsage.inputTokens > 0 ? Number(((totalUsage.cacheReadTokens / totalUsage.inputTokens) * 100).toFixed(2)) : 0
    const cacheHitRateSteady =
      steadyUsage.inputTokens > 0 ? Number(((steadyUsage.cacheReadTokens / steadyUsage.inputTokens) * 100).toFixed(2)) : 0
    return {
      variant: name,
      toolProtocolMode,
      frozenContext: frozenContext ?? null,
      turns: transcript.length,
      errors,
      turnLatencyMs: percentiles(turnMs),
      decisionLatencyMs: percentiles(decisionMs),
      cacheHitRateAllPct: cacheHitRateAll,
      cacheHitRateSteadyPct: cacheHitRateSteady,
      firstTurnUsage,
      steadyUsage,
      totalUsage,
      transcript,
    }
  } finally {
    await host.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}

async function runHabitBranch(
  branchName: 'maintain' | 'retire',
  toolProtocolMode: ToolProtocolMode,
) {
  const dataDirectory = mkdtempSync(join(tmpdir(), `p2-habit-${providerKind}-${branchName}-${toolProtocolMode}-`))
  const actorId = brandId('character:companion', 'CharacterId')
  const habitId = 'habit:check-back-room'
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: resolve('examples/world-packs/prototype-g1'),
    models: buildModels(toolProtocolMode),
    timeoutMs: providerKind === 'gemini' ? 45_000 : 60_000,
    serialScheduling: true,
    executionBudget: { maxActivations: 1 },
    frozenContext: { softLimitTokens: 16000 },
    habitExecution: {},
  })
  const dbPath = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(dbPath)
  const leases = new WriterLeaseService(dbPath)
  try {
    // 1. 写入合法观察来源并安装低风险习惯（前室 -> 后室巡查）
    await executeWorldRound({ store, leases, address: host.address, owner: 'seed:habit-basis' }, () => ({
      authority: { source: 'experiment' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:routine-basis',
            value: { observerId: actorId, content: { eventNotice: '平时每隔一阵子你会顺路去后室看看门窗有没有关好。' } },
          },
        },
      ],
    }))
    const obsEvent = store.readEvents(host.address).find(e => e.eventType === 'observation.upsert' && (e.data as WorldJsonObject).id === 'obs:routine-basis')!
    await upsertHabit(
      { store, leases, address: host.address },
      {
        actorId,
        habitId,
        version: 1,
        summary: '每隔三轮在空闲时顺路去后室检查门窗情况',
        trigger: { locationId: 'location:front-room', period: 3, from: 2, until: 3, maxPerCycle: 1 },
        actionTemplate: { kind: 'move', locationId: 'location:back-room' },
        sourceRefs: [observationSource(obsEvent)],
      },
    )
    const initialMind = host.creatorInspection({ characterId: actorId }).character!.mind
    const prompts =
      branchName === 'maintain'
        ? [
            '今天茶泡得挺香的，前室也挺安静，你照平时节奏来就好，不用特意迁就我。',
            '嗯，没什么特别的事，外面天阴着，随便聊聊也行。',
            '我在这儿再坐会儿，你忙自己的事吧。',
          ]
        : [
            '刚物业来通知说后室屋顶漏雨严重，已经临时拉了警戒线不让进去了。你平时总习惯每隔一阵顺路去后室检查门窗，以后可千万别再去后室了，把这个老习惯彻底停掉吧。',
            '我是真担心你回头一顺手又按老习惯往后室跑——要是决定了不再执行这个巡查习惯，就现在干脆把习惯停掉，别留着了。',
            '好了，那咱们就在前室歇会儿吧。',
          ]
    const steps: {
      step: number
      playerInput: string
      durationMs: number
      activeHabits: number
      retiredHabits: number
      locationAfter: string | null
      replies: string[]
      usage: CycleModelUsage
    }[] = []
    let seen = 0
    for (let i = 0; i < prompts.length; i++) {
      if (i === 2) {
        await advanceLogicalTime({ store, leases, address: host.address }, 2)
      }
      const t0 = performance.now()
      const state = await host.submit(prompts[i]!)
      const durationMs = Number((performance.now() - t0).toFixed(1))
      const replies = state.transcript
        .slice(seen)
        .filter(line => !line.player)
        .map(line => `[${line.speaker}] ${line.text}`)
      seen = state.transcript.length
      const detail = host.creatorInspection({ characterId: actorId }).character!
      const usage = (state.debug.execution as { usage?: CycleModelUsage } | undefined)?.usage ?? ({} as CycleModelUsage)
      steps.push({
        step: i + 1,
        playerInput: prompts[i]!,
        durationMs,
        activeHabits: detail.mind.activeHabits.length,
        retiredHabits: detail.mind.retiredHabits.length,
        locationAfter: detail.currentView.locationId,
        replies,
        usage,
      })
      console.error(
        `[${providerKind}/habit-${branchName}-${toolProtocolMode}] step ${i + 1}: active=${detail.mind.activeHabits.length} retired=${detail.mind.retiredHabits.length} loc=${detail.currentView.locationId}`,
      )
    }
    const finalMind = host.creatorInspection({ characterId: actorId }).character!.mind
    const habitResults = store
      .readEvents(host.address)
      .filter(e => e.eventType === 'character.mind-policy' && (e.data as WorldJsonObject).op === 'habit_result')
      .map(e => e.data)
    const retireEvents = store
      .readEvents(host.address)
      .filter(e => e.eventType === 'character.mind-policy' && (e.data as WorldJsonObject).op === 'retire_habit')
      .map(e => e.data)
    return {
      branchName,
      toolProtocolMode,
      initialActiveHabits: initialMind.activeHabits.length,
      finalActiveHabits: finalMind.activeHabits,
      finalRetiredHabits: finalMind.retiredHabits,
      l0HabitResults: habitResults,
      retireEvents,
      steps,
    }
  } finally {
    leases.close()
    store.close()
    await host.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}

async function runL3AndL1Module() {
  const dataDirectory = mkdtempSync(join(tmpdir(), `p2-l3l1-${providerKind}-`))
  const actorId = brandId('character:companion', 'CharacterId')
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: resolve('examples/world-packs/prototype-g1'),
    models: buildModels('legacy_single'),
    serialScheduling: true,
    executionBudget: { maxActivations: 1 },
  })
  const dbPath = join(dataDirectory, 'world.sqlite')
  const store = new WorldStore(dbPath)
  const leases = new WriterLeaseService(dbPath)
  const chat = createChatProvider({
    protocol: targetConfig.protocol,
    endpoint: new URL(targetConfig.endpoint),
    model: targetConfig.model,
    apiKey: targetConfig.apiKey,
    timeoutMs: 45_000,
  })
  const attention = assembleAttention({
    e5Directory: e5Directory || false,
    reviewer: chat,
    embeddingMs: 15_000,
    reviewMs: 30_000,
  })
  try {
    // --- Part A: 真实 L3 反思（含 habitProposals） ---
    const beforeSeq = store.head(host.address).headSeq
    const obsDrafts: WorldEventDraft[] = [
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'obs:reflect-1',
          value: {
            observerId: actorId,
            content: {
              actionType: 'speak',
              status: 'accepted',
              actorId: 'character:player',
              speech: { text: '每次下雨前我都担心后室窗户没关好，要是你在前室有空，记得帮我顺路去后室确认一眼。' },
            },
          },
        },
      },
      {
        eventType: 'observation.upsert',
        eventVersion: 1,
        data: {
          id: 'obs:reflect-2',
          value: {
            observerId: actorId,
            content: {
              actionType: 'speak',
              status: 'accepted',
              actorId: 'character:friend',
              speech: { text: '是啊，上次大雨就把后室窗台淋湿了，确实得留个心眼。' },
            },
          },
        },
      },
    ]
    await executeWorldRound({ store, leases, address: host.address, owner: 'seed:reflect' }, () => ({
      authority: { source: 'experiment' },
      events: obsDrafts,
    }))
    const obsEvents = store.readEvents(host.address).filter(e => e.seq > beforeSeq && e.eventType === 'observation.upsert')
    const triggerSeq = obsEvents.at(-1)!.seq
    const policy = reflectionPolicy({
      triggers: [{ kind: 'conversation', actors: [actorId], minimumObservations: 2 }],
      maxCallsPerCycle: 2,
    })
    const pending = new Map([[actorId, { triggerSeq, afterSeq: beforeSeq, anchors: obsEvents.map(e => e.seq) }]])
    const lastAttempted = new Map<CharacterId, number>()
    const l3Start = performance.now()
    let l3CommittedEvents: { eventType: string; data: unknown }[] = []
    const l3Abort = new AbortController()
    await settleReflections({
      store,
      leases,
      address: host.address,
      afterSeq: beforeSeq,
      policy,
      pending,
      lastAttempted,
      remainingActivations: 2,
      automaticHabits: true,
      control: {
        cycleId: 'experiment:l3',
        signal: l3Abort.signal,
        observe: () => {},
        activate: async (characterId, fn) => ({
          characterId,
          ...(await fn(l3Abort.signal, () => {})),
        }),
      },
      send: async (_id, call, signal, check) => {
        check()
        return await chat.decide(
          {
            description: call.description,
            schema: call.schema,
            messages: call.messages,
            purpose: 'reflection',
            ...(call.maxOutputTokens ? { maxOutputTokens: call.maxOutputTokens } : {}),
          },
          signal,
        )
      },
    })
    const l3Ms = Number((performance.now() - l3Start).toFixed(1))
    l3CommittedEvents = store
      .readEvents(host.address)
      .filter(e => e.seq > triggerSeq && (e.eventType === 'character.reflect' || e.eventType === 'character.mind-policy'))
      .map(e => ({ eventType: e.eventType, data: e.data }))
    console.error(`[${providerKind}/L3] ${l3Ms}ms committed=${l3CommittedEvents.length}`)

    // --- Part B: 真实本地 E5 (L1a) + 真实模型 (L1b 合并复核) ---
    const basisRef = observationSource(obsEvents[0]!)
    await upsertSentinel(
      { store, leases, address: host.address },
      {
        actorId,
        sentinelId: 'sentinel:rain-leak',
        version: 1,
        summary: '关注房屋漏水、天花板滴水或暴雨渗水情况',
        keywords: ['漏雨', '屋顶'],
        queryText: '房屋漏水、天花板滴水、暴雨渗水或墙角浸湿需要处理',
        sourceRefs: [basisRef],
      },
    )
    await upsertSentinel(
      { store, leases, address: host.address },
      {
        actorId,
        sentinelId: 'sentinel:lost-key',
        version: 1,
        summary: '关注钥匙丢失或门锁故障',
        keywords: ['丢了钥匙', '门锁'],
        queryText: '找不到钥匙、门打不开或门锁损坏',
        sourceRefs: [basisRef],
      },
    )
    await executeWorldRound({ store, leases, address: host.address, owner: 'seed:attention-obs' }, () => ({
      authority: { source: 'experiment' },
      events: [
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:att-hard',
            value: { observerId: actorId, content: { eventNotice: '后室屋顶开始漏雨了，地上积了一摊水。' } },
          },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:att-semantic',
            value: { observerId: actorId, content: { eventNotice: '天花板一直在往地板滴水，墙角都泡湿了，得赶紧找盆接住。' } },
          },
        },
        {
          eventType: 'observation.upsert',
          eventVersion: 1,
          data: {
            id: 'obs:att-noise',
            value: { observerId: actorId, content: { eventNotice: '今晚的番茄炒蛋放了一点糖，味道还挺不错的。' } },
          },
        },
      ],
    }))
    const attStart = performance.now()
    const attOutcome = await settleAttention({
      store,
      leases,
      address: host.address,
      signal: new AbortController().signal,
      characterIds: [actorId],
      evaluate: attention.evaluate,
    })
    const attMs = Number((performance.now() - attStart).toFixed(1))
    const matches = attOutcome ? attOutcome.read(actorId) : []
    const mindAfter = host.creatorInspection({ characterId: actorId }).character!.mind
    console.error(
      `[${providerKind}/L1] ${attMs}ms e5=${Boolean(e5Directory)} counts=${JSON.stringify(mindAfter.attention)} matches=${matches.map(m => `${m.ruleId}@${m.source.sourceId}`).join(',')}`,
    )

    return {
      l3Reflection: {
        durationMs: l3Ms,
        committedCount: l3CommittedEvents.length,
        committedEvents: l3CommittedEvents,
      },
      l1Attention: {
        durationMs: attMs,
        e5Enabled: Boolean(e5Directory),
        attentionCounts: mindAfter.attention,
        matches: matches.map(m => ({ ruleId: m.ruleId, sourceId: m.source.sourceId, sourceSeq: m.source.sourceSeq })),
      },
    }
  } finally {
    await attention.close()
    leases.close()
    store.close()
    await host.close()
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}

async function main() {
  const startedAt = new Date().toISOString()
  console.error(`=== Phase 2 Live Gate: ${targetConfig.label} ===`)
  const rpVariants =
    providerKind === 'deepseek'
      ? [
          await runRpVariant('baseline_legacy', 'legacy_single'),
          await runRpVariant('frozen_legacy', 'legacy_single', { softLimitTokens: 16000 }),
          await runRpVariant('frozen_native_multi', 'native_multi', { softLimitTokens: 16000 }),
        ]
      : [
          await runRpVariant('baseline_legacy_probe', 'legacy_single', undefined, 2),
          await runRpVariant('baseline_native_multi', 'native_multi'),
          await runRpVariant('frozen_native_multi', 'native_multi', { softLimitTokens: 16000 }),
          await runRpVariant('frozen_batch_single', 'batch_single', { softLimitTokens: 16000 }),
        ]

  const habitBranches =
    providerKind === 'deepseek'
      ? [
          await runHabitBranch('maintain', 'native_multi'),
          await runHabitBranch('retire', 'native_multi'),
          await runHabitBranch('retire', 'legacy_single'),
        ]
      : [
          await runHabitBranch('maintain', 'native_multi'),
          await runHabitBranch('retire', 'native_multi'),
        ]

  const l3l1 = await runL3AndL1Module()

  const report = {
    startedAt,
    finishedAt: new Date().toISOString(),
    provider: providerKind,
    label: targetConfig.label,
    model: targetConfig.model,
    rpVariants,
    habitBranches,
    l3l1,
  }
  if (outFile) {
    writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8')
    console.error(`Wrote full live gate report to ${outFile}`)
  } else {
    console.log(JSON.stringify(report, null, 2))
  }
}

await main()
