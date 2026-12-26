import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { frontendActionRequest } from '@perspectra/frontend'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { actionReplyOutcome } from '../../packages/frontend/src/request-outcome.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('distinguishes an accepted move followed by a refused private line, both immediately and after reconnect', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'frontend-receipt-'))
  const model = new ScriptedModel()
  try {
    const runtime = await WorldHostRuntime.create({
      packPath: packFixture('prototype-g1'),
      dataDirectory,
      models: model.models,
      composition: assembleRoleplay({ llmTransport: model.provider }),
    })
    try {
      const actions = new FrontendActions(runtime)
      const before = await actions.view()
      const move = before.actions.find(a => a.kind === 'move' && a.target?.id === 'location:back-room')
      const person = 'character:companion'
      expect(move).toBeDefined()
      expect(before.scene?.recipients.some(row => row.id === person)).toBe(true)
      const text = '没能送达的私语'
      const request = frontendActionRequest({
        requestId: 'r:move',
        actionId: 'a:move',
        operation: 'perform',
        payload: { optionId: move!.id, order: 'after', say: { text, scope: 'private', addresseeIds: [person] } },
      })
      const reply = await actions.perform(request)
      expect(reply.scene?.locationName).toBe('后室')
      expect(reply.scene?.recipients.some(row => row.id === person)).toBe(false)
      expect(reply.history.some(row => row.text.includes(text))).toBe(false)
      const result = actions.actionResult(request.actionId)
      expect(result).toMatchObject({ state: 'complete', committed: true })
      if (result.state !== 'complete') throw new Error('expected a completed action')
      const steps = [
        { kind: 'action', status: 'committed' },
        { kind: 'speech', status: 'rejected' },
      ]
      expect.soft(reply).toMatchObject({ actionReceipt: { actionId: request.actionId, committed: true, steps } })
      expect.soft(result).toMatchObject({ steps })
      expect.soft(actionReplyOutcome('perform', reply, undefined, request.actionId).kind).toBe('partial')
      expect.soft(actionReplyOutcome('perform', result.reply, undefined, request.actionId, result).kind).toBe('partial')
    } finally {
      await runtime.close()
    }
  } finally {
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}, 30000)
