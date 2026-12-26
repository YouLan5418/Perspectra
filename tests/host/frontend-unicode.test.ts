import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { frontendActionRequest } from '@perspectra/frontend'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { readTailSelection } from '../../apps/host/src/tail-storage.ts'
import { packFixture } from '../support/pack-fixture.ts'

async function inWorld(pack: string, run: (actions: FrontendActions, root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'frontend-unicode-'))
  const model = new ScriptedModel()
  try {
    const runtime = await WorldHostRuntime.create({
      packPath: packFixture(pack),
      dataDirectory: root,
      models: model.models,
      composition: assembleRoleplay({ llmTransport: model.provider }),
    })
    try {
      await run(new FrontendActions(runtime), root)
    } finally {
      await runtime.close()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
const request = (operation: string, payload: unknown, id: string) =>
  frontendActionRequest({ requestId: 'r:' + id, actionId: 'a:' + id, operation, payload })

it('preserves plain input and treats slash-prefixed speech as a literal through retry and tail replay', async () => {
  await inWorld('prototype-g1', async (actions, root) => {
    const plain = '汉字\u2028句中\u2029分段'
    const first = await actions.perform(request('speak', { text: plain }, 'plain'))
    expect(first.history.some(row => row.player && row.text === plain)).toBe(true)
    expect(readTailSelection(root)?.tail?.input).toEqual({ text: plain })
    const text = '/move location:back-room\u2028只是台词\u2029并未移动'
    const speech = request('speak', { text }, 'literal')
    const reply = await actions.perform(speech)
    expect(actions.actionResult(speech.actionId)).toMatchObject({ state: 'complete', committed: true })
    expect(reply.scene?.locationName).toBe('前室')
    expect(reply.history.filter(row => row.player && row.text === text)).toHaveLength(1)
    const retry = await actions.perform({ ...speech, requestId: 'r:again' })
    expect(retry.history).toEqual(reply.history)
    const replay = await actions.perform(request('regenerate', { tailId: reply.tailRound?.id }, 'replay'))
    expect(replay.scene?.locationName).toBe('前室')
    expect(replay.history.filter(row => row.player && row.text === text)).toHaveLength(1)
  })
}, 30000)

it('commits scoped speech and narration containing JS line separators as parts of the same move turn', async () => {
  await inWorld('prototype-g1', async (actions, root) => {
    const move = (await actions.view()).actions.find(row => row.target?.id === 'location:back-room')
    expect(move).toBeDefined()
    const text = '大家\u2028稍等',
      narration = '抬手\u2029示意'
    const combined = request(
      'perform',
      { optionId: move!.id, order: 'before', say: { text, narration, scope: 'scene_public' } },
      'move',
    )
    const reply = await actions.perform(combined)
    expect(reply.scene?.locationName).toBe('后室')
    const source = JSON.stringify(reply.history.filter(row => row.player))
    expect(source).toContain(text)
    expect(source).toContain(narration)
    expect(readTailSelection(root)?.tail?.input).toMatchObject({
      texts: [expect.stringContaining(text), expect.stringContaining('location:back-room')],
    })
  })
}, 30000)

it('delivers the same scoped literal inside an active activity without interpreting its slash prefix', async () => {
  await inWorld('launcher-demo', async actions => {
    const start = (await actions.view()).actions.find(row => row.label.startsWith('开始 '))
    expect(start).toBeDefined()
    const active = await actions.perform(request('perform', { optionId: start!.id }, 'start'))
    expect(active.activity?.active).toBe(true)
    const text = '/status move {}\u2029台词\u2028结束'
    const speech = request('speak', { text, scope: 'scene_public' }, 'active')
    const reply = await actions.perform(speech)
    expect(actions.actionResult(speech.actionId)).toMatchObject({ state: 'complete', committed: true })
    expect(reply.activity?.id).toBe(active.activity?.id)
    expect(reply.history.filter(row => row.player && row.text === text)).toHaveLength(1)
  })
}, 30000)

it('parses standalone legacy /act input as one JSON value, keeping command-like content literal', async () => {
  await inWorld('prototype-g1', async actions => {
    const text = '甲\u2028/act move {"locationId":"location:back-room"}\u2029乙'
    const line = '/act speak ' + JSON.stringify({ text, scope: 'scene_public' })
    const state = await actions.runtime.submit(line, 'direct:line')
    expect(state.debug.lastPlayerIntent).toBe('command')
    expect(state.world.currentScene?.locationName).toBe('前室')
    expect(state.transcript.filter(row => row.player && row.text === text)).toHaveLength(1)
    const rejected = await actions.runtime.submit(line + '\u2028/move location:back-room', 'direct:extra')
    expect(rejected.debug.lastPlayerIntent).toBe('clarification')
    expect(rejected.world.currentScene?.locationName).toBe('前室')
    expect(rejected.transcript).toEqual(state.transcript)
    // The admission check rejects raw LF before command parsing.
    await expect(actions.runtime.submit(line + '\n/move location:back-room', 'direct:lf')).rejects.toThrow(
      'ASCII control characters',
    )
    const current = await actions.runtime.state()
    expect(current.world.currentScene?.locationName).toBe('前室')
    expect(current.transcript).toEqual(state.transcript)
  })
}, 30000)

it.each([
  ['LF', '一行\n二行'],
  ['TAB', '前项\t后项'],
])(
  'preserves unscoped speech with %s via the normal Host and regeneration',
  async (key, text) => {
    await inWorld('prototype-g1', async actions => {
      const speech = request('speak', { text }, key)
      const reply = await actions.perform(speech)
      expect(actions.actionResult(speech.actionId)).toMatchObject({ state: 'complete', committed: true })
      expect(reply.history.filter(row => row.player && row.text === text)).toHaveLength(1)
      const replay = await actions.perform(request('regenerate', { tailId: reply.tailRound?.id }, 'again'))
      expect(replay.history.filter(row => row.player && row.text === text)).toHaveLength(1)
    })
  },
  30000,
)
