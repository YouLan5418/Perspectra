import { packFixture } from '../support/pack-fixture.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { brandId, worldAddressKey } from '@perspectra/sdk/contracts'
import { readExternalActionSummary } from '@perspectra/core/store'
import { EXTERNAL_ACTION_SCHEMA } from '../../packages/core/src/store/external-action-ledger.ts'
import { startExternalDiagnostics } from '../../apps/host/src/runtime/external-diagnostics.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { backendBundleOptions } from '../../scripts/build/backend-bundle-options.ts'
import { setupLab, labPluginSecret } from '../../examples/mcp-capability-lab/setup.ts'
import { diagnosticsPath } from '../../examples/mcp-capability-lab/lab.ts'
import { startStubModel } from '../support/stub-model.ts'

type Ready = { type: 'ready'; port: number; token: string; externalDiagnostics?: { port: number; instanceId: string } }
const source = resolve('apps/host/src/runtime/web-entry.ts')

function waitReady(host: ChildProcess): Promise<Ready> {
  return new Promise((resolve, reject) => {
    let logs = ''
    host.stderr?.on('data', chunk => {
      logs = (logs + String(chunk)).slice(-2000)
    })
    const timer = setTimeout(() => reject(new Error('Host did not start: ' + logs)), 35_000)
    host.on('message', message => {
      const row = message as Ready | { type: 'startup-error'; message: string }
      if (row.type === 'ready') {
        clearTimeout(timer)
        resolve(row)
      }
      if (row.type === 'startup-error') {
        clearTimeout(timer)
        reject(new Error(row.message))
      }
    })
    host.once('exit', () => {
      clearTimeout(timer)
      reject(new Error('Host exited: ' + logs))
    })
    host.once('error', error => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

it('keeps diagnostics and MCP opt-in at official entry; runs with separate standalone plugin through bundled backend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operator-external-'))
  const paths = await setupLab(root, { template: packFixture('plugin-capabilities-demo') })
  const model = await startStubModel()
  const opToken = randomBytes(32).toString('hex')
  const carrierToken = randomBytes(32).toString('hex')
  const actorToken = randomBytes(32).toString('hex')
  const secret = labPluginSecret()
  const children: ChildProcess[] = []
  const shut = async (child: ChildProcess) => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.send({ type: 'shutdown' })
    const deadline = setTimeout(() => child.kill(), 6000)
    try {
      await exited
    } finally {
      clearTimeout(deadline)
    }
  }
  async function launch(withMcp: boolean, entry?: string) {
    const child = spawn(
      process.execPath,
      [
        ...(entry ? [entry] : ['--import', 'tsx', source]),
        '--memory-none',
        '--pack',
        paths.packPath,
        '--data-dir',
        paths.dataDirectory,
      ],
      {
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
        windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot,
          PATH: process.env.PATH,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          USERPROFILE: process.env.USERPROFILE,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          PERSPECTRA_MODEL_PROTOCOL: 'openai',
          PERSPECTRA_MODEL_ENDPOINT: model.models.default.decision.endpoint,
          PERSPECTRA_MODEL: model.models.default.decision.model,
          PERSPECTRA_HOST_PLUGINS: JSON.stringify(withMcp ? paths.plugins : paths.plugins.slice(0, 1)),
          ...(withMcp
            ? {
                PERSPECTRA_PLUGIN_SECRETS: JSON.stringify({ 'mcp-bridge': { mcpToken: secret } }),
                PERSPECTRA_EXTERNAL_DIAGNOSTICS_TOKEN: opToken,
                PERSPECTRA_CARRIER_TOKEN: carrierToken,
                PERSPECTRA_CARRIER_SCOPE: JSON.stringify({ permissions: ['view'] }),
                PERSPECTRA_EXTERNAL_TOKEN: actorToken,
                PERSPECTRA_EXTERNAL_SCOPE: JSON.stringify({
                  characterIds: ['character:companion'],
                  operations: ['capabilities'],
                }),
              }
            : {}),
        },
      },
    )
    children.push(child)
    return { child, ready: await waitReady(child) }
  }
  try {
    const normal = await launch(false)
    expect(normal.ready.externalDiagnostics).toBeUndefined()
    const normalBase = 'http://127.0.0.1:' + normal.ready.port
    const normalView = await (
      await fetch(normalBase + '/frontend-api/v1/view', { headers: { 'x-playtest-token': normal.ready.token } })
    ).json()
    expect(JSON.stringify(normalView)).toContain('请求设备确认')
    expect(JSON.stringify(normalView)).not.toContain('查阅测试笔记')
    await shut(normal.child)

    const bundled = join(root, 'backend.mjs')
    const output = await build({ entryPoints: [source], outfile: bundled, ...backendBundleOptions, write: false })
    await writeFile(bundled, output.outputFiles![0]!.contents)
    await cp('packages/frontend/assets', join(root, 'frontend-assets'), { recursive: true })
    const { ready } = await launch(true, bundled)
    const base = 'http://127.0.0.1:' + ready.port
    const get = (path: string) => fetch(base + path, { headers: { 'x-playtest-token': ready.token } })
    const { actions } = await (await get('/frontend-api/v1/view')).json()
    const option = actions.find((row: { label: string }) => row.label === '查阅测试笔记')
    expect(option).toBeTruthy()
    const result = await fetch(base + '/frontend-api/v1/action', {
      method: 'POST',
      headers: { 'x-playtest-token': ready.token, 'content-type': 'application/json' },
      body: JSON.stringify({
        operation: 'perform',
        actionId: 'read:official',
        requestId: 'request:read',
        payload: { optionId: option.id },
      }),
    })
    expect(result.status).toBe(200)
    expect(await (await get('/frontend-api/v1/view')).text()).toContain('夜班表已更新。')
    expect((await get(diagnosticsPath)).status).toBe(404)
    const grant = ready.externalDiagnostics!
    const inspection = (token: string) =>
      fetch('http://127.0.0.1:' + grant.port + diagnosticsPath, {
        headers: { authorization: 'Bearer ' + token, 'x-perspectra-instance': grant.instanceId },
      })
    for (const token of [ready.token, carrierToken, actorToken]) expect((await inspection(token)).status).toBe(401)
    const response = await inspection(opToken)
    expect(response.status).toBe(200)
    const raw = await response.text()
    expect(raw).not.toContain(secret)
    expect(JSON.parse(raw).bound).toContainEqual(expect.objectContaining({ id: 'mcp-notes', availability: 'online' }))
    expect(await (await get('/api/creator-debug')).text()).not.toContain('externalDiagnostics')
  } finally {
    for (const child of children) await shut(child)
    await model.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
}, 90_000)

