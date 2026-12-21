import { packFixture } from '../support/pack-fixture.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorldStore } from '@perspectra/core/store'
import { brandId, hashWorldJson } from '@perspectra/sdk/contracts'
import { expect, it } from 'vitest'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels } from '../support/fake-provider.ts'

it.each(['prototype-g1', 'dynamic-scheduling'])('retains the locked Manifest on reopen and fork of %s', async pack => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'perspectra-manifest-'))
  const options = {
    dataDirectory,
    packPath: packFixture(pack),
    models: fakeModels('http://127.0.0.1:1/v1/chat/completions'),
  }
  try {
    const open = async () => {
      const runtime = await WorldHostRuntime.create(options)
      const address = runtime.address
      const file = join(runtime.dataDirectory, 'world.sqlite')
      await runtime.close()
      const store = new WorldStore(file)
      try {
        return {
          address,
          file,
          head: store.head(address),
          integrity: store.verifyBranchIntegrity(address),
          locked: store.readManifest(address),
        }
      } finally {
        store.close()
      }
    }
    const original = await open()
    expect(await open()).toEqual(original)
    const { file, address, head, locked } = original
    expect(locked?.manifest).toMatchObject({ schemaVersion: 10 })
    const child = { ...address, branchId: brandId('branch:fork', 'BranchId') }
    const store = new WorldStore(file)
    try {
      const events = [{ eventType: 'phase0.undeclared', eventVersion: 1, data: {} }]
      const ids = {
        transactionId: brandId('transaction:invalid', 'TransactionId'),
        roundId: brandId('round:invalid', 'InteractionRoundId'),
        correlationId: 'invalid',
      }
      const rejection = 'event phase0.undeclared@1 is not locked by the Compiled Manifest'
      expect(() =>
        store.activateBranch({
          ...ids,
          address: child,
          ...locked!,
          genesisEvents: events,
          genesisHash: hashWorldJson('world-genesis-plan', events),
        }),
      ).toThrow(rejection)
      store.forkBranch(address, child, head.headSeq)
      expect(store.readManifest(child)).toEqual(locked)
      expect(store.readEvents(child)).toEqual(store.readEvents(address))
      for (const target of [address, child]) {
        await expect(
          store.commitRound({
            ...ids,
            address: target,
            events,
            outbox: [],
            expectedHeadSeq: head.headSeq,
            expectedTick: head.tick,
            nextTick: head.tick + 1,
          }),
        ).rejects.toThrow(rejection)
        expect(store.head(target)).toEqual(head)
        expect(store.verifyBranchIntegrity(target).eventCount).toBe(head.headSeq)
      }
    } finally {
      store.close()
    }
  } finally {
    rmSync(dataDirectory, { recursive: true, force: true })
  }
})
