import { digest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { afterEach, expect } from 'vitest'
import { realpathSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { connectDebug } from '../../apps/host/src/simulation/debug/local-link.ts'
import { packFixture } from '../support/pack-fixture.ts'
import {
  debugSchemas,
  type DebugResult,
  type DebugRequest,
  type DebugParams,
  type DebugResponse,
  type DebugStatus,
  type CaseV1,
} from '@perspectra/sdk/debug'
import { Ajv2020 } from 'ajv/dist/2020.js'

const ajv = new Ajv2020({ strict: false, validateFormats: false, inlineRefs: false })
for (const item of Object.values(debugSchemas)) ajv.addSchema(item)
const valid = ajv.getSchema(debugSchemas.service.$id)!
export const work: string[] = []
afterEach(() => {
  for (const p of work.splice(0)) {
    const snapshots = join(homedir(), '.perspectra-debug', 'snapshots', digest(Buffer.from(realpathSync(p))).slice(7))
    rmSync(snapshots, { recursive: true, force: true, maxRetries: 3 })
    rmSync(p, { recursive: true, force: true, maxRetries: 3 })
  }
})
export function workspace(name = 'investigation') {
  const root = mkdtempSync(join(tmpdir(), 'frame-service-'))
  work.push(root)
  cpSync(packFixture(name), root, { recursive: true })
  return root
}
const protocol = 'perspectra/debug/v1' as const
type Method = DebugRequest['method']
export async function entry(root: string) {
  const server = await startEditorServer(root)
  const url = new URL(server.url)
  async function editor(body: object) {
    const response = await fetch(url.origin + '/api/editor', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-editor-token': url.hash.slice(7) },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    expect(response.status, JSON.stringify(result).slice(0, 350)).toBe(200)
    return result
  }
  let service = ''
  async function request<K extends Method>(
    method: K,
    params: DebugParams<K>,
    client: 'web' | 'agent' = 'web',
    requestId: string = randomUUID(),
  ) {
    const request = { apiVersion: protocol, method, params, requestId }
    const response =
      client === 'web'
        ? await editor({ operation: 'debug', request })
        : await connectDebug(service, JSON.stringify(request))
    expect(valid(response), JSON.stringify(response).slice(-700)).toBe(true)
    return response as DebugResponse
  }
  async function send<K extends Method>(
    method: K,
    params: DebugParams<K>,
    client: 'web' | 'agent' = 'web',
    requestId?: string,
  ): Promise<DebugResult<K>> {
    const response = await request(method, params, client, requestId)
    if (!response.ok) throw new Error(JSON.stringify(response.error))
    return response.result as DebugResult<K>
  }
  async function share() {
    const result = await editor({ operation: 'debug-connect', access: 'edit' })
    service = result.service
    expect(service).toMatch(/^frame-/)
  }
  return { server, editor, request, send, share }
}
export async function example(send: Awaited<ReturnType<typeof entry>>['send']) {
  const { project } = await send('describe', {})
  const ref = { projectId: project!.projectId, caseId: 'letter' }
  const scenario: CaseV1 = {
    schemaVersion: 'perspectra/scenario/v1',
    title: '读信',
    pack: project!.pack,
    start: {},
    unmatched: 'abstain',
    determinism: {
      clock: { mode: 'virtual', epochUtc: '2030-01-01T00:00:00Z', tickMs: 1 },
      seed: '0000000000002026',
      generator: 'splitmix64/v1',
      profile: 'recorded',
    },
    budget: {
      rounds: 20,
      frames: 100,
      decisions: 80,
      toolCalls: 100,
      virtualMs: 60000,
      branches: 3,
      traceBytes: 4000000,
    },
    steps: [
      {
        id: 'search',
        interact: 'investigation:search',
        select: { version: 1 },
        stops: [{ unit: 'frame', ordinal: 1 }, { unit: 'round' }],
        expect: {
          status: { 'character:player.energy': 1 },
          knows: { 'character:cheng': '翻找' },
          evidence: [
            {
              kind: 'state',
              as: 'truth',
              at: 'after',
              ref: { scope: 'character', holderId: 'character:player', key: 'energy' },
              equals: 1,
            },
            {
              kind: 'rule',
              actorId: 'character:player',
              operation: 'investigation:search',
              version: 1,
              count: 1,
              status: 'accepted',
            },
            {
              kind: 'received',
              source: 'authorized',
              actorId: 'character:cheng',
              text: 'clue:letter',
              present: false,
              at: 'after',
            },
          ],
        },
      },
    ],
  }
  return { scenario, ref }
}

export async function answerPending(send: Awaited<ReturnType<typeof entry>>['send'], status: DebugStatus) {
  for (let i = 0; i < 10 && !status.drained; i++) {
    for (const pending of status.pending) {
      const { request } = await send('tools', {
        handle: status.handle,
        actorId: pending.at.actorId,
        pointRef: pending.pointRef,
      })
      status = (
        await send('submit', {
          expected: status.handle,
          proposal: { kind: 'stub', pending, reply: { protocol: request.protocol, abstain: true } },
        })
      ).status
    }
    status = (await send('advance', { expected: status.handle, to: { unit: 'round' } })).status
  }
  expect(status.drained).toBe(true)
  expect(status.state).toBe('settled')
  return status
}
