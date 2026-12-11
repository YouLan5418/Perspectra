import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { WorldStore } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { brandId } from '@perspectra/sdk/contracts'
import { currentCharacterLifecycle, closedDirectorLocations, currentLocation } from '@perspectra/core/kernel'
import { WorldHostCore, WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { TailRoundRuntime } from '../../apps/host/src/runtime/tail-runtime.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { startDirectorPhase2Lab } from '../../examples/runtime-creation/phase2-demo.ts'
import {
  greenhouseLocation,
  greenhouseNpc,
  greenhousePhase2Batch,
  greenhouseRetirement,
} from '../../examples/runtime-creation/greenhouse.ts'
import { carrierClient } from '../support/carrier-client.ts'

type Lab = Awaited<ReturnType<typeof startDirectorPhase2Lab>>
const citation = '学姐，我们先登记这组公开工具。'
const review = (lab: Lab, path: string, payload?: object, token = lab.ownerToken, origin?: string) =>
  fetch(lab.review.origin + '/review/v1/' + path, {
    headers: {
      authorization: 'Bearer ' + token,
      ...(origin ? { origin } : {}),
      ...(payload ? { 'content-type': 'application/json' } : {}),
    },
    ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {}),
  })
async function prepared(lab: Lab, proposal: object) {
  const response = await review(lab, 'prepare', { proposal })
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  expect(body.ticket).toBeTypeOf('string')
  return body.ticket as string
}
async function perform(lab: Lab, label: string) {
  const options = (await lab.frontend.view()).actions
  const candidate = options.find(option => option.label === label)
  expect(candidate, options.map(o => o.label).join(' / ')).toBeDefined()
  const result = await fetch(lab.playerOrigin + '/frontend-api/v1/action', {
    method: 'POST',
    headers: { 'x-playtest-token': lab.token, 'content-type': 'application/json' },
    body: JSON.stringify({
      operation: 'perform',
      requestId: randomUUID(),
      actionId: randomUUID(),
      payload: { optionId: candidate!.id },
    }),
  })
  expect(result.status, await result.text()).toBe(200)
}

it('keeps owner review private, makes withdrawal and expiry inert, and rejects stale previews', async () => {
  const lab = await startDirectorPhase2Lab()
  try {
    for (const key of [lab.token, lab.carrierToken, '0'.repeat(64)]) {
      expect((await review(lab, 'inspect', undefined, key)).status).toBe(401)
      expect((await review(lab, 'prepare', { proposal: greenhousePhase2Batch }, key)).status).toBe(401)
    }
    expect((await review(lab, 'inspect', undefined, lab.ownerToken, lab.playerOrigin)).status).toBe(403)
    const start = (await (await review(lab, 'inspect')).json()).inspection
    expect(start.currentTime).toEqual({ day: 1, slot: '清晨' })
    let ticket = await prepared(lab, greenhousePhase2Batch)
    expect((await (await review(lab, 'inspect')).json()).pending[0]).toMatchObject({
      ticket,
      requestId: greenhousePhase2Batch.id,
    })
    expect((await review(lab, 'withdraw', { ticket })).status).toBe(200)
    expect((await review(lab, 'confirm', { ticket })).status).toBe(409)
    const withdrawn = (await (await review(lab, 'inspect')).json()).inspection
    expect(withdrawn.headSeq).toBe(start.headSeq)
    expect((await lab.frontend.view()).actions.map(row => row.label)).not.toContain('前往 旧温室')

    ticket = await prepared(lab, greenhousePhase2Batch)
    const exactNow = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(exactNow + 11 * 60 * 1000)
    try {
      expect((await review(lab, 'confirm', { ticket })).status).toBe(409)
    } finally {
      time.mockRestore()
    }

    ticket = await prepared(lab, greenhousePhase2Batch)
    await perform(lab, '前往 后室')
    expect((await review(lab, 'confirm', { ticket })).status).toBe(409)
    expect((await (await review(lab, 'status', { requestId: greenhousePhase2Batch.id })).json()).publication).toBeNull()
    const bad = {
      ...greenhousePhase2Batch,
      operations: [{ ...greenhousePhase2Batch.operations[0], visualArchetypeId: 'garden.guide' }],
    }
    expect((await review(lab, 'prepare', { proposal: bad })).status).toBe(409)
    expect((await review(lab, 'revoke', {})).status).toBe(200)
    expect((await review(lab, 'inspect')).status).toBe(410)
  } finally {
    await lab.close()
  }
}, 60_000)

