import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { brandId, type StoredWorldEvent } from '@perspectra/sdk/contracts'
import { playerViewPatch } from '@perspectra/frontend'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { playerMessages } from '../../apps/host/src/runtime/player-transcript.ts'
import { packFixture } from '../support/pack-fixture.ts'

it('reuses the public prefix through a real activity receipt and the next lines of speech', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'readout-delta-'))
  const model = new ScriptedModel()
  try {
    const runtime = await WorldHostRuntime.create({
      packPath: packFixture('launcher-demo'),
      dataDirectory,
      models: model.models,
      composition: assembleRoleplay({ llmTransport: model.provider }),
    })
    try {
      const actions = new FrontendActions(runtime)
      await runtime.submit('轮到我之前。')
      const initial = await actions.view()
      const before = initial.history.find(line => line.text === '轮到我之前。')
      expect(before).toBeDefined()
      const started = await runtime.activityAction({
        activityId: null,
        revision: 0,
        operation: 'start',
        parameters: {},
        requestId: 'start',
      })
      const first = await runtime.submit('再想一想。')
      const next = await actions.view()
      expect(next.history.some(line => line.text === '再想一想。')).toBe(true)
      const second = await runtime.submit('想好了。')
      const final = await actions.view()
      const oldRow = started.transcript.find(line => line.text === '轮到我之前。')
      expect(oldRow).toBeDefined()
      expect.soft(first.transcript.find(line => line.text === '轮到我之前。')).toBe(oldRow)
      expect.soft(second.transcript.find(line => line.text === '轮到我之前。')).toBe(oldRow)
      expect.soft((await actions.view()).history).toBe(final.history)
      expect.soft(final.history.find(line => line.text === '轮到我之前。')).toBe(before)
      const patch = playerViewPatch(next, final)
      expect(patch).not.toHaveProperty('history')
      expect(patch?.historyAppend).toEqual(final.history.slice(next.history.length))
      expect(final.history.at(-1)?.text).toBe('想好了。')
      expect(initial.history.some(line => line.text === '想好了。')).toBe(false)
    } finally {
      await runtime.close()
    }
  } finally {
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}, 30000)

const player = brandId('character:player', 'CharacterId')
const mailbox = (count: number, text: string) => {
  const rows = Array.from({ length: count }, (_, i) => ({
    seq: i + 1,
    eventType: 'character.speak',
    eventHash: 'sent-' + i,
    data: { scope: 'direct', medium: '短信', text, characterId: player, addresseeIds: ['character:companion'] },
  })) as unknown as StoredWorldEvent[]
  return playerMessages({ observations: [], characterId: player }, new Map(), player, rows)
}
it('limits the mailbox to the newest complete authorized messages even for tiny text', () => {
  const rows = mailbox(300, '早')
  expect(rows).toHaveLength(256)
  expect(rows[0]!.seq).toBe(45)
  expect(rows.at(-1)!.seq).toBe(300)
})
it('budgets escaped UTF-8 bytes without cutting a message in the middle', () => {
  const body = '雨'.repeat(1800) + '\n"'
  const rows = mailbox(50, body)
  expect(Buffer.byteLength(JSON.stringify(rows))).toBeLessThanOrEqual(128 * 1024)
  expect(rows.at(-1)).toMatchObject({ seq: 50, text: body })
  expect(rows.map(row => row.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => 51 - rows.length + i))
  const extra = mailbox(1, body)[0]!
  expect(Buffer.byteLength(JSON.stringify([extra, ...rows]))).toBeGreaterThan(128 * 1024)
})

it('keeps a held item linked to its latest pickup without rebuilding every old line', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'readout-custody-'))
  const model = new ScriptedModel()
  try {
    const runtime = await WorldHostRuntime.create({
      packPath: packFixture('status-market'),
      dataDirectory,
      models: model.models,
      composition: assembleRoleplay({ llmTransport: model.provider }),
    })
    try {
      const actions = new FrontendActions(runtime)
      const itemAction = async (label: string) => {
        const action = (await actions.view()).actions.find(row => row.label === label)
        expect(action).toBeDefined()
        await runtime.perform(action!.action)
        return actions.view()
      }
      const picked = await itemAction('拿起保温杯')
      const seq = picked.items!.find(item => item.id === 'entity:thermos')?.pickupResultSeq
      expect(seq).toEqual(expect.any(Number))
      const pickup = picked.history.find(row => row.seq === seq)
      expect(pickup).toMatchObject({ player: true, text: '保温杯 已交由玩家保管。' })
      await runtime.submit('拿稳了。')
      const next = await actions.view()
      expect(next.items!.find(item => item.id === 'entity:thermos')).toMatchObject({
        where: 'held',
        pickupResultSeq: seq,
      })
      expect.soft(next.history.find(row => row.seq === seq)).toBe(pickup)
      expect
        .soft(playerViewPatch(picked, next))
        .toMatchObject({ historyAppend: next.history.slice(picked.history.length) })
      expect.soft((await actions.view()).history).toBe(next.history)
      const dropped = await itemAction('放下保温杯')
      expect(dropped.items!.find(item => item.id === 'entity:thermos')?.pickupResultSeq).toBeUndefined()
      const again = await itemAction('拿起保温杯')
      const fresh = again.items!.find(item => item.id === 'entity:thermos')?.pickupResultSeq
      expect(fresh).toBeGreaterThan(seq!)
      expect(again.history.find(row => row.seq === fresh)).toMatchObject({ player: true, text: pickup!.text })
      expect.soft(again.history.find(row => row.seq === seq)).toBe(pickup)
      expect(picked.items!.find(item => item.id === 'entity:thermos')?.pickupResultSeq).toBe(seq)
    } finally {
      await runtime.close()
    }
  } finally {
    rmSync(dataDirectory, { recursive: true, force: true })
  }
}, 30000)
