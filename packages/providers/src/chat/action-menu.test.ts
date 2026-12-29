import { expect, it } from 'vitest'
import Ajv from 'ajv'
import { ActionMenu, expandActionChoices } from './action-menu.ts'
import { characterTurnCall } from './character-turn-call.ts'
import { gatewayTurnCall } from '../llm/gateway-turn-call.ts'
import { nativeProposal } from './turn-proposal.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

function offer(id: string, maximum = 20) {
  return {
    definitionRef: { id: 'author:invite', version: 3 },
    bindingId: 'internal-binding',
    targetRef: { kind: 'character', id },
    label: '邀请' + id,
    whenToUse: '确认后才生效。',
    messageAttachment: true,
    arguments: { withId: id, text: '' },
    argumentSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        withId: { type: 'string', enum: ['a', 'b'], const: id },
        text: { type: 'string', minLength: 1, maxLength: maximum },
      },
      required: ['withId', 'text'],
    },
  }
}
const context = (locationId = 'front') => ({
  character: { characterId: 'actor', locationId },
  affordances: [
    { actionType: 'speak' },
    { actionType: 'move', destinations: [{ locationId: 'room', name: '二楼' }] },
    {
      actionType: 'interact',
      interactions: [
        offer('a'),
        offer('b'),
        offer('b', 30),
        {
          label: '拿起',
          targetRef: { kind: 'entity', id: 'cup' },
          bindingId: 'internal-binding',
          definitionRef: { id: 'take', version: 1 },
          arguments: { variant: 'left' },
        },
      ],
    },
  ],
  items: { current: [{ entityId: 'cup', kind: '白杯' }], lastObserved: [] },
})
it('keeps operation aliases and tool hints out of the stable rule prefix', () => {
  const menu = new ActionMenu()
  const prepare = (epoch: string) =>
    menu.prepare(
      {
        affordances: [
          {
            actionType: 'interact',
            interactions: ['a', 'b'].map(id => ({
              ...offer(id),
              offerId: epoch + id,
              toolProjection: { presentation: 'native', name: 'invite' },
            })),
          },
        ],
      },
      true,
    )
  const before = prepare('old-'),
    after = prepare('new-')
  expect(before.context.actionRules).toHaveLength(1)
  expect(after.context.actionRules).toEqual(before.context.actionRules)
  expect(JSON.stringify(before.context)).not.toMatch(/old-|toolProjection/)
  expect(Object.keys(before.actions)).toEqual(['1', '2'])
  expect(Object.keys(after.actions)).toEqual(['3', '4'])
})

const move = (choice: number) => ({ decision: 'perform', actionType: 'move', parameters: { choice } })
it('retains distinct same-name destinations across reordering without reusing withdrawn numbers', () => {
  const menu = new ActionMenu()
  const choices = (ids: string[], enabled = true) =>
    menu.prepare(
      {
        character: { characterId: 'actor', locationId: 'home' },
        affordances: [{ actionType: 'move', destinations: ids.map(locationId => ({ locationId, name: '大厅' })) }],
      },
      enabled,
    )
  const first = choices(['a', 'b', 'c'])
  expect(choices([], false).actions).toEqual({})
  const later = choices(['c', 'a'])
  expect(later.context.actionIndex).toEqual(['移动 3,1'])
  expect(expandActionChoices(move(2), later.actions)).toEqual(move(2))
  expect(expandActionChoices(move(2), first.actions)).toMatchObject({ parameters: { locationId: 'b' } })
  const restored = choices(['c', 'b', 'a'])
  expect(restored.context.actionIndex).toEqual(['移动 3,4,1'])
  expect(expandActionChoices(move(4), restored.actions)).toMatchObject({ parameters: { locationId: 'b' } })
})

it('shares a rule across required option constants and validates the original contract on expansion', () => {
  const menu = new ActionMenu()
  const job = (task: string) => ({
    ...offer('a'),
    arguments: { task },
    argumentSchema: {
      type: 'object',
      required: ['task'],
      additionalProperties: false,
      properties: { task: { type: 'string', const: task } },
    },
  })
  const prepare = (tasks: string[]) =>
    menu.prepare(
      { character: { characterId: 'actor' }, affordances: [{ actionType: 'interact', interactions: tasks.map(job) }] },
      true,
    )
  const a = prepare(['audit', 'draft'])
  const b = prepare(['draft'])
  expect(a.context.actionRules).toEqual(b.context.actionRules)
  expect(a.context.actionRules).toHaveLength(1)
  expect(a.context.actionRules[0]).toMatchObject({ choiceFields: ['task'] })
  expect(JSON.stringify(a.context.actionRules)).not.toMatch(/audit|draft/)
  expect(JSON.stringify(b.context.affordances)).not.toContain('audit')
  expect(expandActionChoices(interaction(2, {}), b.actions)).toMatchObject({
    parameters: { arguments: { task: 'draft' } },
  })
  expect(expandActionChoices(interaction(1, {}), b.actions)).toMatchObject({ parameters: { choice: 1 } })
  expect(expandActionChoices(interaction(2, { task: 'audit' }), b.actions)).toMatchObject({ parameters: { choice: 2 } })
})
const interaction = (choice: number, args: WorldJsonObject) => ({
  decision: 'perform',
  actionType: 'interact',
  parameters: { choice, arguments: args },
})
const validate = (value: unknown) =>
  new Ajv({ strict: false }).compile(characterTurnCall({ continuation: false, context: context() }).schema)(value)
