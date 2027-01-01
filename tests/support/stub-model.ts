import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { RuntimeRoleModels } from '../../apps/host/src/model-connections.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'

/** The same shape a model's decision has: {decision:'abstain'}, publish or perform. */
export type StubDecision = WorldJsonObject

/** A local OpenAI-protocol endpoint that answers every character call with a scripted decision; no real model. */
export interface StubModel {
  readonly models: RuntimeRoleModels
  decide: (characterId: string, input: WorldJsonObject) => StubDecision
  close(): Promise<void>
}

/** For a child host, address each scripted character by model ID without changing the HTTP schema. */
export function stubRoleModels({ models }: StubModel, ...actors: string[]): RuntimeRoleModels {
  return {
    ...models,
    characters: Object.fromEntries(
      actors.map(id => [id, { ...models.default, decision: { ...models.default.decision, model: id } }]),
    ),
  }
}

/** One streamed chat completion whose text is the decision JSON. */
function stream(text: string): string {
  const base = { id: 'chatcmpl-lens', object: 'chat.completion.chunk', created: 0, model: 'lens-stub' }
  return (
    [
      { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { ...base, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
    ]
      .map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n')
      .join('') + 'data: [DONE]\n\n'
  )
}

/** HTTP tests inspect the envelope directly. A test that also runs the renderer can supply its local projection. */
export async function startStubModel(resolveInput?: (body: WorldJsonObject) => WorldJsonObject): Promise<StubModel> {
  let decide: StubModel['decide'] = () => ({ decision: 'abstain' })
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let raw = ''
    request.on('data', chunk => {
      raw += String(chunk)
    })
    request.on('end', () => {
      try {
        const body = JSON.parse(raw) as WorldJsonObject
        const input = resolveInput?.(body)
        const character = (input?.context as WorldJsonObject | undefined)?.character as WorldJsonObject | undefined
        const decision = decide(String(character?.characterId ?? body.model ?? ''), input ?? body)
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        response.end(stream(JSON.stringify(decision)))
      } catch (error) {
        response.writeHead(500, { 'content-type': 'text/plain' })
        response.end('lens stub failed: ' + (error instanceof Error ? error.message : String(error)))
      }
    })
  })
  const port = await listenOnSafePort(server)
  const target = {
    protocol: 'openai' as const,
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    model: 'lens-stub',
  }
  return {
    models: { default: { decision: { ...target, toolProtocolMode: 'legacy_single' }, memory: target }, characters: {} },
    get decide() {
      return decide
    },
    set decide(next) {
      decide = next
    },
    close: () =>
      new Promise<void>(done => {
        server.closeAllConnections()
        server.close(() => done())
      }),
  }
}
