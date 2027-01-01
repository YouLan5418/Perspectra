import { expect, it } from 'vitest'
import { characterTurnCall } from '@perspectra/providers/chat'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'

const context = (extra: object = {}) => ({
  character: { characterId: 'character:claude' },
  scene: { people: [{ characterId: 'character:claude' }, { characterId: 'character:player' }] },
  affordances: [],
  history: [{ kind: 'observed', content: '屋主走进厨房。' }],
  ...extra,
})
// The steps of one activation and the next round differ only in these flags and in the dynamic context.
const variants = [
  { context: context(), continuation: false, canContinueAfterPublish: true },
  { context: context(), continuation: true, canContinueAfterPublish: false, afterPublication: true },
  { context: context({ recentExecutionEvidence: [{ action: 'move' }] }), continuation: false },
  { context: context({ expressionPolicy: { speech: 'free' } }), continuation: false },
  { context: context(), continuation: false, canPerform: true, canExpressBeforeAction: true },
]

it('keeps the opening contract identical across steps, so a provider can reuse the cached prefix', () => {
  for (const call of [characterTurnCall, prepareToolCall]) {
    const openings = new Set(variants.map(request => call(request).messages[0]!.content))
    expect(openings.size).toBe(1)
  }
})

it('offers the same gateway tool whoever is present, wherever she can go and whether this step can still perform', () => {
  const move = (ids: string[]) => ({ actionType: 'move', destinations: ids.map(locationId => ({ locationId })) })
  const tea = {
    actionType: 'interact',
    interactions: [
      {
        targetRef: { kind: 'entity', id: 'entity:tea' },
        bindingId: 'status',
        definitionRef: { id: 'status:drink-tea', version: 1 },
        argumentSchema: { type: 'object', properties: { amount: { type: 'integer', enum: [1] } } },
      },
    ],
  }
  const requests = [
    { context: context({ affordances: [move(['location:kitchen']), tea] }), continuation: false },
    {
      context: context({
        affordances: [move(['location:bathroom', 'location:hall'])],
        scene: { people: [{ characterId: 'character:claude' }] },
      }),
      continuation: false,
    },
    { context: context(), continuation: true, canPerform: false, afterPublication: true },
    { context: context({ affordances: [tea] }), continuation: true, canPerform: true },
  ]
  for (const canExpressBeforeAction of [false, true]) {
    const tools = new Set(
      requests.map(request => JSON.stringify(prepareToolCall({ ...request, canExpressBeforeAction }).schema)),
    )
    expect(tools.size).toBe(1)
  }
})

it('puts her goals and feelings after the history, since they can change while the history only grows', () => {
  const call = characterTurnCall({
    context: context({ cognition: { goals: [{ value: '切蛋糕' }] }, goals: [] }),
    continuation: false,
  })
  const keys = call.rendered!.sections.map(s => s.name)
  expect(keys.indexOf('cognition')).toBeGreaterThan(keys.indexOf('history'))
  expect(keys.indexOf('goals')).toBeGreaterThan(keys.indexOf('history'))
})

it('tells a step that can no longer perform so at the end, since the tool still offers perform', () => {
  const last = characterTurnCall({ context: context(), continuation: true, canPerform: false }).messages.at(-1)!.content
  expect(last.split('本步许可').at(-1)).toContain('本步不能移动或执行交互')
})

it('still states every step-specific rule, at the end of the request after the authorized context', () => {
  const rules: [object, string][] = [
    [variants[0]!, '首次表达后'],
    [variants[1]!, '刚才的表达已经发表'],
    [variants[2]!, '执行证据只说明实际结果及其范围'],
    [variants[3]!, '临时玩法以当前表达许可'],
    [variants[4]!, '行动前的表达可以放在 before'],
    [{ context: context(), continuation: false }, '单独表达后本次机会结束'],
  ]
  for (const [request, rule] of rules) {
    const call = characterTurnCall(request as Parameters<typeof characterTurnCall>[0])
    const last = call.messages.at(-1)!.content
    expect(last).toContain('屋主走进厨房')
    expect(last).toContain('【当前处境】')
    expect(last.indexOf(rule)).toBeGreaterThan(last.indexOf('屋主走进厨房'))
    expect(call.rendered!.sections.at(-1)?.name).toBe('turnInstructions')
  }
})
