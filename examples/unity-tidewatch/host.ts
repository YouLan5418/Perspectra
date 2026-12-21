import { createServer, type Socket } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as nextFrame } from 'node:timers/promises'
import { WorldStore } from '@perspectra/core/store'
import { Minds } from './mind.ts'
import { Island, type Command } from './simulation.ts'
import { HarborWorld } from './world.ts'

async function play(socket: Socket, game: Island, input: Command[]) {
  await game.start()
  const send = (data: unknown) => socket.write(JSON.stringify(data) + '\n')
  send(game.layout())
  send(game.frame())
  let last = performance.now(),
    debt = 0
  while (!socket.destroyed) {
    const now = performance.now()
    debt = Math.min(300, debt + (now - last) * game.speed)
    last = now
    await WorldStore.withEventReadCache(async () => {
      for (const command of input.splice(0)) {
        await game.input(command)
        if (socket.destroyed) return
      }
      if (!game.speed) debt = 0
      while (debt >= 50 && !socket.destroyed) {
        await game.advance()
        debt -= 50
      }
    })
    if (!socket.destroyed && socket.writableLength < 65536) send(game.frame())
    // Keep input responsive even on a slow checkpoint, without busy polling.
    await nextFrame(Math.max(1, 33 - (performance.now() - now)))
  }
}

async function serve(game: Island, secret: string) {
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  let paired = false
  const server = createServer(socket => {
    socket.setNoDelay(true)
    socket.setEncoding('utf8')
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let buffer = '',
      accepted = false
    const commands: Command[] = []
    socket.on('data', chunk => {
      buffer += chunk
      if (buffer.length > 16384) {
        socket.destroy()
        return
      }
      let end: number
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (!accepted) {
          if (paired || line !== secret) {
            socket.destroy()
            return
          }
          paired = accepted = true
          clearTimeout(deadline)
          socket.setTimeout(0)
          server.close()
          void play(socket, game, commands).then(resolve, reject)
        } else {
          let input
          try {
            input = JSON.parse(line)
          } catch {
            socket.destroy()
            return
          }
          if (!input || typeof input.op !== 'string' || commands.length >= 64) {
            socket.destroy()
            return
          }
          commands.push(input)
        }
      }
    })
  })
  const deadline = setTimeout(() => reject(new Error('Unity pairing expired')), 30000)
  server.on('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address()
    if (addr && typeof addr !== 'string') process.stdout.write('TIDEWATCH ' + addr.port + '\n')
  })
  try {
    await promise
  } finally {
    clearTimeout(deadline)
    if (server.listening) server.close()
  }
}

function createSession() {
  try {
    return mkdtempSync(join(tmpdir(), 'Tidewatch-'))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EACCES' && code !== 'ENOENT') throw error
    // The portable runtime may be denied writes outside its installation.
    // A bundle lives under {Assets|Tidewatch_Data}/StreamingAssets/Tidewatch.
    const assets = dirname(import.meta.dirname)
    const root = basename(assets) === 'StreamingAssets' ? join(assets, '..', '..') : import.meta.dirname
    const sessions = join(root, 'Sessions')
    mkdirSync(sessions, { recursive: true })
    const dir = mkdtempSync(join(sessions, 'Tidewatch-'))
    // SQLite also opens temporary files. This change is local to the game host.
    process.env.TEMP = dir
    process.env.TMP = dir
    process.env.TMPDIR = dir
    return dir
  }
}

async function main() {
  const smoke = process.argv.includes('--smoke')
  const secret = process.env.TIDEWATCH_PAIR
  delete process.env.TIDEWATCH_PAIR
  if (!smoke && !secret?.match(/^[0-9a-f]{64}$/)) throw new Error('Start the Unity Player to pair')
  const minds = new Minds(smoke || process.argv.includes('--offline') ? 'offline' : 'live')
  // Only this newly allocated session directory is disposed on shutdown.
  const root = createSession()
  try {
    const game = new Island(await HarborWorld.open(root), minds)
    try {
      if (smoke) {
        await game.start()
        await WorldStore.withEventReadCache(async () => {
          for (let i = 0; i < 100; i++) await game.advance()
        })
        if (game.stats.meetings !== 1) throw new Error('Resident did not arrive')
        console.log('TIDEWATCH_CORE_OK')
      } else await serve(game, secret!)
    } finally {
      await game.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
main().catch(error => {
  // Do not send model bodies, player text or credentials to the Unity console.
  console.error(
    'Tidewatch host stopped:',
    error instanceof Error ? error.name : 'unknown',
    (error as NodeJS.ErrnoException)?.code ?? '',
  )
  process.exitCode = 1
})
