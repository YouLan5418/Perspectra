import Ajv from 'ajv'
import { expect, it } from 'vitest'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { characterTurnCall } from '@perspectra/providers/chat'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { decideWithFormatRetry } from '../../apps/host/src/runtime/decision-format.ts'

it('isolates author schemas and stale options across mutations and model instances', async () => {
  const model = {},
    other = {}
  const schema = { type: 'object', properties: { text: { const: 'a' } }, required: ['text'] }
  const window = () =>
    prepareToolCall({
      continuation: false,
      toolProtocolMode: 'native_multi',
      context: { turnQueries: [{ name: 'lookup', description: 'look', schema }] },
    })
  const first = window()
  const check = (call: ReturnType<typeof window>, owner: object, text: string) =>
    decideWithFormatRetry(
      call,
      async () => ({ ops: [{ kind: 'query', tool: 'lookup', args: { text } }] }),
      new AbortController().signal,
      () => false,
      owner,
    )
  await check(first, model, 'a')
  schema.properties.text.const = 'b'
  const next = window()
  await check(first, model, 'a')
  await check(first, other, 'a')
  await check(next, other, 'b')
  await expect(check(first, other, 'b')).rejects.toThrow('角色输出无效')
  await expect(check(next, model, 'a')).rejects.toThrow('角色输出无效')
  await check(next, model, 'b')
})

it('compiles a local tool schema when interactions share targets and bindings', () => {
  const interactions = ['take', 'inspect'].map(action => ({
    targetRef: { kind: 'entity', id: 'entity:brass-key' },
    bindingId: `binding:key-${action}`,
    definitionRef: { id: `base:${action}`, version: 1 },
    arguments: {},
  }))
  // One binding can expose multiple argument choices for the same target.
  interactions.push({ ...interactions[0]!, arguments: { variant: 'other' } })
  const call = prepareToolCall({
    continuation: false,
    canPerform: true,
    context: {
      character: { characterId: 'character:companion' },
      scene: { people: [] },
      affordances: [{ actionType: 'interact', interactions }],
    },
  })
  const validate = new Ajv({ strict: false }).compile(call.schema)
  for (const parameters of interactions) {
    expect(validate({ decision: 'perform', actionType: 'interact', parameters })).toBe(true)
  }
  // The tool does not list this step's targets, so it stays the same across steps; the rulebook refuses an unknown
  // target, and a malformed one still fails here.
  expect(
    validate({
      decision: 'perform',
      actionType: 'interact',
      parameters: { ...interactions[0]!, targetRef: { kind: 'entity' } },
    }),
  ).toBe(false)
})

it.each([true, false])('keeps fixed dialogue literal in both tools (narration: %s)', narration => {
  const context = { expressionPolicy: { speech: 'choices', speechChoices: ['同意'], narration } }
  for (const build of [characterTurnCall, prepareToolCall]) {
    const call = build({ continuation: false, context })
    const valid = new Ajv({ strict: false }).compile(call.schema)
    const publish = (type: string, text: string) => ({ decision: 'publish', segments: [{ type, text }] })
    expect(valid(publish('speech', '同意'))).toBe(true)
    expect(valid(publish('speech', '我同意。'))).toBe(false)
    expect(valid(publish('narration', '点点头。'))).toBe(narration)
    expect(valid({ decision: 'abstain' })).toBe(true)
    expect(JSON.parse(call.messages[1]!.content).turnInstructions).toContain('context.expressionPolicy.speechChoices')
  }
})

it('diagnoses only the chosen branch while preserving a legal audience or pre-action expression', async () => {
  const message = {
    targetRef: { kind: 'character', id: 'friend' },
    bindingId: 'send',
    definitionRef: { id: 'message', version: 1 },
  }
  const interactions = ['letter', 'sms'].map(medium => ({
    ...message,
    arguments: { medium, text: '' },
    argumentSchema: {
      type: 'object',
      required: ['medium', 'text'],
      properties: { medium: { const: medium }, text: { type: 'string', minLength: 1 } },
    },
  }))
  const request = {
    continuation: false,
    canExpressBeforeAction: true,
    context: {
      scene: { people: [{ characterId: 'friend' }] },
      affordances: [
        { actionType: 'move', destinations: [{ locationId: 'room' }] },
        { actionType: 'interact', interactions },
      ],
    },
  }
  const gateway = prepareToolCall(request)
  const speech = (text: string) => [{ type: 'speech', text }]
  const move = {
    decision: 'perform',
    actionType: 'move',
    parameters: { locationId: 'room' },
    before: { segments: speech('我去看看。') },
  }
  const direct = { decision: 'publish', scope: 'direct', addresseeIds: ['friend'], segments: speech('在吗？') }
  async function repair(first: WorldJsonObject, second: WorldJsonObject) {
    let attempts = 0
    let notice = ''
    const result = await decideWithFormatRetry(
      gateway,
      async call => {
        if (++attempts === 1) return first
        notice = call.messages.at(-1)!.content
        expect(new Ajv({ strict: false }).compile(call.schema)(second)).toBe(true)
        return second
      },
      new AbortController().signal,
    )
    expect(attempts).toBe(2)
    expect(result).toEqual(second)
    return notice
  }
  const movement = await repair({ ...move, parameters: { locationId: 123 } }, move)
  expect(movement).toContain('/parameters/locationId')
  expect(movement).not.toMatch(/before|对白属于|收件人/)
  const greeting = await repair({ ...direct, segments: speech('') }, direct)
  expect(greeting).toContain('/segments/0/text')
  expect(greeting).not.toMatch(/收件人|addresseeIds|actionType|narration/)
  const recipient = await repair({ ...direct, addresseeIds: [] }, direct)
  expect(recipient).toContain('/addresseeIds')
  expect(recipient).not.toContain('/segments')
  const noBranch = await repair({ decision: 'perform', actionType: 'invented' }, move)
  expect(noBranch).toContain('/actionType')
  expect(noBranch).not.toMatch(/segments|收件人/)
  const sms = (text: string) => ({
    decision: 'perform',
    actionType: 'interact',
    parameters: { ...message, arguments: { medium: 'sms', text } },
  })
  const emptySms = await repair(sms(''), sms('到家了'))
  expect(emptySms).toContain('/parameters/arguments/text')
  expect(emptySms).not.toMatch(/medium|letter|收件人/)
})
