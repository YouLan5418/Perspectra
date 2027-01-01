import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import type {
  EnvironmentCreate,
  EnvironmentInput,
  EnvironmentMethod,
  EnvironmentParams,
  EnvironmentPending,
  EnvironmentPrepared,
  EnvironmentReply,
  EnvironmentResult,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentService } from '../../apps/host/src/simulation/environment/service.ts'
import { writeFixture } from './world-source.ts'

export const companion = 'character:companion'
export const cheng = 'character:cheng'

async function policyPack(kind: 'investigation' | 'reflection' | 'tree' | 'activity') {
  const home = mkdtempSync(join(tmpdir(), 'environment-policy-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const root = join(home, 'pack')
  if (kind === 'activity') {
    execFileSync(process.execPath, ['examples/gameplay/build-field-study.mjs', root])
    appendFileSync(
      join(root, 'scripts/activities/field-study.js'),
      "\nactivityScript.simulate = () => ({decision:'publish',segments:[{type:'speech',text:'我来登记。'}]})\n",
    )
  } else {
    writeFixture(root, kind === 'reflection' ? 'prototype-g1' : 'investigation')
  }
  if (kind === 'reflection')
    await editorCommand(root, {
      operation: 'reflection-save',
      base: null,
      config: {
        triggers: [{ kind: 'conversation', actors: [companion], minimumObservations: 2 }],
        maxCallsPerCycle: 1,
      },
    })
  if (kind === 'tree') {
    await editorCommand(root, { operation: 'actor-tree-enable' })
    const { file, config: base } = (await editorCommand(root, { operation: 'actor-tree' })) as {
      file: string
      config: unknown
    }
    const branches = [{ action: { kind: 'operation', definitionId: 'investigation:search', version: 1 } }]
    await editorCommand(root, {
      operation: 'actor-tree-save',
      file,
      base,
      config: { characters: [{ characterId: cheng, branches, fallback: 'abstain' }] },
    })
  }
  return { projectDir: root, home }
}

type Answer = (
  prepared: EnvironmentPrepared,
  pending: EnvironmentPending,
) => EnvironmentReply | Promise<EnvironmentReply>

export async function policyService(kind: Parameters<typeof policyPack>[0]) {
  const service = await EnvironmentService.open(await policyPack(kind))
  onTestFinished(() => service.close())
  let id = 0
  let projectId: string
  function request<M extends EnvironmentMethod>(method: M, params: EnvironmentParams<M>) {
    return service.request(JSON.stringify({ requestId: 'policy-' + ++id, projectId, method, params }))
  }
  async function send<M extends EnvironmentMethod>(
    method: M,
    params: EnvironmentParams<M>,
  ): Promise<EnvironmentResult<M>> {
    const response = await request(method, params)
    if (!response.ok) throw new Error(method + ' ' + JSON.stringify(response.error))
    expect(response.method).toBe(method)
    return response.result as EnvironmentResult<M>
  }
  const description = await send('describe', {})
  projectId = description.projectId
  let createSeq = description.nextCreateSeq
  return async (options: Pick<EnvironmentCreate, 'mind' | 'protocols'> = {}) => {
    let { status } = await send('create', {
      createSeq: createSeq++,
      pack: description.pack,
      start: {},
      ...options,
      determinism: {
        profile: 'recorded',
        generator: 'splitmix64/v1',
        seed: '0000000000000042',
        clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
      },
    })
    const result = () => send('result', { handle: status.handle, limit: 500 })
    return {
      get status() {
        return status
      },
      result,
      observe: (perspective: string, after: 0 | string = 0) =>
        send('observe', { handle: status.handle, perspective, after, limit: 500 }),
      diff: (afterFrame = 0, throughFrame = status.lastFrame) =>
        send('diff', { handle: status.handle, afterFrame, throughFrame, limit: 500 }),
      async reject(pending: EnvironmentPending, reply: EnvironmentReply, code: string) {
        const before = await result()
        const rejected = await request('submit', {
          expected: status.handle,
          proposal: { kind: 'stub', pending, reply },
        })
        expect(rejected).toMatchObject({ ok: false, error: { code } })
        // Preflight may reserve a new revision. Read back the same window before retrying.
        const current = await send('read', { handle: status.handle })
        expect(current.status.pending).toEqual(status.pending)
        expect(current.status.handle.headHash).toBe(status.handle.headHash)
        status = current.status
        expect(await result()).toEqual(before)
      },
      async round(input: EnvironmentInput, answer?: Answer) {
        expect(status.canSubmitPlayer).toBe(true)
        status = (
          await send('submit', {
            expected: status.handle,
            proposal: { kind: 'player', id: status.nextStepId!, input },
          })
        ).status
        for (let i = 0; i < 12; i++) {
          const advanced = await send('advance', {
            expected: status.handle,
            to: { unit: 'round' },
            includePrepared: true,
          })
          status = advanced.status
          if (advanced.stopped !== 'needs-input') {
            expect(advanced.stopped, JSON.stringify(advanced.diagnostics)).toBe('drained')
            expect(status).toMatchObject({ state: 'settled', drained: true, pending: [] })
            return
          }
          expect(status.pending.length).toBeGreaterThan(0)
          expect(advanced.prepared).toHaveLength(status.pending.length)
          for (const pending of status.pending) {
            if (!answer) throw new Error('Unexpected external request ' + JSON.stringify(pending.at))
            const { pointRef, at } = pending
            const prepared = await send('tools', { handle: status.handle, actorId: at.actorId, pointRef })
            expect(prepared.controlMeta).toMatchObject(pending)
            expect(advanced.prepared).toContainEqual(prepared)
            const reply = await answer(prepared, pending)
            status = (await send('submit', { expected: status.handle, proposal: { kind: 'stub', pending, reply } }))
              .status
          }
        }
        throw new Error('Unexpectedly long single round')
      },
    }
  }
}