it('keeps distinct contracts and all choices while sharing only identical rules', () => {
  const menu = new ActionMenu(),
    request = { continuation: false, context: context() }
  const original = structuredClone(request)
  const call = gatewayTurnCall(request, menu)
  const body = JSON.parse(call.messages[1]!.content).context
  expect(request).toEqual(original)
  expect(body.actionExplanations).toBeUndefined()
  expect(body.actionRules).toHaveLength(3)
  expect(body.actionRules[0]).toMatchObject({
    messageAttachment: true,
    whenToUse: '确认后才生效。',
    targetFields: ['withId'],
    argumentSchema: { required: ['text'] },
  })
  expect(body.affordances[2].options).toHaveLength(2)
  expect(body.affordances[4].options[0]).toEqual([5, '拿起：白杯', 'cup', { variant: 'left' }])
  expect(JSON.stringify([body, call.schema])).not.toMatch(/internal-binding|definitionRef/)
  expect(Object.keys(call.actionBindings!)).toHaveLength(5)
  const resolve = (op: WorldJsonObject) => expandActionChoices(op, call.actionBindings!)
  expect(resolve(move(1))).toEqual({ decision: 'perform', actionType: 'move', parameters: { locationId: 'room' } })
  expect(resolve(interaction(3, { text: '来吗' }))).toMatchObject({
    parameters: { targetRef: { id: 'b' }, arguments: { withId: 'b', text: '来吗' } },
  })
  expect(resolve(interaction(5, {}))).toMatchObject({ parameters: { arguments: { variant: 'left' } } })
  for (const legal of [
    move(1),
    interaction(2, { text: '来吗' }),
    interaction(4, { text: 'a'.repeat(26) }),
    interaction(5, {}),
  ])
    expect(validate(resolve(legal))).toBe(true)
  for (const invalid of [
    move(2),
    move(-1),
    { ...move(1), parameters: { choice: 1, locationId: 'other' } },
    interaction(2, { text: '' }),
    interaction(3, { text: 'a'.repeat(26) }),
    interaction(3, { withId: 'a', text: '换目标' }),
    interaction(5, { variant: 'right' }),
    interaction(5, { extra: true }),
    interaction(9, {}),
  ])
    expect(validate(resolve(invalid))).toBe(false)
  const later = gatewayTurnCall({ ...request, context: context('back') }, menu)
  expect(later.schema).toEqual(call.schema)
  expect(validate(expandActionChoices(move(1), later.actionBindings!))).toBe(false)
  expect(validate(resolve(move(1)))).toBe(true)
})
it.each(['batch_single', 'native_multi'] as const)(
  'preserves order, ids, and invalid siblings of %s',
  toolProtocolMode => {
    const menu = new ActionMenu()
    const call = gatewayTurnCall({ continuation: false, context: context(), toolProtocolMode }, menu)
    const calls = [
      { id: 'one', name: 'interact', arguments: { choice: 2, arguments: { text: '明天见' } } },
      { id: 'two', name: 'move', arguments: { choice: 1 } },
      { id: 'three', name: 'move', arguments: { choice: 123 } },
    ]
    const ops = calls.map(c => ({ kind: 'world_action', callId: c.id, actionType: c.name, parameters: c.arguments }))
    const raw = toolProtocolMode === 'native_multi' ? nativeProposal(calls, call.tools!) : { abstain: false, ops }
    expect(JSON.stringify(call.tools)).not.toContain('bindingId')
    expect(expandActionChoices(raw, call.actionBindings!)).toMatchObject({
      ops: [
        { callId: 'one', parameters: { targetRef: { id: 'a' }, arguments: { text: '明天见', withId: 'a' } } },
        { callId: 'two', parameters: { locationId: 'room' } },
        { callId: 'three', parameters: { choice: 123 } },
      ],
    })
    const disabled = gatewayTurnCall(
      { continuation: true, canPerform: false, context: context(), toolProtocolMode },
      menu,
    )
    expect(disabled.actionBindings).toEqual({})
    expect(disabled.tools).toEqual(call.tools)
    expect(JSON.parse(disabled.messages[1]!.content).context.affordances).toEqual([{ actionType: 'speak' }])
  },
)
