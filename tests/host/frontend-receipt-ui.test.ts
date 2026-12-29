import { runInNewContext } from 'node:vm'
import { it, expect, vi } from 'vitest'
import { DEFAULT_SCRIPT } from '@perspectra/frontend'

const action = { kind: 'action', status: 'committed' },
  speech = { kind: 'speech', status: 'committed' }
const refusedSpeech = { kind: 'speech', status: 'rejected' },
  refusedAction = { kind: 'action', status: 'rejected' }
const uncertain = { kind: 'action', status: 'unknown' }
const after = [action, refusedSpeech],
  before = [speech, refusedAction]
const original = { text: '仅仅是草稿', narration: '靠近一点' }
const actionId = 'a:player'
function receipt(steps: unknown[], committed = true) {
  return { actionId, steps, committed }
}
const response = (steps: unknown[], committed = true) => ({ status: 'ready', actionReceipt: receipt(steps, committed) })

/** Run the actual generated request handlers; leave rendering and the transport under test control. */
function stage(order: 'after' | 'before' = 'after') {
  const input = { value: original.text },
    narration = { value: original.narration }
  const request = { method: 'perform', actionId, payload: { optionId: 'move', order, say: original } }
  const api = { request: vi.fn(), getView: vi.fn(async () => ({ status: 'ready' })) }
  const fields: Record<string, unknown> = { input, narration, 'message-text': { value: '' } }
  const ctx = {
    api,
    node: (id: string) => (fields[id] ??= {}),
    requestVersion: 0,
    posting: false,
    pending: request as typeof request | null,
    requestIssue: null as null | { kind: string; checked?: string },
    openingSeen: false,
    openingHalted: false,
    composerExpanded: true,
    checking: false,
    successFeedback: { bind: vi.fn() },
    controls: vi.fn(),
    render: vi.fn(),
    document: { activeElement: null },
    playback: { pending: () => false },
    attached: { option: { id: 'move' } } as { option: { id: string } } | null,
    detach() {
      ctx.attached = null
    },
  }
  const part = (from: string, to: string) =>
    DEFAULT_SCRIPT.slice(DEFAULT_SCRIPT.indexOf(from), DEFAULT_SCRIPT.indexOf(to, DEFAULT_SCRIPT.indexOf(from)))
  const methods = runInNewContext(
    part(' const classifyReply=', ' const successFeedback=') +
      part(' function committedInput(', ' function render(view)') +
      part(' function requestCopy(issue)', ' function reviewRequest()') +
      ';({submit,checkResult,requestCopy,committedInput})',
    ctx,
  )
  return {
    ctx,
    input,
    narration,
    api,
    submit: () => methods.submit(request),
    check: () => methods.checkResult(),
    copy: () => methods.requestCopy(ctx.requestIssue),
    progress: (step: unknown) =>
      methods.committedInput({ inputProgress: { committed: true, actionId }, actionReceipt: step }, request),
  }
}

