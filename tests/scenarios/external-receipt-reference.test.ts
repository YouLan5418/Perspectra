import { Context } from '@deepseek-ai/cordis'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { HostCapabilities, type CapabilityWorld } from '../../apps/host/src/host-capabilities.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { writeFixture } from '../fixtures/world-source.ts'
import { startDecisionStub } from '../support/decision-inputs.ts'

const actor = 'character:companion'
const friend = 'character:friend'
const wait = { actionType: 'interact', parameters: { definitionRef: { id: 'host:wait', version: 1 } } } as const
const reference = /请求\s*#\s*([a-f0-9]{12,16})\b/iu
type Entry = {
  kind?: string
  content?: { content?: { resultDescription?: string; eventNotice?: string; externalObservationType?: string } }
}
type Window = 'history' | 'priorDeltas' | 'deltas'
type Prompt = Partial<Record<Window, Entry[]>> & { stimulus?: { observation?: string }[] }

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture(frozen: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'receipt-reference-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  const packPath = join(root, 'pack')
  writeFixture(packPath, 'plugin-capabilities-demo')
  const path = join(packPath, 'plugins.json')
  const declaration = JSON.parse(readFileSync(path, 'utf8'))
  declaration.modules[0].characters.push(friend)
  declaration.modules[0].capabilities[0].asyncReceipts = [{ method: 'queue', wakeCharacter: true }]
  writeFileSync(path, JSON.stringify(declaration))

  const context = new Context()
  cleanup.push(async () => {
    await context.fiber.dispose()
  })
  const capabilities = new HostCapabilities(context)
  const issued: string[] = []
  let device!: CapabilityWorld
  const method = { arguments: { type: 'object' }, result: { type: 'object' }, effect: 'external' } as const
  capabilities.register({
    id: 'demo-device',
    version: '0.1.0',
    methods: { confirm: method, queue: method },
    open: async world => {
      device = world
      return {
        invoke: async (name, _args, owner, _signal, actionId) => {
          if (name !== 'queue' || owner !== actor || !actionId) throw new Error('unexpected external action')
          issued.push(actionId)
          return { completion: 'queued', data: {} }
        },
        close: async () => {},
      }
    },
  })

  const model = await startDecisionStub()
  cleanup.push(() => model.close())
  const calls: { owner: string; input: WorldJsonObject }[] = []
  let queue = false
  model.decide = (owner, input) => {
    calls.push({ owner, input })
    if (!queue || owner !== actor) return { decision: 'abstain' }
    queue = false
    if (frozen) {
      const groups = (input.context as WorldJsonObject).affordances as { options?: [number, string][] }[]
      const choice = groups.flatMap(group => group.options ?? []).find(([, label]) => label === '排队请求设备')?.[0]
      if (!choice) throw new Error('missing queue choice')
      return { decision: 'perform', actionType: 'interact', parameters: { choice, arguments: {} } }
    }
    return {
      decision: 'perform',
      actionType: 'interact',
      parameters: {
        bindingId: 'status',
        definitionRef: { id: 'status:greetings-queue', version: 1 },
        targetRef: { kind: 'character', id: actor },
        arguments: {},
      },
    }
  }
  const runtime = await WorldHostRuntime.create({
    dataDirectory: join(root, 'data'),
    packPath,
    capabilities,
    models: model.models,
    ...(frozen && { frozenContext: { softLimitTokens: 30000 } }),
  })
  cleanup.push(() => runtime.close())
  for (let i = 0; i < 2; i++) {
    queue = true
    await device.requestCharacter(actor)
  }
  expect(issued).toHaveLength(2)
  expect(issued[0]).not.toBe(issued[1])
  return { runtime, calls, issued, device }
}

it.each([false, true])(
  'pairs two private queues with their reverse-order, textless receipts exactly once (frozen=%s)',
  async frozen => {
    const { runtime, calls, issued, device } = await fixture(frozen)
    const receipts = [
      { actionId: issued[1]!, outcome: 'not-executed', wakeCharacter: true },
      { actionId: issued[0]!, outcome: 'applied', wakeCharacter: true },
    ] as const
    const before = calls.length
    for (const receipt of receipts) {
      await expect(device.submitActionReceipt!(receipt)).resolves.toMatchObject({ admission: 'accepted' })
    }
    expect(calls).toHaveLength(before)
    const first = await runtime.perform(wait)
    const wakes = calls.slice(before)
    expect(wakes.map(call => call.owner)).toEqual([actor, actor])
    const focused = wakes.map(({ input }) => {
      const context = input.context as Prompt
      expect(context.stimulus).toHaveLength(1)
      const pointer = context.stimulus![0]!.observation
      const match = /^context\.(history|priorDeltas|deltas)\[(\d+)\]$/u.exec(pointer ?? '')
      expect(match).not.toBeNull()
      const row = context[match![1] as Window]![Number(match![2])]
      expect(row?.kind).toBe('observed')
      expect(row?.content?.content?.externalObservationType).toBe('perspectra.action-receipt@1')
      return row!.content!.content!.eventNotice!
    })
    expect(focused).toEqual([expect.stringContaining('未执行'), expect.stringContaining('确认完成')])

    for (const receipt of receipts) {
      await expect(device.submitActionReceipt!(receipt)).resolves.toMatchObject({ admission: 'duplicate' })
    }
    const second = await runtime.perform(wait)
    expect(calls).toHaveLength(before + 2)
    expect(issued).toHaveLength(2)
    await device.requestCharacter(friend)
    expect(calls.at(-1)?.owner).toBe(friend)
    const others = JSON.stringify([first.transcript, second.transcript, calls.at(-1)!.input])
    expect(others).not.toMatch(/已排队|perspectra\.action-receipt@1|外部权威确认/u)
    expect(others).not.toMatch(reference)
    for (const id of issued) expect(JSON.stringify(calls)).not.toContain(id)

    const window = wakes.at(-1)!.input.context as Prompt
    const rows = [...(window.history ?? []), ...(window.priorDeltas ?? []), ...(window.deltas ?? [])]
    const content = rows.filter(row => row.kind === 'observed').map(row => row.content?.content)
    const queued = content.flatMap(row => (row?.resultDescription?.includes('已排队') ? [row.resultDescription] : []))
    expect(queued).toHaveLength(2)
    expect(
      content.flatMap(row => (row?.externalObservationType === 'perspectra.action-receipt@1' ? [row.eventNotice] : [])),
    ).toEqual(focused)
    const refs = queued.map(text => reference.exec(text)?.[1])
    expect(refs).toEqual([expect.any(String), expect.any(String)])
    expect(refs[0]).not.toBe(refs[1])
    expect(focused.map(text => reference.exec(text)?.[1])).toEqual([refs[1], refs[0]])
  },
  60_000,
)
