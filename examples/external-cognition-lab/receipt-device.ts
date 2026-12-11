import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'

export const pulse = 'Receipt lab pulse applied.'
interface DeviceStats {
  pid: number
  appliedCount: number
  queueRequests: number
  jobs: { actionId: string; executions: number; deliveries: string[] }[]
}

/** Run the already-implemented public pulse device; its execution/receipt ledger lives in the child. */
export async function startReceiptDevice() {
  const token = randomBytes(32).toString('hex')
  const child = spawn(process.execPath, [resolve('examples/host-plugins/receipt-lab/program.mjs')], {
    env: { SystemRoot: process.env.SystemRoot, PERSPECTRA_RECEIPT_LAB_PORT: '0', PERSPECTRA_RECEIPT_LAB_TOKEN: token },
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
  })
  const exited = new Promise<void>(done => child.once('close', () => done()))
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  try {
    const ready = await new Promise<{ pid: number; port: number }>((done, reject) => {
      const lines = createInterface({ input: child.stdout })
      const timer = setTimeout(() => fail(new Error('Pulse device startup timed out')), 5000)
      const fail = (error: Error) => {
        clearTimeout(timer)
        lines.close()
        reject(error)
      }
      child.once('error', fail)
      child.once('exit', () => fail(new Error('Pulse device exited before startup')))
      lines.once('line', line => {
        clearTimeout(timer)
        lines.close()
        try {
          const row = JSON.parse(line)
          if (row.pid !== child.pid || !Number.isSafeInteger(row.port) || row.port <= 0)
            throw new Error('Invalid pulse binding')
          done(row)
        } catch (error) {
          reject(error)
        }
      })
    })
    let requestId = 0
    function command<T>(method: 'inspect' | 'settle' | 'replay', actionId?: string) {
      return new Promise<T>((done, reject) => {
        const socket = createConnection({ host: '127.0.0.1', port: ready.port })
        const lines = createInterface({ input: socket })
        const finish = () => {
          lines.close()
          socket.destroy()
        }
        const fail = (error: Error) => {
          finish()
          reject(error)
        }
        const id = ++requestId
        socket.setTimeout(5000, () => fail(new Error('Pulse device timeout')))
        socket.once('error', fail)
        socket.once('end', () => fail(new Error('Pulse device disconnected')))
        socket.once('connect', () =>
          socket.write(
            JSON.stringify({
              token,
              id,
              method,
              actionId,
              ...(method === 'settle' ? { outcome: 'applied', wakeCharacter: false } : {}),
            }) + '\n',
          ),
        )
        lines.once('line', line => {
          finish()
          try {
            const row = JSON.parse(line)
            if (row.id !== id || row.ok !== true) throw new Error('Pulse device rejected the operator command')
            done(row.data)
          } catch (error) {
            reject(error)
          }
        })
      })
    }
    return {
      port: ready.port,
      token,
      close,
      inspect: () => command<DeviceStats>('inspect'),
      settle: (actionId: string) => command('settle', actionId),
      replay: (actionId: string) => command('replay', actionId),
    }
  } catch (error) {
    await close()
    throw error
  }
}
