import { useModelInput } from '../support/decision-inputs.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, expectTypeOf, it, onTestFinished } from 'vitest'
import { hostApiCompatible, HOST_API_VERSION, type CharacterLoopSubmission } from '@perspectra/sdk'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { fakeModels, startFakeProvider } from '../support/fake-provider.ts'
import { packFixture } from '../support/pack-fixture.ts'

const inputFromWire = useModelInput()

const example = (id: string) => resolve('examples/host-plugins', id + '.mjs')

it('makes the actual multi-step submission flags available to typed loop authors', () => {
  type Keys = 'readStep' | 'exhausted' | 'controlledAttempts' | 'needsDecision' | 'endTurn'
  expectTypeOf<Pick<CharacterLoopSubmission, Keys>>().toEqualTypeOf<{
    readonly readStep?: boolean
    readonly exhausted?: boolean
    readonly controlledAttempts?: number
    readonly needsDecision?: boolean
    readonly endTurn?: boolean
  }>()
})

it.each([
  'single-action-loop',
  'impulsive-scheduler',
  'unity-observatory',
  'unity-bridge-lab',
  'receipt-lab',
  'rpg-maker-bridge',
])('declares the first API with the required capability on %s', async id => {
  const { hostApi } = await import(/* @vite-ignore */ pathToFileURL(example(id)).href)
  expect(hostApiCompatible(hostApi, '2.12')).toBe(false)
  expect(hostApiCompatible(hostApi, '2.13')).toBe(true)
  expect(hostApiCompatible(hostApi, HOST_API_VERSION)).toBe(true)
  expect(hostApiCompatible('2.0')).toBe(true)
  expect(hostApiCompatible('2.12')).toBe(true)
  expect(hostApiCompatible('3.0')).toBe(false)
})

async function start(id: string, pack: string, answer: Parameters<typeof startFakeProvider>[1], native: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'sdk-example-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const plugins = await loadHostPlugins([{ id, path: example(id), enabled: true, nativeAllowed: true, config: {} }])
  onTestFinished(() => plugins.close())
  expect(plugins.skipped).toEqual([])
  const server = await startFakeProvider('openai', answer)
  onTestFinished(server.close)
  const runtime = await WorldHostRuntime.create({
    dataDirectory: root,
    packPath: packFixture(pack),
    models: native
      ? fakeModels(server.endpoint, 'openai', 'fixture', 'fixture-key', 'official')
      : fakeModels(server.endpoint),
    plugins: plugins.seams,
    serialScheduling: true,
    stagedAutonomy: true,
  })
  onTestFinished(() => runtime.close())
  return { runtime, calls: server.calls }
}

it('continues the example loop after a real authorized query and publishes the answer', async () => {
  const seen: boolean[] = []
  const { runtime } = await start(
    'single-action-loop',
    'prototype-g1',
    call => {
      if (inputFromWire(call.body).context.character.characterId !== 'character:companion') return { text: 'abstain' }
      const received = (call.body.messages as { role: string }[]).some(message => message.role === 'tool')
      seen.push(received)
      return received
        ? { calls: [{ name: 'express', args: { segments: [{ type: 'speech', text: '查到了。' }], endTurn: true } }] }
        : { calls: [{ name: 'recall_observations', args: { limit: 1 } }] }
    },
    true,
  )
  const state = await runtime.submit('还记得吗？')
  expect(state.error).toBeFalsy()
  expect(seen).toEqual([false, true])
  expect(state.transcript.some(row => !row.player && row.text.includes('查到了'))).toBe(true)
})

it('dispatches an off-scene nomination once through the current scheduler API', async () => {
  const actors: string[] = []
  const { runtime } = await start(
    'impulsive-scheduler',
    'autonomy-scheduling',
    call => {
      actors.push(inputFromWire(call.body).context.character.characterId)
      return { tool: { decision: 'abstain' } }
    },
    false,
  )
  const state = await runtime.submit('你好')
  expect(state.error).toBeFalsy()
  expect(actors.filter(id => id === 'character:friend')).toEqual(['character:friend'])
})
