import { expect, it } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { characterRequest, characterRequestText } from './character-context-text.ts'
import { formatExecutionResult } from './character-execution-result.ts'
import { characterTurnCall } from './character-turn-call.ts'
import { presetCall } from './preset-runtime.ts'
const source = { sourceKind: 'reported_speech', sourceId: 'event:private', sourceHash: 'sha256:internal' }

const success = formatExecutionResult({ status: 'accepted', reason: null })

it('omits the generic success caption without losing observed speech, focus, movement or the continuation', () => {
  const speech = { scope: 'direct', addresseeIds: ['a'], segments: [{ type: 'speech', text: '去图书馆吗？' }] }
  const spoken = { actorId: 'b', actionType: 'speak', status: 'accepted', speech }
  const movement = { characterId: 'b', toLocationId: 'library' }
  const moved = { actorId: 'b', actionType: 'move', status: 'accepted', movement }
  const observations = [spoken, moved].map((content, i) => ({
    sourceSeq: i + 10,
    value: { observerId: 'a', content: { ...content, resultDescription: success.description! } },
  }))
  const evidence = {
    actorId: 'b',
    actionType: 'move',
    result: 'accepted',
    evidenceKind: 'actual_execution',
    ...movement,
  }
  const action = { actionType: 'move', parameters: { locationId: 'library' } }
  const request = {
    context: {
      character: { characterId: 'a' },
      observations,
      stimulus: [observations[0]!.value],
      recentExecutionEvidence: { items: [{ ...evidence, description: success.description! }] },
    },
    result: { ...success, action, instruction: '只可表达。' },
    continuation: true,
  }
  const before = structuredClone(request)
  const seqs: number[] = []
  const rendered = characterRequest(request, undefined, seqs)
  expect(characterRequestText(request)).not.toContain(success.description)
  expect(seqs).toEqual([10, 11])
  expect(rendered.context.history).toEqual([spoken, moved].map(content => ({ kind: 'observed', content: { content } })))
  expect(rendered.context.stimulus).toEqual([{ content: spoken }])
  expect(rendered.context.recentExecutionEvidence).toEqual({ items: [evidence] })
  expect(rendered.result).toEqual({ status: 'accepted', action, instruction: '只可表达。' })
  expect(request).toEqual(before)
})

it('preserves authored text, rejection reasons and specific feedback even when they quote the caption', () => {
  const action = { actionType: 'interact', parameters: { description: success.description! } }
  const specific = { ...action, status: 'accepted', resultDescription: success.description + ' 门已开启。' }
  const rejected = { ...action, status: 'rejected', resultDescription: success.description! }
  const notice = { resultDescription: success.description!, status: 'accepted' }
  const stimulus = [specific, rejected, notice].map(content => ({ content }))
  const memories = [{ text: success.description! }]
  const result = { action, status: 'rejected', description: '门锁着。' }
  const request = { context: { stimulus, memories }, result }
  const rendered = characterRequest(request)
  expect(rendered.context.stimulus).toEqual(stimulus)
  expect(rendered.context.memories).toEqual(memories)
  expect(rendered.result).toEqual(result)
})

