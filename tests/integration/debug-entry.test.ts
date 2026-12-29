import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { entry, example, workspace } from '../support/debug-entry.ts'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { packFixture } from '../support/pack-fixture.ts'
import { startEditorServer } from '../../apps/host/src/editor/server.ts'
import { debugSchemas } from '@perspectra/sdk/debug'

function run(args: string[], input = '') {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', 'apps/host/src/cli/worldpack.ts', 'debug', ...args],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let stdout = '',
      stderr = ''
    child.stdout.setEncoding('utf8').on('data', data => (stdout += data))
    child.stderr.setEncoding('utf8').on('data', data => (stderr += data))
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0) reject(new Error(stderr || stdout))
      else resolve(stdout.trim().split('\n'))
    })
    child.stdin.end(input)
  })
}
it('serves real protocol schemata and attaches a separate worldpack process to the same web project', async () => {
  const server = await startEditorServer(packFixture('investigation'))
  try {
    const url = new URL(server.url)
    const editor = async (body: object) => {
      const resp = await fetch(url.origin + '/api/editor', {
        method: 'POST',
        headers: { 'x-editor-token': url.hash.slice(7) },
        body: JSON.stringify(body),
      })
      return (await resp.json()) as Record<string, unknown>
    }
    const { service } = await editor({ operation: 'debug-connect', access: 'read' })
    const describe = { method: 'describe', apiVersion: 'perspectra/debug/v1', requestId: randomUUID(), params: {} }
    const first = await editor({ operation: 'debug', request: describe })
    const schema = { ...describe, requestId: 's', method: 'schema', params: { reference: debugSchemas.trace.$id } }
    const request = [describe, schema].map(item => JSON.stringify(item)).join('\n') + '\n'
    const [a, b] = await run(['request', '--service', String(service), '--json'], request)
    expect(JSON.parse(a!)).toEqual(first)
    expect(JSON.parse(b!).result.schema).toEqual(debugSchemas.trace)
    expect(JSON.parse((await run(['schema', 'service']))[0]!)).toEqual(debugSchemas.service)
    expect((await editor({ operation: 'debug-disconnect' })).disconnected).toBe(true)
  } finally {
    await server.close()
  }
}, 60000)

it('rejects rounded numbers in raw debug requests from worldpack and the editor before any case is saved', async () => {
  const root = workspace()
  const { send, server, editor } = await entry(root)
  try {
    const { service } = await editor({ operation: 'debug-connect', access: 'edit' })
    const { scenario, ref } = await example(send)
    const url = new URL(server.url)
    const wire = async (raw: string) => {
      const response = await fetch(url.origin + '/api/editor', {
        method: 'POST',
        headers: { 'x-editor-token': url.hash.slice(7) },
        body: '{"operation":"debug","request":' + raw + '}',
      })
      return response.json()
    }
    scenario.steps[0]!.expect = { evidence: [{ kind: 'frames', count: 1 }] }
    const commands = ['1.0000000000000001', '1e-400', '-0', '9007199254740993'].map((n, i) => {
      const method = i % 2 ? 'case.validate' : 'case.put'
      const options = i % 2 ? { mode: 'syntax' } : { base: null }
      return JSON.stringify({
        apiVersion: 'perspectra/debug/v1',
        method,
        requestId: 'cli-' + i,
        params: { ref, scenario, ...options },
      }).replace('"count":1', '"count":' + n)
    })
    const lines = await run(['request', '--service', String(service), '--json'], commands.join('\n') + '\n')
    expect(lines).toHaveLength(commands.length)
    const failure = {
      ok: false,
      error: { code: 'INVALID_JSON', pointer: '/params/scenario/steps/0/expect/evidence/0/count' },
    }
    for (const [i, command] of commands.entries()) {
      expect.soft(JSON.parse(lines[i]!)).toMatchObject(failure)
      expect.soft(await wire(command)).toMatchObject(failure)
    }
    expect(existsSync(join(root, 'creator-tests', ref.caseId + '.json'))).toBe(false)
    expect((await send('case.put', { ref, base: null, scenario })).scenario).toEqual(scenario)
  } finally {
    await server.close()
  }
}, 60000)