it('uses the projected status flag for correlated feedback even when an ordinary gift has a status prefix', () => {
  const script = DEFAULT_SCRIPT.slice(
    DEFAULT_SCRIPT.indexOf(' function send(method,'),
    DEFAULT_SCRIPT.indexOf(" node('regenerate-round').onclick="),
  )
  for (const statusOperation of [false, true]) {
    const submit = vi.fn()
    const bindingId = statusOperation ? 'status' : 'gameplay'
    const option = {
      kind: 'interact',
      action: { parameters: { definitionRef: { id: 'status:give-note', version: 1 }, bindingId } },
      ...(statusOperation ? { statusOperation: true } : {}),
    }
    runInNewContext(script + ';send("perform",{optionId:"gift"})', {
      posting: false,
      pending: null,
      connected: true,
      playback: { pending: () => false },
      latest: { status: 'ready' },
      sceneArtLoading: false,
      liveOption: () => option,
      successFeedback: { clear: vi.fn() },
      node: () => ({ hidden: true }),
      drawer: vi.fn(),
      api: { newActionId: () => actionId },
      isMessage: () => false,
      battleReading: null,
      submit,
    })
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({ statusOperation }))
  }
})
it('honors completed steps even when legacy feedback reports the opposite', async () => {
  const s = stage()
  s.api.request.mockResolvedValueOnce({
    ...response([action, speech]),
    feedback: { message: '玩家动作未成功：旧提示。请以转录和当前场景为准。' },
  })
  await s.submit()
  expect(s.ctx.requestIssue).toBeNull()
  expect(s.ctx.pending).toBeNull()
  expect(s.input.value).toBe('')
  expect(s.ctx.attached).toBeNull()
})
it('detaches the committed move but preserves the refused whisper and narration', async () => {
  const s = stage()
  s.api.request.mockResolvedValueOnce(response(after))
  await s.submit()
  expect(s.ctx.requestIssue?.kind).toBe('partial')
  expect(s.ctx.pending).toBeNull()
  expect(s.copy()[0]).toContain('部分')
  expect(s.ctx.attached).toBeNull()
  expect(s.input.value).toBe(original.text)
  expect(s.narration.value).toBe(original.narration)
  expect(s.ctx.successFeedback.bind).not.toHaveBeenCalled()
})
it('retires only the submitted line when the second step fails', async () => {
  const s = stage('before')
  s.api.request.mockRejectedValueOnce({ actionReceipt: receipt(before), retryable: false })
  await s.submit()
  expect(s.ctx.requestIssue?.kind).toBe('partial')
  expect(s.ctx.pending).toBeNull()
  expect(s.input.value).toBe('')
  expect(s.narration.value).toBe('')
  expect(s.ctx.attached).toBeNull()
})
it('does not treat partial or mismatched SSE progress as a completed request', () => {
  const s = stage()
  expect(s.progress(receipt([action, speech]))).toBe(true)
  expect(s.progress(receipt(after))).toBe(false)
  expect(s.progress(receipt([speech, uncertain]))).toBe(false)
  expect(s.progress({ ...receipt([action, speech]), actionId: 'wrong' })).toBe(false)
})
it('keeps a rejected operation and its unattempted line distinct from success', async () => {
  const s = stage()
  s.api.request.mockResolvedValueOnce(response([refusedAction, { kind: 'speech', status: 'not_attempted' }], false))
  await s.submit()
  expect(s.ctx.requestIssue?.kind).toBe('rejected')
  expect(s.input.value).toBe(original.text)
  expect(s.ctx.pending).toBeNull()
})
it('reads top-level steps on result lookup and ignores unrelated ready views', async () => {
  const s = stage()
  s.api.request
    .mockRejectedValueOnce(new Error('lost'))
    .mockResolvedValueOnce({
      state: 'pending',
      committed: true,
      steps: [action, { kind: 'speech', status: 'unknown' }],
    })
    .mockResolvedValueOnce({ state: 'complete', reply: { status: 'ready' }, committed: true, steps: after })
  await s.submit()
  await s.check()
  expect(s.ctx.requestIssue?.checked).toBe('pending')
  expect(s.input.value).toBe(original.text)
  await s.check()
  expect(s.ctx.requestIssue?.kind).toBe('partial')
  expect(s.input.value).toBe(original.text)
  expect(s.ctx.attached).toBeNull()
  expect(s.api.request.mock.calls.map(([method]) => method)).toEqual(['perform', 'actionResult', 'actionResult'])
})
it('keeps an uncertain second step unresolved and never repeats a confirmed line', async () => {
  const s = stage('before')
  s.api.request
    .mockRejectedValueOnce({ actionReceipt: receipt([speech, uncertain]), retryable: false })
    .mockResolvedValueOnce({
      state: 'failed',
      committed: true,
      steps: [speech, uncertain],
      failure: { retryable: false },
    })
  await s.submit()
  expect(s.ctx.requestIssue?.kind).toBe('unknown')
  expect(s.input.value).toBe('')
  expect(s.ctx.attached).toBeNull()
  await s.check()
  expect(s.ctx.requestIssue?.kind).toBe('unknown')
  expect(s.ctx.pending).not.toBeNull()
  expect(s.api.request.mock.calls.map(([method]) => method)).toEqual(['perform', 'actionResult'])
})
it('does not clear a draft on an unrelated receipt', async () => {
  const s = stage()
  s.api.request.mockResolvedValueOnce({
    status: 'ready',
    actionReceipt: { ...receipt([action, speech]), actionId: 'other' },
  })
  await s.submit()
  expect(s.ctx.requestIssue?.kind).toBe('unknown')
  expect(s.input.value).toBe(original.text)
})
it('honors a durable commit despite an error after the commit', async () => {
  const s = stage()
  s.api.request.mockRejectedValueOnce({ actionReceipt: receipt([action, speech]), retryable: false })
  await s.submit()
  expect(s.ctx.pending).toBeNull()
  expect(s.input.value).toBe('')
  expect(s.ctx.requestIssue?.kind).toBe('confirmed')
})