it('explains custody once for the whole list while keeping each visible holder and the last-observed distinction', () => {
  const current = Array.from({ length: 32 }, (_, i) => ({
    entityId: 'key-' + i,
    holderId: i === 0 ? 'a' : i === 1 ? 'b' : null,
  }))
  const lastObserved = [{ entityId: 'ring', holderId: 'a', note: '昨天看到的' }]
  const context = { character: { characterId: 'a' }, items: { current, lastObserved, truncatedCount: 4 } }
  const wire = characterRequestText({ context })
  const items = JSON.parse(wire.split('\n物品\n')[1]!.split('\n')[0]!)
  expect(items).toEqual({ ...context.items, narrativeBoundaryNote: expect.any(String) })
  expect(items.narrativeBoundaryNote).toMatch(/current.*holderId.*characterId.*保管/)
  expect(items.narrativeBoundaryNote).toMatch(/lastObserved.*未确认/)
  expect(wire.match(/口袋/g)).toHaveLength(1)
  expect(wire).not.toContain('"narrativeBoundary":')
})
it('keeps decision correlation in the inspector without varying the prompt or hiding authored fields', () => {
  const render = (decisionId: string) => {
    const request = {
      decisionId,
      continuation: true,
      context: { character: { characterId: 'character:a' }, activity: { game: { decisionId: 'authored' } } },
      result: { status: 'accepted', action: { parameters: { decisionId: 'selected' } } },
    }
    const call = presetCall(characterTurnCall(request), {}, request, '玩家')
    expect(call.inspection?.decisionId).toBe(decisionId)
    expect(request.decisionId).toBe(decisionId)
    return call
  }
  const { messages, rendered } = render('trace-a')
  const user = rendered!.input as Record<string, any>
  expect(messages[1]!.content).not.toContain('trace-a')
  expect(user).not.toHaveProperty('decisionId')
  expect(user.context.activity.game.decisionId).toBe('authored')
  expect(user.result.action.parameters.decisionId).toBe('selected')
  expect(messages).toEqual(render('trace-b').messages)
})

