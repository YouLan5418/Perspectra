import { once } from 'node:events'
import { connectEnvironment } from '../simulation/environment/local-link.ts'
import { EnvironmentFault, MAX_REQUEST_BYTES } from '../simulation/environment/protocol.ts'

const usage = [
  'worldpack env serve --project DIR --service NAME [--plugins SETTINGS]',
  'worldpack env request --service NAME --json',
]

async function write(value: unknown) {
  if (!process.stdout.write(JSON.stringify(value) + '\n')) await once(process.stdout, 'drain')
}

// Keep the original bytes (including invalid UTF-8) for the service's single decoder.
// Once a line overflows, discard through LF without buffering the rest of that line.
async function forward(service: string) {
  const parts: Buffer[] = []
  let length = 0
  async function flush(terminated: boolean) {
    let line = Buffer.concat(parts)
    if (terminated && line.at(-1) === 13) line = line.subarray(0, -1)
    const overflow = length > MAX_REQUEST_BYTES + 1 || line.length > MAX_REQUEST_BYTES
    parts.length = 0
    length = 0
    if (overflow || line.includes(13)) {
      const fault = overflow
        ? new EnvironmentFault('schema', 'REQUEST_TOO_LARGE', '', '环境请求不能超过 8 MiB。')
        : new EnvironmentFault('schema', 'INVALID_LINE', '', '每条环境请求必须独占一行。')
      await write({ requestId: 'invalid', method: 'describe', ok: false, error: fault.diagnostic })
    } else if (line.length) await write(await connectEnvironment(service, line))
  }
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    let offset = 0
    while (offset < chunk.length) {
      const end = chunk.indexOf(10, offset)
      const part = chunk.subarray(offset, end < 0 ? chunk.length : end)
      length += part.length
      if (length <= MAX_REQUEST_BYTES + 1) parts.push(part)
      if (end < 0) break
      await flush(true)
      offset = end + 1
    }
  }
  if (length) await flush(false)
}

async function serve(projectDir: string, service: string, settingsFile?: string) {
  const { startEnvironmentServer } = await import('../simulation/environment/server.ts')
  const stopped = Promise.withResolvers<void>()
  const stop = () => stopped.resolve()
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals) process.on(signal, stop)
  try {
    const server = await startEnvironmentServer({ projectDir, service, ...(settingsFile ? { settingsFile } : {}) })
    try {
      await write({ command: 'env.serve', service, port: server.port, linkFile: server.file })
      await stopped.promise
    } finally {
      await server.close()
    }
  } finally {
    for (const signal of signals) process.off(signal, stop)
  }
}

export async function runEnvironmentCli(args: string[]) {
  const [command, first, value, second, other, plugins, settingsFile] = args
  if (!args.length || (command === '--help' && args.length === 1)) return write({ command: 'env.help', usage })
  if (command === 'request' && first === '--service' && value && second === '--json' && args.length === 4)
    return forward(value)
  if (
    command === 'serve' &&
    value &&
    other &&
    (args.length === 5 || (args.length === 7 && plugins === '--plugins' && settingsFile)) &&
    !args.slice(0, 5).includes('--plugins')
  ) {
    if (first === '--project' && second === '--service') return serve(value, other, settingsFile)
    if (first === '--service' && second === '--project') return serve(other, value, settingsFile)
  }
  throw new TypeError(usage.join('\n'))
}
