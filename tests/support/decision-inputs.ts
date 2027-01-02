import { beforeEach, onTestFinished, vi } from 'vitest'
import { RequestInspector } from '@perspectra/providers/chat'
import type { RenderedRequest } from '../../packages/providers/src/chat/wire.ts'
import { FrozenContext } from '../../packages/providers/src/contexts/frozen.ts'
import { startStubModel } from './stub-model.ts'

function userTexts(body: Record<string, unknown>) {
  const rows = (body.messages ?? body.contents ?? body.input) as {
    role?: string
    content?: string | { text?: string }[]
    parts?: { text?: string }[]
  }[]
  return rows.flatMap(row => {
    if (row.role !== 'user') return []
    if (typeof row.content === 'string') return [row.content]
    return (row.parts ?? row.content ?? []).flatMap(part => (part.text ? [part.text] : []))
  })
}

/** Correlate the full sequence of user texts across SDK wrappers. The opening
 * context alone identifies an older wake when the wire contains a replay. */
export function captureDecisionInputs() {
  const inputs = new Map<string, RenderedRequest['input']>()
  const prepare = FrozenContext.prototype.prepare
  const frozen = vi.spyOn(FrozenContext.prototype, 'prepare').mockImplementation(function (
    this: FrozenContext,
    ...args
  ) {
    const plan = prepare.apply(this, args)
    return {
      ...plan,
      preflight(...preflight) {
        const selected = plan.preflight(...preflight)
        if (selected.segments.wireAppended)
          inputs.set(JSON.stringify(userTexts(preflight[0])), structuredClone(selected.rendered.input))
        return selected
      },
    }
  })
  onTestFinished(() => frozen.mockRestore())
  const begin = RequestInspector.prototype.begin
  const spy = vi.spyOn(RequestInspector.prototype, 'begin').mockImplementation(function (
    this: RequestInspector,
    ...args
  ) {
    const [, info, messages] = args
    if (info?.rendered?.input && messages) {
      const message = messages[info.sources.findIndex(source => source.source === 'context')]
      if (message) inputs.set(message.content, structuredClone(info.rendered.input))
    }
    return begin.apply(this, args)
  })
  onTestFinished(() => spy.mockRestore())
  return (body: Record<string, unknown>) => {
    const texts = userTexts(body)
    const key = texts.at(-1)?.startsWith('【新增经历】')
      ? JSON.stringify(texts)
      : texts.findLast(text => inputs.has(text))
    const split = texts.findIndex(text => text.startsWith('【角色档案】'))
    const input = key ? inputs.get(key) : split >= 0 && inputs.get(texts[split]! + texts[split + 1])
    if (!input) throw new Error('No matching rendered decision in this HTTP request')
    return structuredClone(input)
  }
}

export function useDecisionInputs() {
  let read: ReturnType<typeof captureDecisionInputs>
  beforeEach(() => {
    read = captureDecisionInputs()
  })
  return (call: { body: Record<string, unknown> }) => read(call.body)
}

export function startDecisionStub() {
  return startStubModel(captureDecisionInputs())
}

/** Test servers can receive both readable role windows and separate JSON reflection/utility requests. */
export function useModelInput() {
  const resolve = useDecisionInputs()
  return (body: Record<string, unknown>): Record<string, any> => {
    const texts = userTexts(body)
    const user = texts.at(-1)
    if (user && /^\s*[[{]/u.test(user) && !texts.some(text => text.startsWith('【角色档案】'))) return JSON.parse(user)
    return resolve({ body })
  }
}