it('retires a real Host diagnostic grant when the selected run generation changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'operator-selection-'))
  const model = await startStubModel()
  const token = randomBytes(32).toString('hex')
  const runtime = await WorldHostRuntime.create({
    models: model.models,
    packPath: packFixture('prototype-g1'),
    dataDirectory: root,
    storyNodes: true,
  })
  const diagnostics = await startExternalDiagnostics(
    token,
    runtime.externalDiagnosticsControl(() => []),
  )
  const read = () =>
    fetch('http://127.0.0.1:' + diagnostics.port + diagnosticsPath, {
      headers: { authorization: 'Bearer ' + token, 'x-perspectra-instance': diagnostics.instanceId },
    })
  try {
    expect((await read()).status).toBe(200)
    const before = runtime.worldVersion
    const first = await runtime.submit('用于测试换候选的公开对白。')
    expect(first.tailRound?.canRegenerate).toBe(true)
    await runtime.regenerate(first.tailRound!.id!, 'operator-check-generation')
    expect(runtime.worldVersion).not.toBe(before)
    expect((await read()).status).toBe(410)
  } finally {
    await diagnostics.close()
    await runtime.close()
    await model.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
}, 30_000)

it('limits a scoped diagnostic SQL read to 50 rows and returns enum outcomes, never raw payloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'external-ledger-summary-'))
  const path = join(root, 'summary.sqlite')
  const address = {
    tenantId: brandId('tenant:test', 'TenantId'),
    worldId: brandId('world:test', 'WorldId'),
    branchId: brandId('branch:test', 'BranchId'),
  }
  const other = { ...address, branchId: brandId('branch:other', 'BranchId') }
  const own = worldAddressKey(address),
    foreign = worldAddressKey(other)
  try {
    const sql = new DatabaseSync(path)
    try {
      sql.exec('CREATE TABLE branches(address_key TEXT PRIMARY KEY)')
      sql.exec(EXTERNAL_ACTION_SCHEMA)
      sql.prepare('INSERT INTO branches(address_key) VALUES (?), (?)').run(own, foreign)
      const insert =
        sql.prepare(`INSERT INTO external_action_intents(address_key,action_id,capability,version,method,actor_id,
        operation,arguments_hash,base_seq,deadline_ms,async_receipt,dispatch,terminal_json,terminal_source,settlement,error_code)
        VALUES (?,?,'device','0.1','write','private-role','operation','raw-hash',0,0,0,?,?,?,?,?)`)
      for (let i = 0; i < 54; i++)
        insert.run(
          own,
          'row-' + i,
          'terminal',
          JSON.stringify({ outcome: 'applied', data: 'raw-private' }),
          'invoke',
          'settled',
          null,
        )
      insert.run(own, 'pending', 'intent', null, null, 'none', null)
      insert.run(own, 'expired', 'queued', null, null, 'none', null)
      insert.run(
        own,
        'inline',
        'terminal',
        JSON.stringify({ outcome: 'applied', text: 'private-inline' }),
        'invoke',
        'pending',
        'EXTERNAL_UNRECOGNIZED_DATA',
      )
      insert.run(foreign, 'foreign', 'intent', null, null, 'none', null)
    } finally {
      sql.close()
    }
    const summary = readExternalActionSummary(path, address)
    expect(summary.recent).toHaveLength(50)
    expect(summary.recent[0]).toMatchObject({
      actionId: 'inline',
      outcome: 'applied',
      errorCode: 'EXTERNAL_SETTLEMENT_FAILED',
    })
    expect(summary.recent[1]).toMatchObject({ actionId: 'expired', expired: true, outcome: null })
    expect(summary.quarantine.map(item => item.reason)).toEqual(['deadline-expired', 'inline-pending', 'intent'])
    expect(JSON.stringify(summary)).not.toMatch(/raw-private|private-inline|private-role|raw-hash|foreign/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
})