it('withdraws only future access and activation: live egress, award and cognition survive, branches stay isolated', async () => {
  const lab = await startDirectorPhase2Lab()
  const host = lab.runtime
  let reopened: WorldHostRuntime | undefined, sibling: WorldHostRuntime | undefined
  try {
    const old = (await carrierClient(lab.grant, lab.carrierToken))!
    const initial = await old.wait('view.snapshot')
    expect(initial.view).not.toHaveProperty('visualArchetypes')
    const publish = await prepared(lab, greenhousePhase2Batch)
    expect(await (await review(lab, 'confirm', { ticket: publish })).json()).toMatchObject({ status: 'loaded' })
    await old.close
    const modern = (await carrierClient(lab.grant, lab.carrierToken))!
    const fresh = await modern.wait('view.snapshot')
    expect(fresh.viewEpoch).not.toBe(initial.viewEpoch)
    expect(modern.frames.some(frame => String(frame.type).startsWith('presentation.'))).toBe(false)
    modern.send({ type: 'presentation.subscribe', version: 2, archetypes: [] })
    await modern.wait('presentation.unavailable')
    modern.send({ type: 'presentation.subscribe', version: 1, archetypes: ['garden.greenhouse'] })
    const vacant = await modern.wait('presentation.snapshot')
    expect(vacant.entities).toEqual([])
    await perform(lab, '前往 旧温室')
    expect(
      (
        await modern.wait(
          'presentation.snapshot',
          frame => Array.isArray(frame.entities) && frame.entities.length === 2,
        )
      ).entities,
    ).toMatchObject([
      { entityId: greenhouseLocation, kind: 'location', visualArchetypeId: 'garden.greenhouse', fallback: false },
      { entityId: greenhouseNpc, kind: 'character', visualArchetypeId: 'garden.guide', fallback: true },
    ])
    const input = await fetch(lab.playerOrigin + '/api/submit', {
      method: 'POST',
      headers: { 'x-playtest-token': lab.token, 'content-type': 'application/json' },
      body: JSON.stringify({ text: citation }),
    })
    expect(input.ok).toBe(true)
    await perform(lab, '快进到两天后的深夜')
    await perform(lab, '前往 后室')
    await perform(lab, '找出水阀钥匙')
    await perform(lab, '前往 旧温室')

    const retirement = await prepared(lab, greenhouseRetirement)
    const action = async (operation: string) => {
      const current = (await host.state()).activity
      return host.activityAction({
        activityId: operation === 'start' ? null : String(current?.id),
        revision: operation === 'start' ? 0 : Number(current?.revision),
        activityKey: 'director-greenhouse-quest',
        operation,
        parameters: {},
        requestId: randomUUID(),
      })
    }
    await perform(lab, '开始 温室委托')
    expect((await review(lab, 'confirm', { ticket: retirement })).status).toBe(409)
    await action('draw')
    await action('accept')
    await action('claim')
    await action('leave')
    expect((await lab.frontend.view()).statusBar?.find(row => row.key === 'garden-stamps')?.value).toBe(1)
    expect((await review(lab, 'confirm', { ticket: retirement })).status).toBe(409) // prefix changed
    const before = await host.saveNode('温室关闭前')
    const closeTicket = await prepared(lab, greenhouseRetirement)
    const closed = await (await review(lab, 'confirm', { ticket: closeTicket })).json()
    expect(closed).toMatchObject({ status: 'loaded' })
    await modern.close
    const current = await lab.frontend.view()
    expect(current.scene?.locationId).toBe(greenhouseLocation)
    expect(current.scene?.recipients.some(row => row.id === greenhouseNpc)).toBe(false)
    expect(current.statusBar?.find(row => row.key === 'garden-stamps')?.value).toBe(1)
    const persisted = (await (await review(lab, 'status', { requestId: greenhouseRetirement.id })).json()).publication
    expect(persisted).toEqual(closed)
    expect((await review(lab, 'prepare', { proposal: { ...greenhouseRetirement, id: 'other-close' } })).status).toBe(
      409,
    )
    await perform(lab, '前往 前室')
    expect((await lab.frontend.view()).actions.map(row => row.label)).not.toContain('前往 旧温室')
    const ordinaryWrong = await fetch(lab.playerOrigin + '/api/perform', {
      headers: { 'x-playtest-token': lab.token, 'content-type': 'application/json' },
      method: 'POST',
      body: JSON.stringify({ actionType: 'move', parameters: { locationId: greenhouseLocation } }),
    })
    await ordinaryWrong.text()
    const sqlite = new WorldStore(join(lab.options.dataDirectory, 'world.sqlite'))
    try {
      const facts = sqlite.readEvents(host.address)
      expect(currentLocation(facts, host.playerId)).toBe('location:front-room')
      expect(currentCharacterLifecycle(facts, greenhouseNpc)).toBe('departed')
      expect(closedDirectorLocations(facts)).toEqual(new Set([greenhouseLocation]))
      const original = sqlite.readEvents(host.address, closed.headSeq - 4)
      expect(currentCharacterLifecycle(original, greenhouseNpc)).toBe('active')
      const manifest = sqlite.readManifest(host.address)!.manifest as { locations: unknown[]; characters: unknown[] }
      expect(manifest.locations).toContainEqual(expect.objectContaining({ locationId: greenhouseLocation }))
      expect(manifest.characters).toContainEqual(expect.objectContaining({ characterId: greenhouseNpc }))
      const archive = new AuthorizedSourceStore(join(lab.options.dataDirectory, 'memory.sqlite'), sqlite)
      try {
        expect(
          JSON.stringify(archive.sources(host.address, brandId(greenhouseNpc, 'CharacterId'), facts.at(-1)!.seq)),
        ).toContain(citation)
      } finally {
        archive.close()
      }
    } finally {
      sqlite.close()
    }
    await host.close()
    reopened = await WorldHostRuntime.create(lab.options)
    expect(reopened.directorPublicationStatus(greenhouseRetirement.id)).toEqual(closed)
    expect(
      (await reopened.state()).availableActions?.flatMap(a => a.destinations ?? []).map(a => a.locationId),
    ).not.toContain(greenhouseLocation)
    const siblingPath = join(lab.root, 'sibling')
    restoreStoryNode(lab.options.dataDirectory, before.id, siblingPath, before.packHash)
    sibling = await WorldHostRuntime.create({ ...lab.options, dataDirectory: siblingPath })
    expect(sibling.directorPublicationStatus(greenhouseRetirement.id)).toBeUndefined()
    expect((await sibling.state()).world.currentScene?.recipients?.map(row => row.id)).toContain(greenhouseNpc)
  } finally {
    await sibling?.close()
    await reopened?.close()
    await lab.close()
  }
}, 100_000)

