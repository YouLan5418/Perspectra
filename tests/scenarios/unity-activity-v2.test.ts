import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorldStore } from '@perspectra/core/store'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { HostState } from '../../apps/host/src/runtime/http-server.ts'
import { expect, it, vi } from 'vitest'
import { companion, startObservatoryLab } from '../../examples/unity-activity-lab/harness.ts'

const executable = process.env.PERSPECTRA_UNITY_ACTIVITY_PLAYER
it.skipIf(!executable).each([true, false])(
  'retains an applied terminal after the player exits (author returns null: %s), with no game effects',
  async allowNoop => {
    const lab = await startObservatoryLab(
      executable!,
      true,
      allowNoop
        ? undefined
        : path => {
            const plugin = join(path, 'plugins/observatory.js')
            writeFileSync(
              plugin,
              readFileSync(plugin, 'utf8').replace(
                "    if (receipt.outcome === 'not-executed' || world.activityId === undefined) return null",
                "    if (world.activityId === undefined) return { status: { changes: [{ holderId: null, key: 'observatory-medals', value: 9 }], reveals: [], description: 'late invalid draft', audience: 'self' } }",
              ),
            )
          },
    )
    try {
      const h = await lab.open()
      type Job = { actionId: string; activityId: string; phase: string; operation: string }
      const arm = (operation: string) =>
        vi.waitFor(
          async () => {
            const job = (await lab.control<{ jobs: Job[] }>('inspect')).jobs.find(j => j.operation === operation)
            expect(job?.phase).toBe('armed')
            return job!
          },
          { timeout: 10_000, interval: 75 },
        )
      await vi.waitFor(async () => expect((await lab.control<{ binds: number }>('inspect')).binds).toBe(1))
      expect((await h.start()).code).toBe(200)
      expect((await h.act('align')).code).toBe(200)
      const alignment = await arm('align')
      await lab.control('settle', alignment)
      await vi.waitFor(() =>
        expect(h.runtime.externalActionLedger().find(row => row.actionId === alignment.actionId)?.settlement).toBe(
          'settled',
        ),
      )
      expect((await h.ask()).code).toBe(200)
      const seal = await arm('seal')
      await lab.control('settle', { ...seal, dropBeforeReceipt: true, wakeCharacter: true })
      // Escape can leave the activity even though Unity still holds a known but undelivered external effect.
      await h.runtime.escape()
      await lab.control('link', { online: true })
      await vi.waitFor(
        () =>
          expect(h.runtime.externalActionLedger().find(row => row.actionId === seal.actionId)).toMatchObject({
            dispatch: 'terminal',
            terminal: { outcome: 'applied' },
            settlement: allowNoop ? 'settled' : 'failed',
            ...(allowNoop ? {} : { errorCode: 'EXTERNAL_RECEIPT_ACTIVITY_STALE' }),
          }),
        { timeout: 10_000, interval: 75 },
      )
      expect((await h.runtime.state()).statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(0)
      const calls = lab.calls.length
      await delay(450)
      expect(lab.calls).toHaveLength(calls)
      const store = new WorldStore(join(lab.dataDirectory, 'world.sqlite'))
      try {
        const observers = store.readEvents(h.runtime.address).flatMap(event => {
          const value = (event.data as WorldJsonObject).value as WorldJsonObject | undefined
          const content = value?.content as WorldJsonObject | undefined
          return String(content?.eventNotice ?? '').includes('The relay is sealed.') ? [value?.observerId] : []
        })
        expect(observers).toEqual(allowNoop ? [companion] : [])
      } finally {
        store.close()
      }
      await expect(h.runtime.retryExternalSettlement(seal.actionId)).resolves.toMatchObject(
        allowNoop ? { admission: 'unavailable' } : { settlement: 'failed' },
      )
      expect((await h.runtime.state()).statusBar?.find(row => row.key === 'observatory-medals')?.value).toBe(0)
      expect((await lab.control<{ sealCount: number }>('inspect')).sealCount).toBe(1)
    } finally {
      await lab.close()
    }
  },
  45_000,
)
it.skipIf(!executable)(
  'uses the original external terminal to settle and automatically wake once in a real Player',
  async () => {
    const lab = await startObservatoryLab(executable!, true)
    try {
      const until = <T>(fn: () => Promise<T> | T) => vi.waitFor(fn, { timeout: 12_000, interval: 75 })
      const first = await lab.open()
      const address = first.runtime.address
      const medal = (state: HostState) => state.statusBar?.find(row => row.key === 'observatory-medals')?.value
      const events = () => {
        const store = new WorldStore(join(lab.dataDirectory, 'world.sqlite'))
        try {
          return store.readEvents(address)
        } finally {
          store.close()
        }
      }
      const inspect = () =>
        lab.control<{
          binds: number
          pid: number
          sealCount: number
          alignCount: number
          queueRequests: number
          jobs: { activityId: string; actionId: string; operation: string; phase: string; deliveries: string[] }[]
        }>('inspect')
      const armed = (operation: string) =>
        until(async () => {
          const arm = (await inspect()).jobs.find(job => job.operation === operation)
          expect(arm?.phase, 'Unity operation ' + operation).toBe('armed')
          return arm!
        })
      await until(async () => expect((await inspect()).binds).toBe(1))
      const start = await first.start()
      expect(start.code, JSON.stringify(start.body)).toBe(200)
      await lab.control('link', { online: false })
      await delay(220)
      expect((await first.act('align')).code).not.toBe(200)
      expect(first.runtime.externalActionLedger().at(-1)).toMatchObject({
        dispatch: 'terminal',
        terminal: { outcome: 'not-executed' },
      })
      expect((await inspect()).queueRequests).toBe(0)
      await lab.control('link', { online: true })
      await until(async () => expect((await inspect()).binds).toBeGreaterThan(1))
      const alignment = await first.act('align')
      expect(alignment.code, JSON.stringify(alignment.body)).toBe(200)
      const align = await armed('align')
      await lab.control('settle', { activityId: align.activityId, actionId: align.actionId })
      await until(() =>
        expect(first.runtime.externalActionLedger().find(row => row.actionId === align.actionId)?.settlement).toBe(
          'settled',
        ),
      )
      const asked = await first.ask()
      expect(asked.code, JSON.stringify(asked.body)).toBe(200)
      const seal = await armed('seal')
      const originalRevision = first.runtime
        .externalActionLedger()
        .find(row => row.actionId === seal.actionId)!.activityRevision!
      // A legitimate in-activity publication advances the revision while the original reservation is still outstanding.
      expect((await first.ask()).code).toBe(200)
      expect((await first.runtime.state()).activity?.revision).toBeGreaterThan(originalRevision)
      const before = lab.calls.length
      await lab.control('settle', {
        activityId: seal.activityId,
        actionId: seal.actionId,
        dropBeforeReceipt: true,
        wakeCharacter: true,
      })
      expect(medal(await first.runtime.state())).toBe(0)
      expect(first.runtime.externalActionLedger().find(row => row.actionId === seal.actionId)).toMatchObject({
        dispatch: 'queued',
        settlement: 'none',
      })
      expect(await inspect()).toMatchObject({ alignCount: 1, sealCount: 1, queueRequests: 2 })
      await first.close()
      await lab.control('link', { online: true })
      const reopened = await lab.open()
      await until(async () => expect(medal(await reopened.runtime.state())).toBe(1))
      expect(reopened.runtime.externalActionLedger().find(row => row.actionId === seal.actionId)).toMatchObject({
        dispatch: 'terminal',
        settlement: 'settled',
        attempt: 1,
        terminal: { outcome: 'applied', data: { sealActionId: seal.actionId } },
      })
      expect((await reopened.runtime.state()).activity?.game).toMatchObject({ active: false })
      await until(async () =>
        expect(
          (await reopened.runtime.state()).transcript.find(
            row => row.speakerId === companion && row.text.includes('已经锁稳'),
          ),
        ).toBeDefined(),
      )
      const local = events().filter(
        row =>
          row.eventType === 'status.updated' &&
          ((row.data as WorldJsonObject).changes as WorldJsonObject[]).some(
            change => change.key === 'observatory-medals' && change.value === 1,
          ),
      )
      expect(local).toHaveLength(1)
      const transaction = events().filter(row => row.transactionId === local[0]!.transactionId)
      expect(transaction.some(row => row.eventType === 'activity.updated')).toBe(true)
      expect(transaction.filter(row => row.eventType === 'observation.upsert')).toHaveLength(1)
      expect(lab.calls.slice(before)).toHaveLength(1)
      await lab.control('replay', { activityId: seal.activityId, actionId: seal.actionId })
      await until(async () =>
        expect((await inspect()).jobs.find(row => row.actionId === seal.actionId)?.deliveries).toEqual([
          'accepted',
          'duplicate',
        ]),
      )
      expect(lab.calls.slice(before)).toHaveLength(1)
      expect(await inspect()).toMatchObject({ pid: lab.pid, alignCount: 1, sealCount: 1, queueRequests: 2 })
    } finally {
      await lab.close()
    }
  },
  90_000,
)
