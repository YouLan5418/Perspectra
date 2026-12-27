import { request } from 'node:http'
import type { Api, Model, ProviderStreams } from '@earendil-works/pi-ai'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { piModel, type ProviderProtocol } from '@perspectra/providers/chat'
import { describe, expect, it } from 'vitest'
import { createChatServer, startFakeProvider } from '../support/fake-provider.ts'

const apis: Record<ProviderProtocol, () => ProviderStreams> = {
  openai: openAICompletionsApi,
  'openai-responses': openAIResponsesApi,
  anthropic: anthropicMessagesApi,
  google: googleGenerativeAIApi,
}

describe('the streaming fake provider', () => {
  it('keeps non-model requests out of both the call log and scenario JSON handlers', async () => {
    let handled = 0
    const legacy = createChatServer((request, response) => {
      handled++
      request.resume()
      response.writeHead(200).end()
    })
    const provider = await startFakeProvider('openai', () => ({ text: 'ok' }))
    try {
      await new Promise<void>(resolve => legacy.listen(0, '127.0.0.1', resolve))
      const { port } = legacy.address() as { port: number }
      for (const url of [provider.endpoint, 'http://127.0.0.1:' + port + '/v1/chat/completions']) {
        expect((await fetch(url)).status).toBe(405)
        expect((await fetch(url, { method: 'POST' })).status).toBe(400)
      }
      expect(handled).toBe(0)
      expect(provider.calls).toEqual([])
    } finally {
      legacy.closeAllConnections()
      await new Promise<void>(resolve => legacy.close(() => resolve()))
      await provider.close()
    }
  })

  it('preserves the exact player text when an HTTP chunk ends inside a UTF-8 character', async () => {
    const server = await startFakeProvider('openai', () => ({ text: 'ok' }))
    try {
      const content = '巡检🌠结束'
      const body = Buffer.from(JSON.stringify({ messages: [{ role: 'user', content }] }))
      const split = body.indexOf('巡') + 1
      await new Promise<void>((resolve, reject) => {
        const client = request(
          server.endpoint,
          { method: 'POST', headers: { 'transfer-encoding': 'chunked' } },
          res => {
            res.once('end', resolve)
            res.once('error', reject)
            res.resume()
          },
        )
        client.once('error', reject)
        client.write(body.subarray(0, split))
        client.end(body.subarray(split))
      })
      expect(server.calls[0]?.userText).toBe(content)
    } finally {
      await server.close()
    }
  })

  for (const protocol of Object.keys(apis) as ProviderProtocol[]) {
    it(`${protocol}: pi-ai reads its tool call and the fake reads the user text`, async () => {
      const server = await startFakeProvider(protocol, () => ({ tool: { decision: 'abstain' } }))
      try {
        const model: Model<Api> = piModel({ protocol, endpoint: new URL(server.endpoint), model: 'fixture' })
        const context = normalizeContext({
          systemPrompt: 'portray one character',
          messages: [{ role: 'user', content: 'hello there', timestamp: 0 }],
          tools: [
            {
              name: 'submit_actions',
              description: 'decide',
              parameters: { type: 'object', properties: { decision: { type: 'string' } } } as never,
            },
          ],
        })
        const message = await apis[protocol]().streamSimple(model, context, { apiKey: 'k', maxRetries: 0 }).result()
        expect(message.stopReason).toBe('toolUse')
        const call = message.content.find(block => block.type === 'toolCall')
        expect(call?.type === 'toolCall' ? call.arguments : undefined).toEqual({ decision: 'abstain' })
        expect(server.calls[0]!.userText).toBe('hello there')
      } finally {
        await server.close()
      }
    })
  }
})