it('requires a new Carrier handshake after the remount, without accepting input during it', async () => {
  const mounting = Promise.withResolvers<void>()
  const releaseMount = Promise.withResolvers<void>()
  const composition = assembleRoleplay()
  let mount = 0
  const lab = await startDirectorPhase2Lab(options =>
    TailRoundRuntime.open({ ...options, composition, plugins: composition.mechanisms }, async opts => {
      if (++mount === 2) {
        mounting.resolve()
        await releaseMount.promise
      }
      return WorldHostCore.create({ ...opts, composition })
    }),
  )
  let publication: Promise<unknown> | undefined
  try {
    const old = (await carrierClient(lab.grant, lab.carrierToken))!
    const initial = await old.wait('view.snapshot')
    expect(JSON.stringify(initial)).not.toContain('前往 旧温室')
    const generation = lab.runtime.presentationGeneration
    const priorDeviceScope = lab.runtime.worldVersion

    const ticket = await prepared(lab, greenhousePhase2Batch)
    publication = review(lab, 'confirm', { ticket }).then(response => response.json())
    await Promise.race([
      mounting.promise,
      publication.then(() => {
        throw new Error('publication completed without the controlled remount')
      }),
    ])
    expect(lab.runtime.carrierAvailable).toBe(false)
    expect(lab.runtime.presentationGeneration).toBe(generation)
    await carrierClient(lab.grant, lab.carrierToken, { expectDenied: true })
    expect(await old.close).toBe(1006)

    releaseMount.resolve()
    expect(await publication).toMatchObject({ status: 'loaded' })
    expect(lab.runtime.presentationGeneration).not.toBe(generation)
    expect(lab.runtime.worldVersion).toBe(priorDeviceScope)
    const fresh = (await carrierClient(lab.grant, lab.carrierToken))!
    const snapshot = await fresh.wait('view.snapshot')
    expect(snapshot.view).toMatchObject({ scene: { locationId: 'location:front-room' } })
    expect(JSON.stringify(snapshot)).toContain('前往 旧温室')
    fresh.socket.close()
    await fresh.close
  } finally {
    releaseMount.resolve()
    await publication?.catch(() => {})
    await lab.close()
  }
}, 30_000)

it('shows durable-but-not-loaded during failure and recovers the same request on reopen', async () => {
  let mount = 0
  const composition = assembleRoleplay()
  const lab = await startDirectorPhase2Lab(options =>
    TailRoundRuntime.open({ ...options, composition, plugins: composition.mechanisms }, async opts => {
      if (++mount === 2) throw new Error('deliberate second-mount test fault')
      return WorldHostCore.create({ ...opts, composition })
    }),
  )
  let restored: WorldHostRuntime | undefined, noFault: Awaited<ReturnType<typeof startDirectorReview>> | undefined
  try {
    const id = greenhousePhase2Batch.id
    const ticket = await prepared(lab, greenhousePhase2Batch)
    expect(await (await review(lab, 'confirm', { ticket })).json()).toMatchObject({ status: 'load-failed' })
    expect((await (await review(lab, 'inspect')).json()).publication).toMatchObject({
      requestId: id,
      status: 'load-failed',
    })
    expect((await (await review(lab, 'status', { requestId: id })).json()).publication).toMatchObject({
      status: 'load-failed',
    })
    await lab.runtime.close()
    restored = await WorldHostRuntime.create(lab.options)
    noFault = await startDirectorReview(lab.ownerToken, restored)
    expect(
      (await (await review({ ...lab, review: noFault }, 'status', { requestId: id })).json()).publication,
    ).toMatchObject({ status: 'loaded' })
    expect(restored.director.prepare(greenhousePhase2Batch).ticket).toBeNull()
    const store = new WorldStore(join(lab.options.dataDirectory, 'world.sqlite'))
    try {
      expect(store.runtimeContent(restored.address)).toHaveLength(1)
    } finally {
      store.close()
    }
  } finally {
    await noFault?.close()
    await restored?.close()
    await lab.close()
  }
}, 60_000)
