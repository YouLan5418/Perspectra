import { characterTurnCall } from '@perspectra/providers/chat'
import Ajv from 'ajv'
import { expect, it } from 'vitest'
import { prepareToolCall } from '../../packages/providers/src/chat/character-turn-call.ts'
import { decideWithFormatRetry } from '../../apps/host/src/runtime/decision-format.ts'

const REVISION = 5
const request = {
  continuation: false,
  context: {
    publicationCharacters: 2000,
    character: { characterId: 'character:wolf' },
    activity: { id: 'activity:game', revision: REVISION },
    affordances: [
      {
        actionType: 'interact',
        actionVersion: 2,
        interactions: [
          {
            label: '投票',
            targetRef: { kind: 'character', id: 'character:wolf' },
            bindingId: 'activity:game',
            definitionRef: { id: 'activity:vote', version: 1 },
            arguments: { activityId: 'activity:game', revision: REVISION },
            argumentSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['activityId', 'revision', 'target'],
              properties: {
                activityId: { const: 'activity:game', type: 'string' },
                revision: { const: REVISION, type: 'integer' },
                target: { type: 'string', enum: ['Claude', 'GPT'] },
                round: { type: 'integer', enum: [2] },
                seat: { type: 'integer', enum: [1, 2] },
              },
            },
          },
        ],
      },
    ],
  },
}

const argumentsOf = (schema: unknown) =>
  (schema as { properties: { parameters: { properties: { arguments: { properties: Record<string, object> } } } } })
    .properties.parameters.properties.arguments.properties

it('keeps the numeric revision private on the initial gateway request, including a numbered activity', () => {
  for (const toolProtocolMode of ['legacy_single', 'native_multi', 'batch_single'] as const) {
    const call = prepareToolCall({ ...request, toolProtocolMode })
    expect(JSON.stringify([call.schema, call.tools])).not.toMatch(/revision|activityId/u)
    if (toolProtocolMode !== 'legacy_single') {
      expect(call.catalog!.bindings![1]!.parameters.arguments).toEqual({
        activityId: 'activity:game',
        revision: REVISION,
      })
      expect(call.rendered!.input.context.actionRules).toMatchObject([
        { argumentSchema: { required: ['target'], properties: { target: { enum: ['Claude', 'GPT'] } } } },
      ])
    }
  }
})

it('uses equal numeric bounds only on a targeted legacy repair and preserves the other author constraints', async () => {
  const call = prepareToolCall(request)
  const option = request.context.affordances[0]!.interactions[0]!
  const { targetRef, bindingId, definitionRef } = option
  const repair = await decideWithFormatRetry(
    call,
    async step => {
      if (step.formatRepair) {
        const sent = argumentsOf(step.schema)
        expect(sent.revision).toEqual({ type: 'integer', minimum: REVISION, maximum: REVISION })
        expect(sent.round).toEqual({ type: 'integer', minimum: 2, maximum: 2 })
        expect(sent.activityId).toEqual({ const: 'activity:game', type: 'string' })
        expect(sent.target).toEqual({ type: 'string', enum: ['Claude', 'GPT'] })
        expect(sent.seat).toEqual({ type: 'integer', enum: [1, 2] })
      }
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef,
          bindingId,
          definitionRef,
          arguments: {
            activityId: 'activity:game',
            revision: step.formatRepair ? REVISION : String(REVISION),
            target: 'GPT',
          },
        },
      }
    },
    new AbortController().signal,
  )
  expect(repair).toMatchObject({ parameters: { arguments: { revision: REVISION } } })
})

it('does not loosen what the host accepts', () => {
  const validate = new Ajv({ strict: false }).compile(characterTurnCall(request).schema)
  const decision = (revision: unknown) => ({
    decision: 'perform',
    actionType: 'interact',
    parameters: {
      targetRef: { kind: 'character', id: 'character:wolf' },
      bindingId: 'activity:game',
      definitionRef: { id: 'activity:vote', version: 1 },
      arguments: { activityId: 'activity:game', revision, target: 'GPT', round: 2, seat: 1 },
    },
  })
  expect(validate(decision(REVISION))).toBe(true)
  expect(validate(decision(String(REVISION)))).toBe(false)
  expect(validate(decision(REVISION + 1))).toBe(false)
})
