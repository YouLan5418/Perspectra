import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { estimateRequestTokens } from '@perspectra/providers/chat'
import { useDecisionInputs } from '../support/decision-inputs.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'
import { createRoleplayCore } from '../support/roleplay-runtime.ts'

const protocols = ['openai-responses', 'anthropic', 'google'] as const
const actor = 'character:companion'
const friend = 'character:friend'
const inputFor = useDecisionInputs()
const signature = Buffer.from('PRIVATE_SIGNATURE').toString('base64')
const reply = (i: number) => ({ segments: [{ type: 'speech', text: '听见了' + i + '。' }], endTurn: true })

function expectExchange(protocol: (typeof protocols)[number], rows: unknown[], turn: number) {
  const args = reply(turn)
  const output = '{"status":"accepted"}'
  const name = 'express'
  const [call, result] = rows.slice(-3)
  if (protocol === 'openai-responses') {
    const call_id = 'call_' + turn + '_0'
    // The response-local fc_* item id must neither accompany nor become part of the call id.
    expect(call).toEqual({ type: 'function_call', call_id, name, arguments: JSON.stringify(args) })
    expect(result).toEqual({ type: 'function_call_output', call_id, output })
  } else if (protocol === 'anthropic') {
    expect(call).toMatchObject({
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'toolu_0', name, input: args }],
    })
    expect(result).toMatchObject({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_0', content: output, is_error: false }],
    })
  } else {
    expect(call).toMatchObject({ role: 'model', parts: [{ functionCall: { name, args } }] })
    expect(result).toMatchObject({
      role: 'user',
      parts: [{ functionResponse: { name, response: { output } } }],
    })
  }
}

it.each(protocols)('appends committed dialogue to the complete %s request by default', async protocol => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'protocol-wakes-'))
  onTestFinished(() => rmSync(dataDirectory, { recursive: true, force: true }))
  const raw: string[] = []
  const provider = await startFakeProvider(protocol, (_, body) => {
    raw.push(body)
    return {
      thinking: 'PRIVATE_THOUGHT',
      calls: [{ name: 'express', args: reply(raw.length), signature }],
    }
  })
  onTestFinished(provider.close)
  const models = fakeModels(provider.endpoint, protocol, 'fixture', 'fixture-key', 'official')
  const host = await createRoleplayCore({
    dataDirectory,
    packPath: packFixture('cross-scene-activity'),
    models: {
      ...models,
      characters: { [friend]: { ...models.default, decision: { ...models.default.decision, cacheMode: 'passive' } } },
    },
    executionBudget: { maxActivations: 1 },
  })
  onTestFinished(() => host.close())
  const key = protocol === 'openai-responses' ? 'input' : protocol === 'anthropic' ? 'messages' : 'contents'
  for (let i = 1; i <= 3; i++) {
    const text = '在吗' + i + '？'
    const state = await host.submit(text)
    expect(provider.calls).toHaveLength(i)
    expect(state.transcript.filter(t => t.text === reply(i).segments[0]!.text)).toHaveLength(1)
    const call = provider.calls.at(-1)!
    expect(call.userText).toContain(text)
    expect(inputFor(call).context.stimulus).toMatchObject([{ content: { speech: { text } } }])
    const segments = host.creatorInspection({ characterId: actor }).character!.mind.decision?.segments
    expect(segments?.requestTokens).toBe(estimateRequestTokens(raw.at(-1)!))
    if (i === 1) continue
    expect(segments?.wireAppended).toBe(true)
    const rows = call.body[key] as unknown[]
    // Removing only the new call, receipt and user message must restore the entire preceding HTTP body.
    expect(JSON.stringify({ ...call.body, [key]: rows.slice(0, -3) })).toBe(raw.at(-2))
    expectExchange(protocol, rows, i - 1)
    expect(call.userText).not.toContain('在吗' + (i - 1) + '？')
    expect(raw.at(-1)).not.toContain('PRIVATE_THOUGHT')
    expect(raw.at(-1)).not.toContain(signature)
  }
  for (let i = 0; i < 2; i++) await host.requestExternalCharacter(friend, new AbortController().signal, () => {})
  expect(provider.calls).toHaveLength(5)
  const passive = provider.calls.at(-1)!
  expect(passive.body[key]).toHaveLength((provider.calls[3]!.body[key] as unknown[]).length)
  if (protocol === 'google') {
    expect(provider.calls[0]!.body.contents).toHaveLength(2)
    expect(passive.body.contents).toHaveLength(1)
  }
  expect(passive.userText).toContain('听见了4。')
  expect(passive.userText).not.toContain('在吗1？')
  expect(host.creatorInspection({ characterId: friend }).character!.mind.decision?.segments).toBeUndefined()
})
