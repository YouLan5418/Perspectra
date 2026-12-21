import { packFixture } from '../support/pack-fixture.ts'
import { movementAttention, watchMovement } from '../support/watch-movement.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { brandId, resolutionAuthority } from '@perspectra/sdk/contracts'
import { compileWorldPackSource, type CompiledWorldPackV5 } from '@perspectra/world-pack'
import { loadStatus } from '../support/status-runtime.ts'
import {
  createCoreRulebookRegistry,
  currentEntityState,
  currentLocation,
  type CompiledWorldManifest,
} from '@perspectra/core/kernel'
import { WorldStore } from '@perspectra/core/store'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { createChatServer, fakeModels } from '../support/fake-provider.ts'

const keyAction = {
  decision: 'perform',
  actionType: 'interact',
  parameters: {
    targetRef: { kind: 'entity', id: 'entity:brass-key' },
    bindingId: 'status',
    definitionRef: { id: 'status:take', version: 1 },
    arguments: {},
  },
}

it('closes the frozen G1 combination: hand contact, shared key, two NPCs and two rooms', async () => {
  const root = mkdtempSync(join(tmpdir(), 'prototype-g1-combination-'))
  let stage = 'hold'
  const used = new Set<string>()
  const fixtureErrors: unknown[] = []
  const calls: {
    stage: string
    actor: string
    continuation: boolean
    stimulus: readonly { content: { actionType?: string; actorId?: string; movement?: Record<string, unknown> } }[]
    memories: readonly { text: string; sourceMaxSeq?: number }[]
    history: readonly { kind: string; content: unknown }[]
  }[] = []
  const server = createChatServer((request, response) => {
    let body = ''
    request.on('data', chunk => {
      body += String(chunk)
    })
    request.on('end', () => {
      try {
        const wire = JSON.parse(body)
        // A format retry appends a plain-language user message after the original JSON context.
        const input = JSON.parse(
          wire.messages.findLast(
            (message: { role: string; content: string }) =>
              message.role === 'user' && message.content.trimStart().startsWith('{'),
          ).content,
        )
        const actor = String(input.context.character.characterId)
        expect(input.context.locationId).toBe(input.context.scene.locationId)
        calls.push({
          stage,
          actor,
          continuation: input.continuation,
          stimulus: input.context.stimulus,
          memories: input.context.memories,
          history: input.context.history,
        })
        let answer: unknown = { decision: 'abstain' }
        if (stage === 'take' && actor === 'character:companion') {
          if (input.continuation) {
            expect(input.result.status).toBe('accepted')
            answer = { decision: 'publish', segments: [{ type: 'speech', text: '钥匙拿到了。' }] }
          } else if (!used.has('take')) {
            used.add('take')
            answer = keyAction
          }
        }
        if (stage === 'stale' && actor === 'character:friend') {
          if (input.continuation) {
            expect(input.result.status).toBe('rejected')
            answer = { decision: 'publish', segments: [{ type: 'speech', text: '它现在不在桌上，我没有拿到。' }] }
          } else if (!used.has('stale')) {
            used.add('stale')
            answer = keyAction
          }
        }
        if (stage === 'move' && actor === 'character:companion') {
          if (input.continuation) {
            expect(input.result.status).toBe('accepted')
            expect(input.context.scene.locationId).toBe('location:back-room')
            answer = { decision: 'publish', segments: [{ type: 'speech', text: '我进后室了。' }] }
          } else if (!used.has('move')) {
            used.add('move')
            answer = { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:back-room' } }
          }
        }
        if (stage === 'back-talk' && actor === 'character:companion' && !used.has('back-talk')) {
          used.add('back-talk')
          answer = { decision: 'publish', segments: [{ type: 'speech', text: '这里只有我们俩。' }] }
        }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ message: { content: JSON.stringify(answer) } }))
      } catch (error) {
        fixtureErrors.push(error)
        response.writeHead(500).end('fixture failed')
      }
    })
  })
  let runtime: WorldHostRuntime | undefined
  try {
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', () => ready()))
    const port = (server.address() as { port: number }).port
    runtime = await WorldHostRuntime.create({
      attention: movementAttention,
      dataDirectory: root,
      packPath: packFixture('prototype-g1'),
      models: fakeModels(`http://127.0.0.1:${port}/api/chat`, 'openai', 'fixture'),
    })
    await watchMovement(runtime, ['character:companion', 'character:friend'])
    const submit = async (next: string, text: string) => {
      stage = next
      const state = await runtime!.submit(text)
      expect(fixtureErrors).toEqual([])
      expect(state.error, `${next}: ${state.notice}`).toBe(false)
      return state
    }
    const events = () => {
      const store = new WorldStore(resolve(root, 'world.sqlite'))
      try {
        return store.readEvents(runtime!.address)
      } finally {
        store.close()
      }
    }
    const moveViews = (actor: string, destination: string) => {
      const all = events()
      const move = all.findLast(
        event =>
          event.eventType === 'character.moved' &&
          (event.data as Record<string, unknown>).characterId === actor &&
          (event.data as Record<string, unknown>).toLocationId === destination,
      )!
      return new Map(
        all
          .filter(
            event =>
              event.eventType === 'observation.upsert' &&
              event.transactionId === move.transactionId &&
              (event.data as { value: { content: { actorId?: string } } }).value.content.actorId === actor,
          )
          .map(event => {
            const { observerId, content } = (
              event.data as { value: { observerId: string; content: { movement?: unknown } } }
            ).value
            return [observerId, content.movement] as const
          }),
      )
    }
    expect((await runtime.state()).world.currentScene).toMatchObject({
      locationId: 'location:front-room',
      locationName: '前室',
      presentNpcNames: ['同行者', '留守者'],
      recipients: [
        { id: 'character:companion', name: '同行者' },
        { id: 'character:friend', name: '留守者' },
      ],
    })

    await submit(
      'hold',
      '/act interact {"targetRef":{"kind":"character","id":"character:companion"},"bindingId":"gameplay","definitionRef":{"id":"contact:hold-hand","version":1},"arguments":{"partnerId":"character:companion"}}',
    )
    expect(
      events()
        .filter(event => event.eventType === 'status.updated')
        .flatMap(event => (event.data as { changes: { key: string; holderId: string; value: unknown }[] }).changes)
        .findLast(change => change.key === 'contact-partners' && change.holderId === 'character:player')?.value,
    ).toEqual(['character:companion'])

    await submit('take', '/act speak {"text":"同行者，请拿起黄铜钥匙。"}')
    expect(currentEntityState(events(), 'entity:brass-key')?.holderId).toBe('character:companion')
    expect(events().filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)

    await submit('stale', '/act speak {"text":"留守者，你也试着拿同一把钥匙。"}')
    expect(events().filter(event => event.eventType === 'entity.transferred')).toHaveLength(1)
    expect(
      calls.every(
        call => Array.isArray(call.history) && (call.memories ?? []).every(memory => !('sourceMaxSeq' in memory)),
      ),
    ).toBe(true)
    // The unavailable take is rejected by the strict model schema; its one correction abstains.
    expect(calls.filter(call => call.stage === 'stale' && call.actor === 'character:friend')).toHaveLength(2)
    expect(
      events().some(
        event =>
          event.eventType === 'action.resolved' &&
          (event.data as Record<string, unknown>).actorId === 'character:friend' &&
          (event.data as Record<string, unknown>).actionType === 'interact',
      ),
    ).toBe(false)
    // A forged request must still fail if it bypasses model-side visibility: the pack's own item rules, under
    // the host's status adjudication, do not let the friend take a key the companion holds.
    const store = new WorldStore(resolve(root, 'world.sqlite'))
    try {
      const packPath = packFixture('prototype-g1')
      const pack = (await compileWorldPackSource(packPath, [])) as CompiledWorldPackV5
      const core = createCoreRulebookRegistry({ interactionPackages: [] }).resolve(
        'builtin:speak-move',
        2,
        'test',
        runtime.address,
      )
      const rules = loadStatus(packPath, pack)!.resolver(
        core,
        resolve(root, 'world.sqlite'),
        runtime.address,
        'character:player',
      )
      const locked = store.readManifest(runtime.address)!
      expect(
        rules.resolve({
          manifest: locked.manifest as CompiledWorldManifest,
          manifestHash: locked.manifestHash,
          asOfWorldSeq: store.head(runtime.address).headSeq,
          actionId: brandId('g1:forged-take', 'ActionId'),
          resolutionAuthority: resolutionAuthority('agent', 'standard'),
          events: store.readEvents(runtime.address),
          characterId: 'character:friend',
          action: { actionType: keyAction.actionType, actionVersion: 1, parameters: keyAction.parameters },
        }),
      ).toMatchObject({
        status: 'rejected',
        reason: 'STATUS_OPERATION_REJECTED',
        events: [{ eventType: 'action.rejected' }],
      })
    } finally {
      store.close()
    }

    const movedState = await submit('move', '/act move {"locationId":"location:back-room"}')
    expect(currentLocation(events(), 'character:player')).toBe('location:back-room')
    expect(currentLocation(events(), 'character:companion')).toBe('location:back-room')
    expect(currentLocation(events(), 'character:friend')).toBe('location:front-room')
    expect(movedState.world.currentScene).toMatchObject({
      locationId: 'location:back-room',
      locationName: '后室',
      presentNpcNames: ['同行者'],
      recipients: [{ id: 'character:companion', name: '同行者' }],
    })
    const outwardViews = moveViews('character:player', 'location:back-room')
    expect(outwardViews.get('character:player')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:front-room',
      toLocationId: 'location:back-room',
    })
    expect(outwardViews.get('character:friend')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:front-room',
    })
    expect(outwardViews.get('character:companion')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:front-room',
    })
    const companionViews = moveViews('character:companion', 'location:back-room')
    expect(companionViews.get('character:companion')).toEqual({
      characterId: 'character:companion',
      fromLocationId: 'location:front-room',
      toLocationId: 'location:back-room',
    })
    expect(companionViews.get('character:friend')).toEqual({
      characterId: 'character:companion',
      fromLocationId: 'location:front-room',
    })
    expect(companionViews.get('character:player')).toEqual({
      characterId: 'character:companion',
      toLocationId: 'location:back-room',
    })
    const friendSeesCompanionLeave = calls
      .filter(call => call.stage === 'move' && call.actor === 'character:friend')
      .flatMap(call => call.stimulus)
      .find(value => value.content.actionType === 'move' && value.content.actorId === 'character:companion')
      ?.content.movement
    expect(friendSeesCompanionLeave).toEqual({
      characterId: 'character:companion',
      fromLocationId: 'location:front-room',
    })

    await submit('back-talk', '/act speak {"text":"后室里现在是谁？"}')
    const backSpeech = events().findLast(
      event => event.eventType === 'character.speak' && JSON.stringify(event.data).includes('这里只有我们俩。'),
    )!
    const receivers = events()
      .filter(
        event =>
          event.eventType === 'observation.upsert' &&
          event.transactionId === backSpeech.transactionId &&
          JSON.stringify((event.data as { value: unknown }).value).includes('这里只有我们俩。'),
      )
      .map(event => (event.data as { value: { observerId: string } }).value.observerId)
    expect(receivers).toContain('character:player')
    expect(receivers).not.toContain('character:friend')
    expect(calls.filter(call => call.stage === 'back-talk' && call.actor === 'character:friend')).toHaveLength(0)

    const returnedState = await submit('return', '/act move {"locationId":"location:front-room"}')
    expect(currentLocation(events(), 'character:player')).toBe('location:front-room')
    expect(currentLocation(events(), 'character:companion')).toBe('location:back-room')
    expect(currentEntityState(events(), 'entity:brass-key')?.holderId).toBe('character:companion')
    expect(returnedState.world.currentScene).toMatchObject({
      locationId: 'location:front-room',
      locationName: '前室',
      presentNpcNames: ['留守者'],
      recipients: [{ id: 'character:friend', name: '留守者' }],
    })
    const returnViews = moveViews('character:player', 'location:front-room')
    expect(returnViews.get('character:player')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:back-room',
      toLocationId: 'location:front-room',
    })
    expect(returnViews.get('character:companion')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:back-room',
    })
    expect(returnViews.get('character:friend')).toEqual({
      characterId: 'character:player',
      toLocationId: 'location:front-room',
    })
    const returnStimulus = (actor: string) =>
      calls
        .find(call => call.stage === 'return' && call.actor === actor && !call.continuation)
        ?.stimulus.find(value => value.content.actionType === 'move' && value.content.actorId === 'character:player')
        ?.content.movement
    expect(returnStimulus('character:friend')).toEqual({
      characterId: 'character:player',
      toLocationId: 'location:front-room',
    })
    expect(returnStimulus('character:companion')).toEqual({
      characterId: 'character:player',
      fromLocationId: 'location:back-room',
    })

    const beforeClaim = events().filter(event => event.eventType === 'entity.transferred').length
    expect(calls.every(call => call.history.every(entry => entry.kind === 'observed' || entry.kind === 'self'))).toBe(
      true,
    )
    await submit('claim', '/act speak {"text":"我说钥匙已经交给留守者了，但这只是我的说法。"}')
    expect(events().filter(event => event.eventType === 'entity.transferred')).toHaveLength(beforeClaim)
    expect(currentEntityState(events(), 'entity:brass-key')?.holderId).toBe('character:companion')
  } finally {
    if (runtime !== undefined) await runtime.close()
    await new Promise<void>(done => server.close(() => done()))
    rmSync(root, { recursive: true, force: true })
  }
}, 45_000)
