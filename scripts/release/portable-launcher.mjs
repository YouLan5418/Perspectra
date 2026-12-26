import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

/** Exercise the installed launcher and wait for teardown before reporting a result. */
export async function withPortableLauncher(runtime, data, env, run) {
  const child = spawn(
    join(runtime, process.platform === 'win32' ? 'node.exe' : 'node'),
    [join(runtime, 'launcher.mjs'), join(data, 'launcher')],
    {
      cwd: runtime,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  let buffer = ''
  const queue = []
  const next = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('IPC deadline')), 60000)
      queue.push(v => {
        clearTimeout(timer)
        resolve(v)
      })
    })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    for (;;) {
      const i = buffer.indexOf('\n')
      if (i < 0) break
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      queue.shift()?.(JSON.parse(line))
    }
  })
  let stderr = ''
  child.stderr.on('data', chunk => (stderr += chunk))
  child.on('error', e => {
    throw e
  })
  child.on('exit', () => {
    while (queue.length) queue.shift()({ ok: false, error: 'Portable bridge exited before reply' })
  })
  const request = async value => {
    const pending = next()
    child.stdin.write(JSON.stringify(value) + '\n')
    const reply = await pending
    if (!reply.ok) throw Error(reply.error)
    return reply.result
  }

  try {
    return await run(request)
  } finally {
    child.stdin.end()
    if (child.exitCode === null && child.signalCode == null) await new Promise(resolve => child.once('exit', resolve))
  }
}

/** The explicit online check uses the configured local gateway. An offline run supplies its own loopback probe. */
export async function openPortableGame(request, sourcePack, offlineEndpoint) {
  const first = await request({ operation: 'snapshot' })
  if (first.packs.length !== 0) throw Error('not a fresh root')
  const connectionId = randomUUID(),
    model = 'gemini-3.7-flash'
  await request({
    operation: 'connection-save',
    connection: {
      id: connectionId,
      name: offlineEndpoint ? '离线检查' : '本地 8046 网关',
      protocol: 'openai',
      endpoint: offlineEndpoint ?? 'http://127.0.0.1:8046/v1/chat/completions',
    },
  })
  await request({ operation: 'load', path: sourcePack })
  const snapshot = await request({ operation: 'snapshot' })
  await request({
    operation: 'create',
    packageId: snapshot.packs[0].id,
    name: '便携验证',
    models: { decision: { connectionId, model } },
  })
  const connection =
    offlineEndpoint !== undefined
      ? { message: 'Skipped: offline verification' }
      : await request({ operation: 'test-model', connectionId, model })
  const started = await request({
    operation: 'start',
    instanceId: (await request({ operation: 'snapshot' })).instances[0].id,
  })
  if (started.core.state !== 'running') throw Error('Core not running')
  const opened = await request({ operation: 'open' }),
    origin = new URL(opened.url).origin

  return { origin, connection }
}
