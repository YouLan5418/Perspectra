import { expect, it } from 'vitest'
import Ajv from 'ajv'
import { ChoiceSequence, bindChoice, prepareCatalog, type ToolCatalog } from './tool-catalog.ts'
import { characterTurnCall, prepareToolCall } from './character-turn-call.ts'
import { decodeNativeCalls } from './tool-encoding.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'

function resolveChoice(op: WorldJsonObject, catalog: ToolCatalog) {
  return bindChoice(catalog, op, (schema, fields) => {
    if (!new Ajv({ strict: false }).validate(schema, fields)) throw new TypeError('invalid author arguments')
  })
}
function windowOf(sequence: ChoiceSequence, context: WorldJsonObject, canPerform: boolean) {
  const { catalog, context: visible } = prepareCatalog({ continuation: false, canPerform, context }, sequence)
  expect(Object.isFrozen(catalog)).toBe(true)
  expect(Object.isFrozen(catalog.bindings)).toBe(true)
  return { catalog, context: visible, actions: catalog.bindings! }
}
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
  const menu = new ChoiceSequence()
  const prepare = (epoch: string) =>
    windowOf(
      menu,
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
  const menu = new ChoiceSequence()
  const choices = (ids: string[], enabled = true) =>
    windowOf(
      menu,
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
  expect(() => resolveChoice(move(2), later.catalog)).toThrow(TypeError)
  expect(resolveChoice(move(2), first.catalog)).toMatchObject({ parameters: { locationId: 'b' } })
  const restored = choices(['c', 'b', 'a'])
  expect(restored.context.actionIndex).toEqual(['移动 3,4,1'])
  expect(resolveChoice(move(4), restored.catalog)).toMatchObject({ parameters: { locationId: 'b' } })
})

it.each([true, false])('binds offered constants and validates the original contract (required=%s)', required => {
  const menu = new ChoiceSequence()
  const job = (task: string) => ({
    ...offer('a'),
    arguments: { task },
    argumentSchema: {
      type: 'object',
      ...(required && { required: ['task'] }),
      additionalProperties: false,
      properties: { task: { type: 'string', const: task } },
    },
  })
  const prepare = (tasks: string[]) =>
    windowOf(
      menu,
      { character: { characterId: 'actor' }, affordances: [{ actionType: 'interact', interactions: tasks.map(job) }] },
      true,
    )
  const a = prepare(['audit', 'draft'])
  const b = prepare(['draft'])
  expect(a.context.actionRules).toEqual(b.context.actionRules)
  expect(a.context.actionRules).toHaveLength(1)
  expect(a.context.actionRules).toMatchObject([{ choiceFields: ['task'] }])
  expect(JSON.stringify(a.context.actionRules)).not.toMatch(/audit|draft/)
  expect(JSON.stringify(b.context.affordances)).not.toContain('audit')
  expect(resolveChoice(interaction(2, {}), b.catalog)).toMatchObject({
    parameters: { arguments: { task: 'draft' } },
  })
  expect(() => resolveChoice(interaction(1, {}), b.catalog)).toThrow(TypeError)
  expect(() => resolveChoice(interaction(2, { task: 'audit' }), b.catalog)).toThrow(TypeError)
})
const interaction = (choice: number, args: WorldJsonObject) => ({
  decision: 'perform',
  actionType: 'interact',
  parameters: { choice, arguments: args },
})
const validate = (value: unknown) =>
  new Ajv({ strict: false }).compile(characterTurnCall({ continuation: false, context: context() }).schema)(value)
it('keeps distinct contracts and all choices while sharing only identical rules', () => {
  const menu = new ChoiceSequence(),
    request = { continuation: false, context: context() }
  const original = structuredClone(request)
  const call = prepareToolCall(request, menu)
  const body = call.rendered!.input.context as Record<string, any>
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
  expect(Object.keys(call.catalog!.bindings!)).toHaveLength(5)
  const resolve = (op: WorldJsonObject) => resolveChoice(op, call.catalog!)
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
    expect(() => resolve(invalid)).toThrow(TypeError)
  const later = prepareToolCall({ ...request, context: context('back') }, menu)
  expect(later.schema).toEqual(call.schema)
  expect(() => resolveChoice(move(1), later.catalog!)).toThrow(TypeError)
  expect(validate(resolve(move(1)))).toBe(true)
})
it.each(['batch_single', 'native_multi'] as const)(
  'preserves order and ids, rejects a malformed sibling of %s',
  toolProtocolMode => {
    const menu = new ChoiceSequence()
    const call = prepareToolCall({ continuation: false, context: context(), toolProtocolMode }, menu)
    const calls = [
      { id: 'one', name: 'interact', arguments: { choice: 2, arguments: { text: '明天见' } } },
      { id: 'two', name: 'move', arguments: { choice: 1 } },
      { id: 'three', name: 'move', arguments: { choice: 123 } },
    ]
    const ops = calls.map(c => ({ kind: 'world_action', callId: c.id, actionType: c.name, parameters: c.arguments }))
    const decode = (length: number) => {
      const raw =
        toolProtocolMode === 'native_multi'
          ? decodeNativeCalls(calls.slice(0, length), call.catalog)
          : { ops: ops.slice(0, length) }
      if (!raw) throw new TypeError('invalid tool')
      return (raw.ops as WorldJsonObject[]).map(op => resolveChoice(op, call.catalog!))
    }
    expect(JSON.stringify(call.tools)).not.toContain('bindingId')
    expect(() => decode(3)).toThrow(TypeError)
    expect(decode(2)).toMatchObject([
      { callId: 'one', parameters: { targetRef: { id: 'a' }, arguments: { text: '明天见', withId: 'a' } } },
      { callId: 'two', parameters: { locationId: 'room' } },
    ])
    const disabled = prepareToolCall(
      { continuation: true, canPerform: false, context: context(), toolProtocolMode },
      menu,
    )
    expect(disabled.catalog?.bindings).toEqual({})
    expect(disabled.tools).toEqual(call.tools)
    expect(disabled.rendered!.input.context.affordances).toEqual([{ actionType: 'speak' }])
  },
)
