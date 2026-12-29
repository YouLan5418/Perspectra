import { expect, it, vi } from 'vitest'
import { characterTurnCall, type ChatCall } from '@perspectra/providers/chat'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { decideWithFormatRetry } from '../../../apps/host/src/runtime/decision-format.ts'

const parameters = {
  targetRef: { kind: 'location', id: 'room' },
  definitionRef: { id: 'field:search', version: 1 },
  bindingId: 'operation:chosen',
  arguments: {},
}
const strict = characterTurnCall({
  continuation: false,
  canPerform: true,
  context: {
    activity: { id: 'field', revision: 2 },
    actorId: 'cheng',
    affordances: [
      {
        actionType: 'interact',
        interactions: [
          { ...parameters, argumentSchema: { type: 'object', additionalProperties: false, properties: {} } },
        ],
      },
    ],
  },
})
const submit = { kind: 'world_action', actionType: 'interact', parameters, callId: 'call_one' }
const query = { kind: 'query', tool: 'read_map', args: {}, callId: 'call_read' }
const express = { kind: 'express', segments: [{ type: 'speech', text: '找到一张纸。' }], callId: 'call_express' }
const call = (singleDecision: boolean): ChatCall => ({
  ...strict,
  toolProtocolMode: 'native_multi',
  tools: ['search_room', 'read_map', 'express'].map(name => ({
    name,
    description: name,
    schema: { type: 'object', additionalProperties: false, properties: {} },
  })),
  turnToolPlan: {
    routes: [{ name: 'search_room', choices: [1] }],
    queryNames: singleDecision ? [] : ['read_map'],
    singleDecision,
  },
})
const issue = (value: WorldJsonObject, singleDecision = true, reserve?: () => boolean) =>
  decideWithFormatRetry(call(singleDecision), async () => value, new AbortController().signal, strict.schema, reserve)
it('lowers exactly one projected activity action into the existing strict decision', async () => {
  await expect(issue({ ops: [submit] })).resolves.toEqual({ decision: 'perform', actionType: 'interact', parameters })
  await expect(issue({ ops: [express] })).resolves.toEqual({ decision: 'publish', segments: express.segments })
  await expect(issue({ abstain: true, ops: [] })).resolves.toEqual({ decision: 'abstain' })
})
it('keeps native world and query receipts distinct and rejects an operation disguised as a query', async () => {
  await expect(issue({ ops: [submit] }, false)).resolves.toEqual({ abstain: false, ops: [submit] })
  await expect(issue({ ops: [query] }, false)).resolves.toEqual({ abstain: false, ops: [query] })
  await expect(issue({ ops: [{ ...query, tool: 'search_room' }] }, false)).rejects.toThrow('角色输出无效')
})
it.each(
  [
    [submit, { ...submit, callId: 'call_two' }],
    [query],
    [{ ...submit, parameters: { ...parameters, arguments: { extra: 1 } } }],
    [{ kind: 'mind_op', op: 'retire_habit', habitId: 'one', callId: 'call_one' }],
  ].map(ops => ({ ops })),
)('rejects an invalid activity proposal without another model call %#', async ({ ops }) => {
  const retry = vi.fn(() => false)
  await expect(issue({ ops }, true, retry)).rejects.toThrow('角色输出无效')
  expect(retry).not.toHaveBeenCalled()
})