it('highlights only the newly authorized scene after a successful move', () => {
  const context: WorldJsonObject = {
    character: { characterId: 'character:a', locationId: 'church' },
    scene: { people: [{ characterId: 'character:a', name: '甲' }] },
    observations: [{ sourceSeq: 1, value: { content: { text: '乙刚才与你说话' } } }],
  }
  const request = {
    context,
    continuation: true,
    result: { status: 'accepted', action: { actionType: 'move', parameters: { locationId: 'church' } } },
  }
  const rendered = characterRequest(request) as Record<string, any>
  expect(rendered.currentSceneAfterMove).toMatchObject({
    locationId: 'church',
    people: context.scene && (context.scene as WorldJsonObject).people,
  })
  expect(JSON.stringify(rendered.currentSceneAfterMove)).not.toContain('乙')
  const rejected = { ...request, result: { ...request.result, status: 'rejected' } }
  expect(characterRequest(rejected).currentSceneAfterMove).toBeUndefined()
  expect(request.context).toEqual(context)
})
it('removes host evidence metadata while preserving subjective provenance, original speech and action references', () => {
  const context: WorldJsonObject = {
    character: { characterId: 'character:a', name: '甲', locationId: 'location:kitchen' },
    cognition: {
      address: { worldId: 'world:internal' },
      characterId: 'character:a',
      asOfWorldSeq: 99,
      bundleHash: 'sha256:bundle',
      claims: [
        {
          id: 'claim:internal',
          characterId: 'character:a',
          validFromSeq: 1,
          validToSeq: null,
          sourceRef: source,
          value: {
            proposition: { text: '乙声称蛋糕在书房' },
            stance: 'suspected',
            confidencePermille: 600,
            basisRefs: [source],
          },
        },
      ],
    },
    observations: [
      {
        id: 'observation:internal',
        sourceSeq: 12,
        value: {
          observerId: 'character:a',
          actionId: 'action:internal',
          content: {
            actorId: 'character:b',
            status: 'accepted',
            speech: {
              scope: 'private',
              addresseeIds: ['character:a'],
              segments: [{ type: 'speech', text: '蛋糕在书房' }],
            },
            parameters: { operationId: 'creator-operation', sourceHash: 'creator-reference' },
            playerInput: {
              sourceText: '原始完整输入',
              sourceSpans: [{ actionId: 'action:internal', startUtf16: 0, endUtf16: 6 }],
            },
          },
        },
      },
    ],
    memories: [
      {
        memoryId: 'memory:internal',
        sourceIds: ['event:private'],
        sourceAgeTicks: 5,
        epistemicKind: 'reported_speech',
        text: '仅听说，并未目击',
        keyEvidence: [source],
      },
    ],
    stimulus: [
      {
        observerId: 'character:a',
        actionId: 'action:internal',
        content: { actorId: 'character:b', status: 'accepted' },
      },
    ],
    affordances: [
      {
        actionType: 'interact',
        interactions: [
          {
            targetRef: { id: 'entity:cake', kind: 'entity' },
            bindingId: 'binding:give',
            definitionRef: { id: 'base:give', version: 1 },
            arguments: { recipientId: 'character:b' },
          },
        ],
      },
    ],
    activity: { id: 'activity:game', revision: 9, game: { turn: 'character:a' } },
    knownStatus: [
      { key: 'sourceHash', label: '来源', holderId: 'character:a', value: 'creator-authored-value', current: true },
    ],
  }
  const request = {
    context,
    continuation: true,
    result: {
      operationId: 'operation:internal',
      eventRefs: [99],
      status: 'accepted',
      description: '已经交付',
      action: { actionType: 'interact', parameters: { targetRef: { id: 'entity:cake', kind: 'entity' } } },
    },
  }
  const before = JSON.stringify(request),
    rendered = characterTurnCall(request).rendered!.input as Record<string, any>
  for (const text of [
    'sha256:internal',
    'sha256:bundle',
    'world:internal',
    'event:private',
    'claim:internal',
    'observation:internal',
    'action:internal',
    'operation:internal',
  ])
    expect(JSON.stringify(rendered)).not.toContain(text)
  expect(rendered.context.cognition.claims[0].value).toMatchObject({
    stance: 'suspected',
    confidencePermille: 600,
    basisRefs: [{ sourceKind: 'reported_speech' }],
  })
  expect(rendered.context.history[0].content.content).toMatchObject({
    actorId: 'character:b',
    speech: { scope: 'private', addresseeIds: ['character:a'] },
    parameters: { operationId: 'creator-operation', sourceHash: 'creator-reference' },
    playerInput: { sourceText: '原始完整输入' },
  })
  expect(rendered.context.memories[0]).toMatchObject({
    sourceAgeTicks: 5,
    epistemicKind: 'reported_speech',
    text: '仅听说，并未目击',
  })
  expect(rendered.context.affordances).toEqual(context.affordances)
  expect(rendered.context.activity).toEqual(context.activity)
  expect(rendered.context.knownStatus).toEqual(context.knownStatus)
  expect(rendered.result).toMatchObject({ status: 'accepted', description: '已经交付', action: request.result.action })
  expect(rendered.context.character.locationId).toBeUndefined()
  expect(rendered.context.locationId).toBe('location:kitchen')
  expect(JSON.stringify(request)).toBe(before)
})
it('merges observed and self history in stable chronological order, leaving new stimulus after history', () => {
  const request = {
    context: {
      character: { characterId: 'a', locationId: 'kitchen' },
      observations: [
        {
          sourceSeq: 4,
          value: { content: { actorId: 'b', speech: { segments: [{ type: 'speech', text: '稍后的对白' }] } } },
        },
        {
          sourceSeq: 1,
          value: { content: { actorId: 'b', speech: { segments: [{ type: 'speech', text: '最早的对白' }] } } },
        },
      ],
      selfObservations: [
        { sourceSeq: 2, content: { actionType: 'speak', segments: [{ type: 'speech', text: '我自己的回答' }] } },
      ],
      stimulus: [{ content: { text: '新刺激' } }],
    },
    continuation: false,
  }
  const before = characterRequestText(request),
    initial = characterRequest(request) as Record<string, any>
  expect(initial.context.history.map((r: WorldJsonObject) => r.kind)).toEqual(['observed', 'self', 'observed'])
  expect(initial.context.history[0].content.content.speech.segments[0].text).toBe('最早的对白')
  request.context.selfObservations.push({
    sourceSeq: 5,
    content: { actionType: 'speak', segments: [{ type: 'speech', text: '新回答' }] },
  })
  request.context.stimulus = [{ content: { text: '另一个刺激' } }]
  const after = characterRequestText(request),
    next = characterRequest(request) as Record<string, any>
  expect(next.context.history.slice(0, 3)).toEqual(initial.context.history)
  // Everything up to the end of the earlier history is unchanged, so a provider can reuse that whole prefix.
  expect(after.startsWith(before.slice(0, before.indexOf('【本次资料】') - 1))).toBe(true)
  expect(after.indexOf('新回答')).toBeLessThan(after.indexOf('另一个刺激'))
  expect(next.context.observations).toBeUndefined()
  expect(next.context.selfObservations).toBeUndefined()
})
it('keeps occurrence-only private observations occurrence-only and preserves custom fallback evidence', () => {
  const request = {
    context: {
      observations: [
        {
          sourceSeq: 1,
          value: {
            observerId: 'a',
            actionId: 'op',
            content: { actorId: 'b', actionType: 'private_interaction', contentVisibility: 'occurrence_only' },
          },
        },
        { text: '授权的自定义观察' },
      ],
      selfObservations: [],
    },
  }
  const rendered = characterRequest(request) as Record<string, any>
  expect(rendered.context.history[0].content).toEqual({
    content: { actorId: 'b', actionType: 'private_interaction', contentVisibility: 'occurrence_only' },
  })
  expect(rendered.context.history[1].content).toEqual({ text: '授权的自定义观察' })
})
it('puts only the unchanging profile before the growing history, everything that can change after it and the new stimulus last', () => {
  const rendered = characterTurnCall({
    continuation: false,
    context: {
      character: { characterId: 'a', locationId: 'kitchen' },
      observations: [{ sourceSeq: 1, value: { content: { text: '早先的经历' } } }],
      cognition: { observations: [] },
      publicationCharacters: 2000,
      stimulus: [{ content: { text: '新刺激' } }],
      scene: { people: [] },
      items: { current: [], lastObserved: [] },
      affordances: [],
      knownStatus: [],
      knownStatusNote: '只列已确认的状态。',
      activity: { title: '活动' },
      statusChanges: [{ key: 'slot', label: '时段', from: '深夜', to: '清晨' }],
    },
    canPerform: false,
  }).rendered!
  expect(rendered.sections.map(s => s.name)).toEqual([
    'character',
    'history',
    'knownStatusNote',
    'cognition',
    'locationId',
    'knownStatus',
    'statusChanges',
    'items',
    'scene',
    'activity',
    'affordances',
    'publicationCharacters',
    'continuation',
    'canPerform',
    'turnInstructions',
    'stimulus',
  ])
})

