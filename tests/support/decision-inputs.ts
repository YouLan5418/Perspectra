import { beforeEach, onTestFinished, vi } from 'vitest'
import { RequestInspector } from '@perspectra/providers/chat'
import type { RenderedRequest } from '../../packages/providers/src/chat/wire.ts'
import { FrozenContext } from '../../packages/providers/src/contexts/frozen.ts'
import { startStubModel } from './stub-model.ts'

/** Observe the renderer in this process, correlate by exact emitted messages, keep real HTTP bodies untouched.
 * A frozen wake can append a delta to a prior complete window, so search from the newest user message. */
export function captureDecisionInputs() {
  const inputs = new Map<string, RenderedRequest['input']>()
  const render = FrozenContext.prototype.render
  const frozen = vi.spyOn(FrozenContext.prototype, 'render').mockImplementation(function (
    this: FrozenContext,
    ...args
  ) {
    const window = render.apply(this, args)
    if (window.segments.wireAppended)
      inputs.set(JSON.stringify(args[0].messages), structuredClone(window.rendered.input))
    return window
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
