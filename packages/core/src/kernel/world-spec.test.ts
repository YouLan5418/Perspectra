import { describe, expect, it } from 'vitest'
import { characterInteractionManifestRegistries } from './world-spec.ts'
import { isRuntimeEvent } from '../store/runtime-events.ts'

describe('characterInteractionManifestRegistries', () => {
  it('keeps v1 runtime records out of the frozen manifest and rejects other versions and payloads', () => {
    const names = characterInteractionManifestRegistries().events.definitions.map(row => row.name)
    const turn = { eventType: 'player-turn.recorded', eventVersion: 1, data: { round: 0, pause: true } }
    const external = {
      eventType: 'external-action.recorded',
      eventVersion: 1,
      data: {
        kind: 'queued',
        actionId: 'a',
        branchId: 'main',
        actorId: 'p',
        operation: 'send',
        capability: 'phone',
        version: '1',
        method: 'send',
      },
    }
    for (const event of [turn, external]) {
      expect(names).not.toContain(event.eventType)
      expect(isRuntimeEvent(event)).toBe(true)
      expect(() => isRuntimeEvent({ ...event, eventVersion: 2 })).toThrow(TypeError)
      expect(() => isRuntimeEvent({ ...event, data: {} })).toThrow(TypeError)
      expect(() => isRuntimeEvent({ ...event, data: { ...event.data, extra: true } })).toThrow(TypeError)
    }
    expect(isRuntimeEvent({ ...turn, eventType: 'unknown.recorded' })).toBe(false)
    expect(() => isRuntimeEvent({ ...external, data: { ...external.data, kind: 'other' } })).toThrow(TypeError)
    expect(() => isRuntimeEvent({ ...turn, data: { round: -1 } })).toThrow(TypeError)
  })

  it('registers status.updated for character worlds', () => {
    const events = characterInteractionManifestRegistries().events.definitions
    expect(events.map(definition => definition.name)).toEqual(
      expect.arrayContaining(['activity.updated', 'status.updated']),
    )
    expect(events.find(definition => definition.name === 'status.updated')?.version).toBe(1)
  })
})
