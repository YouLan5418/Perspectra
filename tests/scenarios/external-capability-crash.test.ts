import { packFixture } from '../support/pack-fixture.ts'
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { WorldStore } from '@perspectra/core/store'
import { backup, DatabaseSync } from 'node:sqlite'
import { brandId, type WorldAddress, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { expect, it, vi } from 'vitest'

it('durably reserves before real Host death, isolates one capability after reopen, and recognizes only the original ID', async () => {
  const root = mkdtempSync(join(tmpdir(), 'perspectra-external-crash-'))
  const children: ChildProcess[] = []
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'data')
  const messages: { kind: string; [key: string]: unknown }[][] = []
  const start = async (mode: 'crash' | 'recover') => {
    const child = fork(resolve('tests/support/external-crash-host.ts'), [packPath, dataDirectory, mode], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    children.push(child)
    const received: (typeof messages)[number] = []
    messages.push(received)
    child.on('message', message => received.push(message as (typeof received)[number]))
    const ready = await vi.waitFor(
      () => {
        const row = received.find(row => row.kind === 'ready')
        expect(row).toBeDefined()
        return row as unknown as { port: number; token: string; dataDirectory: string; address: WorldAddress }
      },
      { timeout: 15_000, interval: 50 },
    )
    const act = (operation: string) =>
      fetch('http://127.0.0.1:' + ready.port + '/api/perform', {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: { 'x-playtest-token': ready.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionType: 'interact',
          parameters: {
            bindingId: 'status',
            targetRef: { kind: 'character', id: 'character:player' },
            definitionRef: { id: 'status:greetings-' + operation, version: 1 },
            arguments: {},
          },
        }),
      })
    return { child, received, ready, act }
  }
  try {
    cpSync(packFixture('plugin-capabilities-demo'), packPath, { recursive: true })
    const plugin = join(packPath, 'plugins.json')
    const config = JSON.parse(readFileSync(plugin, 'utf8'))
    config.modules[0].capabilities[0].asyncReceipts = [{ method: 'queue' }]
    writeFileSync(plugin, JSON.stringify(config))
    const first = await start('crash')
    const inFlight = first.act('queue').catch(error => error)
    const dispatch = await vi.waitFor(
      () => {
        const row = first.received.find(row => row.kind === 'invoke')
        expect(row?.method).toBe('queue')
        return row!
      },
      { timeout: 10_000, interval: 50 },
    )
    const actionId = String(dispatch.actionId)
    const db = join(first.ready.dataDirectory, 'world.sqlite')
    const check = () => {
      const store = new WorldStore(db)
      try {
        const head = store.head(first.ready.address)
        const row = store.externalAction(first.ready.address, actionId)
        return {
          head,
          row,
          committed: store
            .readEvents(first.ready.address)
            .some(
              event => event.eventType === 'action.resolved' && (event.data as WorldJsonObject).actionId === actionId,
            ),
        }
      } finally {
        store.close()
      }
    }
    expect(check()).toMatchObject({
      row: { actionId, actorId: 'character:player', dispatch: 'intent' },
      committed: false,
    })
    const dead = once(first.child, 'exit')
    first.child.kill('SIGKILL')
    await dead
    expect(await inFlight).toBeInstanceOf(Error)
    expect(check()).toMatchObject({ row: { dispatch: 'intent' }, committed: false })
    // In a different fork the durable operational intent must not accompany the inherited game prefix.
    // Desktop gameplay mounts one branch per physical story directory. Simulate a Core fork
    // in a copy, leaving the actual crash-recovery database single-branch.
    const copied = join(root, 'fork-world.sqlite')
    const snapshot = new DatabaseSync(db, { readOnly: true })
    try {
      await backup(snapshot, copied)
    } finally {
      snapshot.close()
    }
    const store = new WorldStore(copied)
    const fork = { ...first.ready.address, branchId: brandId('branch:crash-fork', 'BranchId') }
    try {
      // Use a real current head across the fork; its game prefix is inherited, not its operational rows.
      store.forkBranch(first.ready.address, fork, check().head.headSeq)
      expect(store.externalActions(fork)).toEqual([])
    } finally {
      store.close()
    }
    // A killed process cannot release its existing fenced writer. Let that lease expire, never steal it.
    await delay(30_200)
    const second = await start('recover')
    expect(second.ready.address).toEqual(first.ready.address)
    expect(second.received.filter(row => row.kind === 'invoke')).toEqual([])
    const closed = await second.act('queue')
    expect(closed.status).not.toBe(200)
    expect(second.received.filter(row => row.kind === 'invoke')).toEqual([])
    expect((await second.act('confirm')).status).toBe(200) // Read in the same capability still works.
    expect((await second.act('toggle')).status).toBe(200) // Ordinary gameplay still works.
    expect((await second.act('toggle')).status).toBe(200)
    second.child.send({ kind: 'receipt', actionId })
    await vi.waitFor(
      () =>
        expect(second.received.find(row => row.kind === 'receipt')?.result).toMatchObject({
          admission: 'accepted',
          processing: 'recorded',
        }),
      { timeout: 7000, interval: 50 },
    )
    expect(check()).toMatchObject({ row: { dispatch: 'terminal', settlement: 'settled' }, committed: false })
    const deliberate = await second.act('queue')
    expect(deliberate.status).not.toBe(200) // Fixture refuses, but this new operation did reach it.
    expect(second.received.filter(row => row.kind === 'invoke').map(row => row.method)).toEqual(['confirm', 'queue'])
    expect(second.received.findLast(row => row.method === 'queue')?.actionId).not.toBe(actionId)
    const stopped = once(second.child, 'exit')
    second.child.send({ kind: 'stop' })
    await stopped
  } finally {
    for (const child of children)
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, 'exit')
        child.kill('SIGKILL')
        await done
      }
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
  }
}, 100_000)
