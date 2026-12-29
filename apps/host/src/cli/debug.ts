import { once } from 'node:events'
import { createInterface } from 'node:readline'
import type { HostPluginSettings } from '../host-plugin-settings.ts'
import { CaseTextError } from '../simulation/debug/case-text.ts'
import { connectDebug } from '../simulation/debug/local-link.ts'
import {
  DebugFault,
  decodeDebugWire,
  inspectRequest,
  rejectedCommand,
  publicSchemas,
} from '../simulation/debug/validate.ts'

const usage = [
  'worldpack debug schema [scenario|service|trace|URN]',
  'worldpack debug serve --service NAME --project DIR [--access read|operate|edit] [--editor] [--plugins SETTINGS]',
  'worldpack debug request --service NAME --json',
]
async function write(value: unknown) {
  if (!process.stdout.write(JSON.stringify(value) + '\n')) await once(process.stdout, 'drain')
}

async function request(name: string, line: string) {
  try {
    // Validate before looking up the local link. Never coerce repeated object keys.
    inspectRequest(decodeDebugWire(line))
    return await connectDebug(name, line)
  } catch (error) {
    if (!(error instanceof DebugFault || error instanceof CaseTextError)) throw error
    return rejectedCommand(error)
  }
}
export async function runDebugCli(args: string[], settings: readonly HostPluginSettings[]) {
  const [command, flag, name] = args
  if (command === '--help' || !command) return write({ command: 'debug.help', usage })
  if (command === 'schema' && args.length <= 2) {
    if (!flag) return write({ schemas: [...publicSchemas.keys()] })
    const doc = publicSchemas.get(
      flag.startsWith('urn:') ? flag : 'urn:perspectra:' + (flag === 'service' ? 'debug' : flag) + ':v1',
    )
    if (!doc) throw new TypeError('未知调试协议，请先运行 worldpack debug schema。')
    return write(doc)
  }
  if (command === 'request' && flag === '--service' && name && args[3] === '--json' && args.length === 4) {
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) if (line.trim()) await write(await request(name, line))
    return
  }
  if (command === 'serve' && flag === '--service' && name && args[3] === '--project' && args[4]) {
    const extra = args.slice(5)
    const editor = extra.at(-1) === '--editor'
    if (editor) extra.pop()
    const access = extra.length === 2 && extra[0] === '--access' ? extra[1] : extra.length ? undefined : 'operate'
    if (access !== 'read' && access !== 'operate' && access !== 'edit') throw new TypeError(usage[1])
    const { readProject } = await import('../editor/project.ts')
    const { startEditorServer } = await import('../editor/server.ts')
    readProject(args[4])
    const server = await startEditorServer(args[4], {
      debugService: { name, access },
      installedPlugins: () => settings,
    })
    try {
      await write({ command: 'debug.serve', service: name, access, ...(editor ? { url: server.url } : {}) })
      await new Promise<void>(done => {
        const timer = setInterval(() => {
          if (Date.now() - server.lastActivity() > 3600000) stop()
        }, 60000)
        function stop() {
          clearInterval(timer)
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
          done()
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
    } finally {
      await server.close()
    }
    return
  }
  throw new TypeError(usage.join('\n'))
}