it('explains a newly confirmed public value without dating the underlying change', () => {
  const statusChanges = [{ key: 'festival', label: '校庆开幕', from: false, to: true }]
  const context = { character: { characterId: 'character:a' }, statusChanges }
  const call = characterTurnCall({ context, continuation: false })
  const guide = call.messages[1]!.content
  expect(guide).not.toContain('自你上次行动以来已经实际发生')
  expect(guide).toMatch(/状态差异.*上次行动.*初始状态.*重新确认.*无法.*时间/)
  expect(call.rendered!.input.context.statusChanges).toEqual(statusChanges)
})

it('keeps identical notices as separate experiences and uses only a complete visible observation for focus', () => {
  const notice = { observerId: 'gpt', content: { eventNotice: '灯灭了。' } }
  const context: Record<string, WorldJsonObject[string]> = {
    character: { characterId: 'gpt' },
    observations: [12, 45].map(sourceSeq => ({ sourceSeq, value: notice })),
    selfObservations: [{ sourceSeq: 20, content: { text: '我去找手电。' } }],
    activity: { activityKey: 'undercover' },
    stimulus: [{ ...notice, sourceSeq: 45 }],
  }
  const wire = () => characterRequest({ context }).context as Record<string, any>
  const ordinary = wire()
  expect(ordinary.stimulus).toEqual([])
  expect(characterTurnCall({ context, continuation: false }).rendered?.notes).toEqual([])
  context.stimulus = [{ ...notice, sourceSeq: 45, audienceHint: '只对你说' }]
  expect(wire().stimulus).toEqual([{ content: notice.content, audienceHint: '只对你说' }])
  expect(ordinary.history.map((r: { kind: string }) => r.kind)).toEqual(['observed', 'self', 'observed'])
  for (const [seq, index] of [
    [12, 0],
    [45, 2],
  ] as const) {
    context.focusObservationSeq = seq
    context.stimulus = [{ ...notice, sourceSeq: seq }]
    expect(wire().stimulus).toEqual([{ content: notice.content }])
    expect(characterTurnCall({ context, continuation: false }).rendered?.notes).toEqual([[index, '灯灭了。']])
    expect(wire().history).toEqual(ordinary.history)
  }
  // The same words at another sequence and a summary of the target are insufficient.
  context.observations = [
    { sourceSeq: 12, value: notice },
    { sourceSeq: 45, value: { observerId: 'gpt', content: { summary: '雷雨' } } },
  ]
  context.memories = [{ text: '灯灭了。' }]
  expect(wire().stimulus).toEqual([{ content: notice.content }])
  delete context.focusObservationSeq
  expect(wire().stimulus).toEqual([{ content: notice.content }])
  context.observations = [{ sourceSeq: 45, value: notice }]
  context.history = [{ kind: 'summary', text: '记得一场雷雨' }]
  expect(wire().stimulus).toEqual([{ content: notice.content }])
})

