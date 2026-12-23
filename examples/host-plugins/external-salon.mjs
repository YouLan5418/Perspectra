import { fork } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const hostApi = '2.0'
const object = (properties = {}) => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) })
const table = { type: 'string', minLength: 1, maxLength: 120 }
const text = { type: 'string', maxLength: 300 }
const feedback = object({ text })
const notice = object({ table, phase: { enum: ['player', 'guest', 'finished'] }, text })
const method = (effect, args, success) => ({ effect, arguments: args, result: success })

export default function externalSalon(ctx) {
  ctx.effect(() => ctx.capabilities.register({
    id: 'external-salon', version: '0.1.0',
    methods: {
      play: method('external', object(), feedback), pause: method('external', object(), feedback),
      listen: method('read', object(), feedback), deal: method('external', object({ table }), notice),
      hand: method('read', object({ table }), feedback),
      choose: method('external', object({ table, side: { enum: ['left', 'right'] } }), notice),
    },
    async open(world) {
      // Operator trace, separate from every participant's authorized memory.
      const base = join(tmpdir(), 'perspectra-external-salon')
      mkdirSync(base, { recursive: true, mode: 0o700 })
      const trace = join(mkdtempSync(join(base, 'run-')), 'calls.jsonl')
      const record = (id, fields) => appendFileSync(trace, JSON.stringify({ id, ...fields }) + '\n', { mode: 0o600 })
      record(0, { world: world.address, instance: world.worldVersion })
      const child = fork(new URL('./external-salon/service.mjs', import.meta.url), [], {
        execArgv: [], env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      })
      let next = 0
      const pending = new Map()
      const closed = new Promise(resolve => child.once('close', resolve))
      const fail = () => {
        for (const request of pending.values()) request.reject(new Error('客厅外部程序已断开'))
        pending.clear()
      }
      child.on('error', fail)
      child.on('disconnect', fail)
      child.on('message', ({ id, result }) => pending.get(id)?.resolve(result))
      return {
        async invoke(method, args, actorId, signal, actionId) {
          signal.throwIfAborted()
          if (!child.connected) throw new Error('客厅外部程序已断开')
          const id = ++next
          const seat = ['character:player', 'character:companion'].indexOf(actorId)
          if (seat < 0) throw new Error('角色未入席')
          record(id, { actionId, actorId, method, args, stage: 'request' })
          let abort
          try {
            const result = await new Promise((resolve, reject) => {
              pending.set(id, { resolve, reject })
              abort = () => reject(new Error('外部调用中断，结果未确认'))
              signal.addEventListener('abort', abort, { once: true })
              child.send({ id, method, args, seat }, error => { if (error) reject(error) })
            })
            record(id, { stage: 'response', result })
            return result
          } catch (error) {
            record(id, { stage: 'unknown' })
            throw error
          } finally {
            signal.removeEventListener('abort', abort)
            pending.delete(id)
          }
        },
        async close() {
          if (child.exitCode === null && child.signalCode === null) child.kill()
          await closed
        },
      }
    },
  }))
}
