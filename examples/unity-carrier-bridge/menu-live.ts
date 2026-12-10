import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import type { StubModel } from '../../tests/support/stub-model.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startCarrierObservatory, sealSpeech, companion } from './observatory-demo.ts'

const gateway = 'http://127.0.0.1:8025/v1'
const model = 'opencode-go/deepseek-v4.1-flash'
const budget = 2
const usage = { actualRequests: 0, delivered: 0, scopedChoices: [] as string[][] }
const safeAbstain = [
  { choices: [{ index: 0, delta: { role: 'assistant', content: '{"decision":"abstain"}' }, finish_reason: null }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
]
async function boundedModel(): Promise<StubModel> {
  const data = await fetch(gateway + '/models', { signal: AbortSignal.timeout(4000) }).then(result => {
    if (!result.ok) throw new Error('Local gateway model listing unavailable')
    return result.json() as Promise<{ data: { id: string }[] }>
  })
  if (!data.data.some(row => row.id === model)) throw new Error('The authorized DeepSeek model is not advertised')
  const server = createServer(async (request, response) => {
    const abstain = () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(safeAbstain.map(row => 'data: ' + JSON.stringify(row) + '\n\n').join('') + 'data: [DONE]\n\n')
    }
    try {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
        response.writeHead(404).end()
        return
      }
      const chunks = []
      let bytes = 0
      for await (const item of request) {
        bytes += Buffer.byteLength(item)
        if (bytes > 512 * 1024) throw new Error('Too much fixture context')
        chunks.push(Buffer.from(item))
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const text = input.messages.findLast((message: { role: string }) => message.role === 'user')?.content
      const message = JSON.parse(typeof text === 'string' ? text : text?.map((row: {text?: string}) => row.text ?? '').join('') ?? '{}')
      const context = message.context
      const options = context?.affordances?.flatMap((row: { interactions?: object[] }) => row.interactions ?? []) ?? []
      const offered = options.find((option: { definitionRef?: { id?: string }; bindingId?: string }) =>
        option.definitionRef?.id === 'status:observatory-seal' && option.bindingId?.startsWith('statusctx:'),
      )
      // One public synthetic cue only. All other character/model turns receive the local abstain stub.
      if (context?.character?.characterId !== companion || !message.canPerform ||
        !JSON.stringify(context.stimulus ?? []).includes(sealSpeech) ||
        !offered || usage.actualRequests >= budget) return abstain()
      if (JSON.stringify(input).includes('private-model-fixture')) throw new Error('Unexpected unprojected payload')
      usage.scopedChoices.push(offered.argumentSchema?.properties?.skill?.enum ?? [])
      usage.actualRequests++
      const abort = new AbortController()
      response.once('close', () => abort.abort())
      const outcome = await fetch(gateway + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type':'application/json' },
        body: JSON.stringify({ ...input, model, max_tokens: 512 }),
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(35_000)]),
      })
      if (!outcome.ok || !outcome.body) {
        response.writeHead(502).end('Authorized local model unavailable')
        return
      }
      usage.delivered++
      response.writeHead(200, { 'content-type': outcome.headers.get('content-type') ?? 'text/event-stream' })
      await pipeline(Readable.fromWeb(outcome.body as import('node:stream/web').ReadableStream), response)
    } catch {
      if (!response.headersSent && !response.destroyed) response.writeHead(502).end('Fixture request stopped')
    }
  })
  const port = await listenOnSafePort(server, '127.0.0.1')
  const target = { protocol: 'openai' as const, endpoint: 'http://127.0.0.1:' + port + '/v1/chat/completions', model }
  return {
    models: { default: { decision: target, memory: target }, characters: {} },
    decide: () => ({ decision: 'abstain' }),
    close: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() }),
  }
}

// Opt-in one-off live probe only; automated tests and normal demos never run it.
if (!process.argv.includes('--run-loopback-fixture')) throw new TypeError('Pass --run-loopback-fixture to run the bounded local probe')
const service = await boundedModel()
let lab: Awaited<ReturnType<typeof startCarrierObservatory>> | undefined
try {
  lab = await startCarrierObservatory({ menu: true, model: service, menuTtlMs: 60000 })
  const menu = (characterId: string, skill: string) => ({
    op: 'device-menu', key: 'battle-menu', characterId, revision: 1, value: { skills:[skill], secret:'private-model-fixture' },
  })
  const player = await lab.launch(process.env.PERSPECTRA_CARRIER_UNITY_EXE, [
    { op:'option', inputId:'start', label:'开始 修复雾港航标' },
    { op:'result', inputId:'start', state:'complete', committed:true },
    { op:'wait', path:'activity.active', equals:true },
    menu('character:player','align'),
    { op:'device-menu-ack', admission:'accepted' },
    menu(companion,'seal'),
    { op:'device-menu-ack', admission:'accepted' },
    { op:'option', inputId:'reflector', label:'校准黄铜反光镜', arguments:{skill:'align'} },
    { op:'result', inputId:'reflector', state:'complete', committed:true },
    { op:'device-wait', alignCount:1, sealCount:0, receiptAcks:1 },
    { op:'input', inputId:'guide', kind:'speak', payload:{text:sealSpeech + '。请在你现在能用的技能菜单里选合法技能完成。', scope:'direct', addresseeIds:[companion]} },
    { op:'device-wait', alignCount:1, sealCount:1, receiptAcks:2 },
    { op:'quit' },
  ])
  const exit = await player.exit
  const trace = await readFile(player.trace, 'utf8').catch(() => '')
  const view = await lab.playerView()
  const medal = view.statusBar?.find(row => row.key === 'observatory-medals')?.value
  console.log(JSON.stringify({ model, endpoint:gateway, ...usage, exit, medal, recentSteps: trace.trim().split('\n').slice(-3) }))
  if (exit !== 0 || medal !== 1 || !usage.delivered) process.exitCode = 1
} finally {
  if (lab) await lab.close()
  else await service.close()
}
