import { expect, it } from 'vitest'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { characterRequestText } from './character-context-text.ts'
import { characterTurnCall } from './character-turn-call.ts'
import { presetCall } from './preset-runtime.ts'
const source = { sourceKind: 'reported_speech', sourceId: 'event:private', sourceHash: 'sha256:internal' }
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
    return call.messages
  }
  const messages = render('trace-a')
  const user = JSON.parse(messages.at(-1)!.content)
  expect(user).not.toHaveProperty('decisionId')
  expect(user.context.activity.game.decisionId).toBe('authored')
  expect(user.result.action.parameters.decisionId).toBe('selected')
  expect(messages).toEqual(render('trace-b'))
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
  const rendered = JSON.parse(characterRequestText(request))
  expect(rendered.currentSceneAfterMove).toMatchObject({
    locationId: 'church',
    people: context.scene && (context.scene as WorldJsonObject).people,
  })
  expect(JSON.stringify(rendered.currentSceneAfterMove)).not.toContain('乙')
  const rejected = { ...request, result: { ...request.result, status: 'rejected' } }
  expect(JSON.parse(characterRequestText(rejected)).currentSceneAfterMove).toBeUndefined()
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
    rendered = JSON.parse(characterTurnCall(request).messages.at(-1)!.content)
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
    initial = JSON.parse(before)
  expect(initial.context.history.map((r: WorldJsonObject) => r.kind)).toEqual(['observed', 'self', 'observed'])
  expect(initial.context.history[0].content.content.speech.segments[0].text).toBe('最早的对白')
  request.context.selfObservations.push({
    sourceSeq: 5,
    content: { actionType: 'speak', segments: [{ type: 'speech', text: '新回答' }] },
  })
  request.context.stimulus = [{ content: { text: '另一个刺激' } }]
  const after = characterRequestText(request),
    next = JSON.parse(after)
  expect(next.context.history.slice(0, 3)).toEqual(initial.context.history)
  // Everything up to the end of the earlier history is unchanged, so a provider can reuse that whole prefix.
  expect(after.startsWith(before.slice(0, before.indexOf('],"locationId"')))).toBe(true)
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
  const rendered = JSON.parse(characterRequestText(request))
  expect(rendered.context.history[0].content).toEqual({
    content: { actorId: 'b', actionType: 'private_interaction', contentVisibility: 'occurrence_only' },
  })
  expect(rendered.context.history[1].content).toEqual({ text: '授权的自定义观察' })
})
it('puts only the unchanging profile before the growing history, everything that can change after it and the new stimulus last', () => {
  const rendered = JSON.parse(
    characterRequestText({
      context: {
        character: { characterId: 'a', locationId: 'kitchen' },
        observations: [{ sourceSeq: 1, value: { content: { text: '早先的经历' } } }],
        cognition: { observations: [] },
        publicationCharacters: [],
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
    }),
  )
  expect(Object.keys(rendered.context)).toEqual([
    'character',
    'publicationCharacters',
    'knownStatusNote',
    'history',
    'cognition',
    'locationId',
    'knownStatus',
    'items',
    'scene',
    'affordances',
    'activity',
    'statusChanges',
    'stimulus',
  ])
})

it('explains a newly confirmed public value without dating the underlying change', () => {
  const statusChanges = [{ key: 'festival', label: '校庆开幕', from: false, to: true }]
  const context = { character: { characterId: 'character:a' }, statusChanges }
  const call = characterTurnCall({ context, continuation: false })
  const guide = call.messages.find(message => message.role === 'system')!.content
  expect(guide).not.toContain('自你上次行动以来已经实际发生')
  expect(guide).toMatch(/context\.statusChanges.*上次行动.*初始状态.*重新确认.*无法.*时间/)
  expect(JSON.parse(call.messages.at(-1)!.content).context.statusChanges).toEqual(statusChanges)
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
  const wire = () => JSON.parse(characterRequestText({ context })).context
  const ordinary = wire()
  expect(ordinary.stimulus).toEqual([])
  expect(ordinary.history.map((r: { kind: string }) => r.kind)).toEqual(['observed', 'self', 'observed'])
  for (const [seq, index] of [
    [12, 0],
    [45, 2],
  ] as const) {
    context.focusObservationSeq = seq
    context.stimulus = [{ ...notice, sourceSeq: seq }]
    expect(wire().stimulus).toEqual([{ observation: `context.history[${index}]` }])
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