it('D3 places the exact granted text and a direct stimulus in ordered sections', () => {
  const request = (seqs: number[]) => {
    const observations = seqs.map(sourceSeq => ({
      sourceSeq,
      value: { observerId: 'a', content: { eventNotice: '🧭原文' + sourceSeq } },
    }))
    const last = observations.at(-1)!
    const input = {
      context: {
        character: { characterId: 'a', name: '甲' },
        observations,
        knowledge: {
          entries: [
            { documentId: 'z', content: '后文' },
            { documentId: 'a', content: '前文' },
          ],
        },
        cognition: { goals: ['当下目标'] },
        scene: { name: '现场' },
        affordances: [],
        turnLimits: { remaining: 1 },
        stimulus: [{ ...last.value, sourceSeq: last.sourceSeq }],
        focusObservationSeq: last.sourceSeq,
      },
      continuation: false,
    }
    const call = presetCall(
      characterTurnCall(input),
      {
        nodes: [
          { id: 'p', name: '前置', position: 'beforeContext', role: 'system', enabled: true, content: '前置预设' },
        ],
      },
      input,
      '玩家',
    )
    expect(call.messages[1]?.content).toBe('前置预设')
    const body = call.messages[2]!.content
    let cursor = 0
    const parts = Object.fromEntries(
      call.rendered!.sections.map(({ start, end, name }) => {
        expect(start).toBeGreaterThanOrEqual(cursor)
        expect(end).toBeGreaterThan(start)
        expect(end).toBeLessThanOrEqual(body.length)
        cursor = end
        return [name, body.slice(start, end)]
      }),
    )
    expect(body.startsWith('{')).toBe(false)
    expect(body).toMatch(/【角色档案】.*【经历原文】.*【本次资料】.*【当前处境】/s)
    expect(body).not.toContain('context.history[')
    expect(parts.stimulus).toContain('🧭原文' + last.sourceSeq)
    expect(parts.knowledge!.indexOf('前文')).toBeLessThan(parts.knowledge!.indexOf('后文'))
    expect(parts.cognition).toContain('当下目标')
    expect(Object.keys(parts)).toEqual(expect.arrayContaining(['scene', 'turnLimits', 'affordances']))
    expect(call.rendered).toMatchObject({ notes: [[seqs.length - 1, '🧭原文' + last.sourceSeq]] })
    return { body, history: parts.history! }
  }
  const first = request([1]),
    next = request([1, 2])
  expect(next.history.startsWith(first.history)).toBe(true)
  expect(next.body.startsWith(first.body.slice(0, first.body.indexOf(first.history) + first.history.length))).toBe(true)
  expect(request([2]).body).not.toContain('🧭原文1')
})
