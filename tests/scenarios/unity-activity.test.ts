import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { expect, it, vi } from 'vitest'
import { companion, player, startObservatoryLab } from '../../examples/unity-activity-lab/harness.ts'

const executable = process.env.PERSPECTRA_UNITY_ACTIVITY_PLAYER
interface Job {
  activityId: string
  actionId: string
  operation: 'align' | 'seal'
  phase: 'queued' | 'armed' | 'applied'
  executions: number
  deliveries: string[]
}
interface Inspection {
  unity: boolean
  pid: number
  binds: number
  online: boolean
  aligned: boolean
  sealed: boolean
  alignCount: number
  sealCount: number
  queueRequests: number
  jobs: Job[]
}

it.skipIf(!executable)(
  'completes the observatory once across real Unity and formal Host disconnects',
  async () => {
    const lab = await startObservatoryLab(executable!)
    try {
      const inspect = () => lab.control<Inspection>('inspect')
      const eventually = <T>(fn: () => T | Promise<T>) => vi.waitFor(fn, { timeout: 12000, interval: 100 })
      const host = await lab.open()
      const address = host.runtime.address
      const events = () => {
        const store = new WorldStore(join(lab.dataDirectory, 'world.sqlite'))
        try {
          return store.readEvents(address)
        } finally {
          store.close()
        }
      }
      const receipts = (text: string) =>
        events().flatMap(event => {
          if (event.eventType !== 'observation.upsert') return []
          const value = (event.data as WorldJsonObject).value as WorldJsonObject
          return (value.content as WorldJsonObject).externalObservationType === 'perspectra.action-receipt@1' &&
            String((value.content as WorldJsonObject).eventNotice).includes(text)
            ? [value.observerId]
            : []
        })
      const jobs = async (operation: Job['operation'], phase: Job['phase']) =>
        eventually(async () => {
          const matches = (await inspect()).jobs.filter(row => row.operation === operation && row.phase === phase)
          expect(matches).toHaveLength(1)
          return matches[0]!
        })
      const medal = (state: Pick<HostState, 'statusBar'>) =>
        state.statusBar?.find(row => row.key === 'observatory-medals')?.value

      await eventually(async () =>
        expect(await inspect()).toMatchObject({ unity: true, pid: lab.pid, binds: 1, queueRequests: 0 }),
      )
      const start = await host.start()
      expect(start.code, JSON.stringify(start.body)).toBe(200)
      expect(start.body.activity.game.active).toBe(true)
      const activityId = start.body.activity.id as string
      expect(medal(start.body)).toBe(0)

      // Definitively unavailable before sending: no queued action, no Unity advance, same save still playable.
      await lab.control('link', { online: false })
      await delay(250)
      const offline = await host.act('align')
      expect(offline.code, JSON.stringify(offline.body)).not.toBe(200)
      expect(JSON.stringify(offline.body)).toContain('外部程序已拒绝')
      expect(await inspect()).toMatchObject({ online: false, queueRequests: 0, alignCount: 0, sealCount: 0 })
      expect(
        events().some(
          row => row.eventType === 'external-action.recorded' && (row.data as WorldJsonObject).kind === 'queued',
        ),
      ).toBe(false)

      await lab.control('link', { online: true })
      await eventually(async () => expect((await inspect()).binds).toBeGreaterThan(1))
      const aligning = await host.act('align')
      expect(aligning.code, JSON.stringify(aligning.body)).toBe(200)
      const align = await jobs('align', 'armed')
      expect(align.activityId).toBe(activityId)
      expect(align.executions).toBe(0)
      expect((await inspect()).aligned).toBe(false)
      expect(receipts('The brass mirror')).toEqual([])
      await lab.control('settle', { activityId, actionId: align.actionId })
      await eventually(() => expect(receipts('The brass mirror')).toEqual([player]))
      expect(await inspect()).toMatchObject({ aligned: true, sealed: false, alignCount: 1, sealCount: 0 })
      expect(medal(await host.runtime.state())).toBe(0)

      const named = await host.ask()
      expect(named.code, JSON.stringify(named.body)).toBe(200)
      const seal = await jobs('seal', 'armed')
      expect(seal.activityId).toBe(activityId)
      expect(seal.actionId).not.toBe(align.actionId)
      const callsBeforeLoss = lab.calls.length
      await lab.control('settle', { activityId, actionId: seal.actionId, dropBeforeReceipt: true, wakeCharacter: true })
      expect(await inspect()).toMatchObject({
        online: false,
        sealed: true,
        queueRequests: 2,
        alignCount: 1,
        sealCount: 1,
      })
      expect(receipts('The relay is sealed')).toEqual([])
      expect(lab.calls).toHaveLength(callsBeforeLoss)
      expect(medal(await host.runtime.state())).toBe(0)
      const beforeVerification = await host.act('verify')
      expect(beforeVerification.code).not.toBe(200)
      expect((await host.runtime.state()).activity?.game).toMatchObject({ active: true })

      // Stop only the Host. The original Unity process still holds the actual result, but must not send it to another branch.
      const { version } = JSON.parse(readFileSync(join(lab.dataDirectory, 'current-world.json'), 'utf8'))
      await host.close()
      await lab.control('link', { online: true })
      await expect(
        lab.control('subscribe', {
          scope: JSON.stringify([address.tenantId, address.worldId, 'branch:older-story', version]),
        }),
      ).rejects.toThrow('Unity refused')
      expect((await inspect()).jobs.find(row => row.actionId === seal.actionId)?.deliveries).toEqual([])

      const reopened = await lab.open()
      expect(reopened.runtime.address).toEqual(address)
      await eventually(() => expect(receipts('The relay is sealed')).toEqual([companion]))
      expect(lab.calls).toHaveLength(callsBeforeLoss)
      await lab.control('replay', { activityId, actionId: seal.actionId })
      await eventually(async () => {
        expect((await inspect()).jobs.find(row => row.actionId === seal.actionId)?.deliveries).toEqual([
          'accepted',
          'duplicate',
        ])
      })
      expect(receipts('The relay is sealed')).toEqual([companion])
      expect(lab.calls).toHaveLength(callsBeforeLoss)
      expect(await inspect()).toMatchObject({ pid: lab.pid, queueRequests: 2, alignCount: 1, sealCount: 1 })

      const final = await reopened.act('verify')
      expect(final.code, JSON.stringify(final.body)).toBe(200)
      expect(final.body.activity.game.active).toBe(false)
      expect(medal(final.body)).toBe(1)
      const reward = () =>
        events().filter(
          event =>
            event.eventType === 'status.updated' &&
            ((event.data as WorldJsonObject).changes as WorldJsonObject[]).some(
              row => row.key === 'observatory-medals' && row.value === 1,
            ),
        )
      expect(reward()).toHaveLength(1)
      const txn = reward()[0]!.transactionId
      expect(events().some(row => row.transactionId === txn && row.eventType === 'activity.updated')).toBe(true)
      expect((await reopened.act('verify')).code).not.toBe(200)
      await lab.control('replay', { activityId, actionId: seal.actionId })
      await eventually(async () =>
        expect((await inspect()).jobs.find(row => row.actionId === seal.actionId)?.deliveries).toEqual([
          'accepted',
          'duplicate',
          'duplicate',
        ]),
      )
      expect(reward()).toHaveLength(1)
      const waited = await reopened.wait()
      expect(waited.code, JSON.stringify(waited.body)).toBe(200)
      await reopened.wait()
      const extra = lab.calls
        .slice(callsBeforeLoss)
        .filter(
          call =>
            call.actor === companion &&
            JSON.stringify(call.context.stimulus ?? []).includes('perspectra.action-receipt@1'),
        )
      expect(extra).toHaveLength(1)
      expect(medal(await reopened.runtime.state())).toBe(1)
      expect(await inspect()).toMatchObject({ queueRequests: 2, alignCount: 1, sealCount: 1 })
    } finally {
      await lab.close()
    }
  },
  120_000,
)
