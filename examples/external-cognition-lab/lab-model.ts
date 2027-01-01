import { createServer } from 'node:http'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import type { RuntimeRoleModels } from '../../apps/host/src/model-connections.ts'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { object, rows, text } from '../../packages/memory-core/src/node/archive.ts'
import { pulse } from './receipt-device.ts'

export const allowedModels = ['opencode-go/deepseek-v4.1-flash', 'google-vertex/gemini-3.8-flash'] as const
export type LiveModel = (typeof allowedModels)[number]
export const liveLabels = [
  'A:after-receipt',
  'A:continued-turn',
  'B:note-report',
  'C:bystander',
  'C:witness',
  'C:reflection',
] as const
function describeResponse(data: Buffer) {
  const payload = data.toString('utf8')
  const packets = payload.startsWith('data:')
    ? payload
        .split(/\r?\n/)
        .filter(row => row.startsWith('data:'))
        .map(row => row.slice(5).trim())
    : [payload]
  let finish: unknown = null,
    visible = 0,
    rationale = 0,
    hasTool = false,
    args = '',
    output = ''
  for (const packet of packets) {
    if (packet === '[DONE]') continue
    try {
      const row = JSON.parse(packet).choices?.[0]
      const part = row?.delta ?? row?.message
      if (row?.finish_reason) finish = row.finish_reason
      if (typeof part?.content === 'string') {
        visible += part.content.length
        output += part.content
      }
      if (typeof part?.reasoning_content === 'string') rationale += part.reasoning_content.length
      for (const call of part?.tool_calls ?? []) {
        hasTool = true
        if (typeof call.function?.arguments === 'string') args += call.function.arguments
      }
    } catch {
      /* do not copy raw upstream content into the report */
    }
  }
  let shape = 'non-json'
  try {
    const proposal = JSON.parse((args || output).trim().replace(/^```json\s*|\s*```$/g, ''))
    if (['publish', 'abstain', 'perform'].includes(proposal?.decision)) shape = proposal.decision
    else if (Array.isArray(proposal?.updates)) shape = 'updates:' + proposal.updates.length
    else if (proposal && typeof proposal === 'object') shape = 'other-json'
  } catch {
    /* status only: no original message */
  }
  return { finish, visible, rationale, hasTool, shape }
}
export class LiveBudget {
  readonly calls: {
    label: string
    result: 'ok' | 'failed'
    ms: number
    response?: ReturnType<typeof describeResponse>
  }[] = []
  readonly #used = new Set<string>()
  readonly #deadline = Date.now() + 240_000
  constructor(
    readonly model: LiveModel,
    readonly focus: readonly string[] = liveLabels,
  ) {
    if (!allowedModels.some(id => id === model))
      throw new TypeError('Only the approved local gateway models can be selected')
    if (!focus.every(label => liveLabels.some(allowed => allowed === label)))
      throw new TypeError('Unlisted sampling node')
  }
  allows(label: string) {
    return this.focus.includes(label)
  }
  async once(label: string, body: Record<string, unknown>) {
    if (!this.allows(label) || this.calls.length >= 8 || this.#used.has(label) || Date.now() >= this.#deadline) return
    if (Buffer.byteLength(JSON.stringify(body)) > 96_000) throw new Error('Synthetic role request exceeds live budget')
    this.#used.add(label)
    const record: LiveBudget['calls'][number] = { label, result: 'failed', ms: 0 },
      before = Date.now()
    this.calls.push(record) // count before fetch, including errors and timeouts
    try {
      const upstream = await fetch('http://127.0.0.1:8025/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, model: this.model, temperature: 0.2, max_tokens: 2048 }),
        signal: AbortSignal.timeout(Math.max(1, Math.min(50_000, this.#deadline - before))),
      })
      const data = Buffer.from(await upstream.arrayBuffer())
      if (!upstream.ok || data.length > 256 * 1024) throw new Error('Local gateway did not provide a bounded result')
      record.result = 'ok'
      record.response = describeResponse(data)
      return { data, type: upstream.headers.get('content-type') ?? 'application/json' }
    } finally {
      record.ms = Date.now() - before
    }
  }
}

// This loopback endpoint sees only the actual wire text. Retain everything outside the
// recall section for the bystander and short-term leak checks, including unfamiliar fields.
function sampleWindow(body: string): WorldJsonObject {
  const memory = /\n回忆\n([\s\S]*?)(?=\n(?:习惯与关注|当前位置|已确认状态|物品|现场|当前候选)\n|$)/u.exec(body)
  const other = memory ? body.slice(0,memory.index)+body.slice(memory.index+memory[0].length) : body
  const choices = /\n当前候选\n((?:\{[^\n]+\}\n?)+)/u.exec(body)?.[1]
  return {
    context:{
      character:{characterId:/^characterId = (.+)$/mu.exec(body)?.[1]??''},
      stimulus:body.split('\n本次刺激\n').at(1)??'',
      history:other,
      memories:memory?.[1]??'',
      affordances:choices?.trim().split('\n').map(line=>JSON.parse(line))??[],
    },
    continuation:body.includes('\n继续处理\n是'),
    canPerform:body.includes('\n可申请行动\n是'),
  }
}

interface ModelFixture {
  decision?: (input: WorldJsonObject) => WorldJsonObject
  reflection?: (input: WorldJsonObject) => WorldJsonObject
  live?: LiveBudget
  selectedLive?: (kind: 'decision' | 'reflection', input: WorldJsonObject) => string | undefined
}
export async function startLabModel(fixture: ModelFixture) {
  const seen: { kind: 'decision' | 'reflection'; input: WorldJsonObject; live?: string }[] = []
  let utilityCalls = 0
  const errors: string[] = []
  const server = createServer((req, res) => {
    res.setHeader('connection', 'close')
    let raw = ''
    req.on('data', chunk => {
      raw += String(chunk)
      if (Buffer.byteLength(raw) > 1024 * 1024) req.destroy()
    })
    req.on('end', () => {
      void (async () => {
        try {
          const wire = JSON.parse(raw) as WorldJsonObject
          const messages = rows(wire.messages)
          const system = text(messages.find(m => m.role === 'system')?.content)
          const user = messages.findLast(m => m.role === 'user')?.content
          const body=Array.isArray(user) ? rows(user).map(part=>text(part.text)).join('') : text(user)
          const input = system.startsWith('Split authorized evidence') ? {} :
            body.startsWith('【角色档案】') ? sampleWindow(body) : object(JSON.parse(body))
          let answer: WorldJsonObject
          if (system.startsWith('Split authorized evidence')) {
            utilityCalls++
            answer = { atoms: [] }
          } else if (system.startsWith('Organize Event Atoms')) {
            utilityCalls++
            answer = {
              groups: [{ episode_id: null, label: '例行设备检查', atom_ids: rows(input.newAtoms).map(a => a.id!) }],
            }
          } else if (system.startsWith('Form revisable SUBJECTIVE')) {
            utilityCalls++
            const atoms = rows(input.atoms).filter(a => text(a.text).includes(pulse))
            answer = {
              observations: atoms.length
                ? [
                    {
                      observation_id: null,
                      text: pulse,
                      supporting_atom_ids: atoms.map(a => a.id!),
                      contradicting_atom_ids: [],
                    },
                  ]
                : [],
            }
          } else {
            const kind = Array.isArray(input.evidence) ? 'reflection' : 'decision'
            const live = fixture.selectedLive?.(kind, input)
            seen.push({ kind, input, ...(live ? { live } : {}) })
            if (live && fixture.live?.allows(live)) {
              const forwarded = await fixture.live.once(live, wire)
              if (forwarded) {
                res.writeHead(200, { 'content-type': forwarded.type })
                res.end(forwarded.data)
                return
              }
              // Do not fabricate a "live" reply with canned dialogue after a retry or a spent budget.
              answer = kind === 'reflection' ? { updates: [] } : { decision: 'abstain' }
            } else {
              answer =
                kind === 'reflection'
                  ? (fixture.reflection?.(input) ?? { updates: [] })
                  : (fixture.decision?.(input) ?? { decision: 'abstain' })
            }
          }
          if (!wire.stream) {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(
              JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
            )
            return
          }
          const emit = (delta: WorldJsonObject, finish_reason: string | null) =>
            'data: ' +
            JSON.stringify({
              id: 'cognition-lab',
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason }],
            }) +
            '\n\n'
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end(
            emit({ role: 'assistant', content: JSON.stringify(answer) }, null) + emit({}, 'stop') + 'data: [DONE]\n\n',
          )
        } catch (error) {
          if (errors.length < 20)
            errors.push(error instanceof Error ? error.name + ': ' + error.message.slice(0, 240) : 'Unknown error')
          if (!res.destroyed && !res.headersSent) {
            res.writeHead(503)
            res.end('public fixture model request unavailable')
          }
        }
      })()
    })
  })
  const port = await listenOnSafePort(server, '127.0.0.1')
  const target = {
    protocol: 'openai' as const,
    endpoint: 'http://127.0.0.1:' + port + '/v1/chat/completions',
    model: 'cognition-lab-stub',
  }
  const models: RuntimeRoleModels = {
    default: { decision: { ...target, toolProtocolMode: 'legacy_single' }, memory: target },
    characters: {},
  }
  let closed: Promise<void> | undefined
  return {
    models,
    seen,
    errors,
    utilityCalls: () => utilityCalls,
    close: () =>
      (closed ??= new Promise<void>(done => {
        server.close(() => done())
        server.closeAllConnections()
      })),
  }
}
