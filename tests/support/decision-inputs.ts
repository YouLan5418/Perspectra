import { beforeEach, onTestFinished, vi } from 'vitest'
import { RequestInspector } from '@perspectra/providers/chat'
import type { RenderedRequest } from '../../packages/providers/src/chat/wire.ts'
import { FrozenContext } from '../../packages/providers/src/contexts/frozen.ts'
import { startStubModel } from './stub-model.ts'

/** Observe the renderer in this process, correlate by exact emitted messages, keep real HTTP bodies untouched.
 * A frozen wake can append an exchange to a prior complete window, so search from the newest user message. */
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
          inputs.set(JSON.stringify(preflight[0].messages), structuredClone(selected.rendered.input))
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
    const messages = body.messages as { role: string; content: string }[]
    const appended = inputs.get(JSON.stringify(messages))
    if (appended) return structuredClone(appended)
    const row = messages.findLast(m => m.role === 'user' && inputs.has(m.content))
    if (!row) throw new Error('No matching rendered decision in this HTTP request')
    return structuredClone(inputs.get(row.content)!)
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
    const rows = (body.messages ?? body.contents ?? body.input) as {
      role: string
      content?: string | { text?: string }[]
      parts?: { text?: string }[]
    }[]
    const messages = rows.flatMap(row =>
      typeof row.content === 'string'
        ? [row]
        : (row.parts ?? row.content ?? []).flatMap(part => (part.text ? [{ role: row.role, content: part.text }] : [])),
    )
    const user = messages.findLast(row => row.role === 'user')
    if (
      typeof user?.content === 'string' &&
      /^\s*[[{]/u.test(user.content) &&
      !messages.some(
        row => row.role === 'user' && typeof row.content === 'string' && row.content.startsWith('【角色档案】'),
      )
    )
      return JSON.parse(user.content)
    return resolve({
      body: {
        messages:
          rows === body.messages &&
          rows.some(row => typeof row.content === 'string' && row.content.startsWith('【新增经历】'))
            ? rows
            : messages,
      },
    })
  }
}
