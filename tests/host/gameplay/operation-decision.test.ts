import { expect, it, vi } from 'vitest'
import { prepareToolCall } from '../../../packages/providers/src/chat/character-turn-call.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { decideWithFormatRetry } from '../../../apps/host/src/runtime/decision-format.ts'

const parameters = {
  targetRef: { kind: 'location', id: 'room' },
  definitionRef: { id: 'field:search', version: 1 },
  bindingId: 'operation:chosen',
  arguments: {},
}
const call = (singleDecision: boolean) =>
  prepareToolCall({
    toolProtocolMode: 'native_multi',
    continuation: false,
    canPerform: true,
    context: {
      ...(singleDecision ? { activity: { id: 'field', revision: 2 } } : {}),
      turnQueries: [
        {
          name: 'read_map',
          description: 'map',
          schema: { type: 'object', additionalProperties: false, properties: {} },
        },
      ],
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
const selected = { ...submit, parameters: { choice: 1 } }
const query = { kind: 'query', tool: 'read_map', args: {}, callId: 'call_read' }
const express = { kind: 'express', segments: [{ type: 'speech', text: '找到一张纸。' }], callId: 'call_express' }
const issue = (value: WorldJsonObject, singleDecision = true, reserve?: () => boolean) =>
  decideWithFormatRetry(call(singleDecision), async () => value, new AbortController().signal, reserve)
it('preserves one activity decision and the original call id', async () => {
  await expect(issue({ ops: [selected] })).resolves.toEqual({ abstain: false, ops: [submit] })
  await expect(issue({ ops: [express] })).resolves.toEqual({ abstain: false, ops: [express] })
  await expect(issue({ abstain: true, ops: [] })).resolves.toEqual({ abstain: true, ops: [] })
})
it('keeps native world and query receipts distinct and rejects an operation disguised as a query', async () => {
  await expect(issue({ ops: [submit] }, false)).resolves.toEqual({ abstain: false, ops: [submit] })
  await expect(issue({ ops: [query] }, false)).resolves.toEqual({ abstain: false, ops: [query] })
  await expect(issue({ ops: [{ ...query, tool: 'search_room' }] }, false)).rejects.toThrow('角色输出无效')
})
it.each(
  [
    [selected, { ...selected, callId: 'call_two' }],
    [submit],
    [{ ...selected, parameters: { choice: 1, arguments: { extra: 1 } } }],
    [query],
    [{ ...submit, parameters: { ...parameters, arguments: { extra: 1 } } }],
    [{ kind: 'mind_op', op: 'retire_habit', habitId: 'one', callId: 'call_one' }],
  ].map(ops => ({ ops })),
)('rejects an invalid activity proposal without another model call %#', async ({ ops }) => {
  const retry = vi.fn(() => false)
  await expect(issue({ ops }, true, retry)).rejects.toThrow('角色输出无效')
  expect(retry).not.toHaveBeenCalled()
})
