import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished } from 'vitest'
import type {
  EnvironmentCreate,
  EnvironmentHandle,
  EnvironmentInput,
  EnvironmentMethod,
  EnvironmentParams,
  EnvironmentReply,
  EnvironmentResponse,
  EnvironmentResult,
  EnvironmentStatus,
} from '../../apps/host/src/simulation/environment/protocol.ts'
import { EnvironmentService } from '../../apps/host/src/simulation/environment/service.ts'
import { writeFixture } from './world-source.ts'

const determinism = {
  profile: 'recorded',
  generator: 'splitmix64/v1',
  seed: '0000000000000042',
  clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
} as const
export const round = { unit: 'round' } as const
export const alone = { scenes: { 'character:cheng': 'scene:bedroom' } }
export const abstain = { mode: 'structured', protocol: 'native_multi', abstain: true } as const
export const target = ({ instance, generation }: EnvironmentHandle) => ({ instance, generation })

export function player(status: EnvironmentStatus, input: EnvironmentInput): EnvironmentParams<'submit'> {
  if (!status.nextStepId || !status.canSubmitPlayer) throw new Error('No player turn in ' + status.state)
  return { expected: status.handle, proposal: { kind: 'player', id: status.nextStepId, input } }
}

export async function environment(fixture = 'investigation') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'env-lifecycle-')))
  const projectDir = join(home, 'pack')
  onTestFinished(() => rmSync(home, { force: true, recursive: true, maxRetries: 5 }))
  writeFixture(projectDir, fixture)
  const server = await EnvironmentService.open({ projectDir, home })
  onTestFinished(() => server.close())
  let serial = 0
  let projectId: string | undefined
  async function request<M extends EnvironmentMethod>(
    method: M,
    params: EnvironmentParams<M>,
    requestId = 'req-' + ++serial,
  ): Promise<EnvironmentResponse> {
    const response = await server.request({ requestId, method, params, ...(projectId && { projectId }) })
    if (response.requestId !== requestId || response.method !== method)
      throw new Error('Mismatched response to ' + method + ' ' + requestId)
    return response
  }
  async function send<M extends EnvironmentMethod>(
    method: M,
    params: EnvironmentParams<M>,
    requestId?: string,
  ): Promise<EnvironmentResult<M>> {
    const response = await request(method, params, requestId)
    if (!response.ok) throw new Error(method + ' ' + JSON.stringify(response.error))
    return response.result as EnvironmentResult<M>
  }
  const description = await send('describe', {})
  projectId = description.projectId
  const create = (
    createSeq = description.nextCreateSeq,
    start: EnvironmentCreate['start'] = {},
  ): EnvironmentCreate => ({
    createSeq,
    pack: description.pack,
    start,
    determinism,
  })
  async function play(from: EnvironmentStatus, text: string, reply: EnvironmentReply = abstain) {
    let { status } = await send('submit', player(from, { say: text }))
    for (let turn = 0; turn < 10; turn++) {
      const advanced = await send('advance', { expected: status.handle, to: round })
      status = advanced.status
      if (advanced.stopped !== 'needs-input') {
        expect(advanced, JSON.stringify(advanced.diagnostics)).toMatchObject({
          goalReached: true,
          stopped: 'drained',
          status: { state: 'settled', drained: true, canSubmitPlayer: true, pending: [] },
        })
        return status
      }
      for (const pending of status.pending) {
        const proposal = { kind: 'stub', pending, reply } as const
        status = (await send('submit', { expected: status.handle, proposal })).status
      }
    }
    throw new Error('Unexpectedly many decisions for a single greeting')
  }
  return { server, request, send, description, create, play }
}
