import { packFixture } from '../support/pack-fixture.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { carrierClient } from '../support/carrier-client.ts'
import { startCarrierObservatory } from '../../examples/unity-carrier-bridge/observatory-demo.ts'

const player = 'character:player'
const label = '校准黄铜反光镜'
const id = 'unity-observatory'
const version = '0.1.0'

it('refreshes issued options without new ticks, rejects stale inputs, and pins an admitted queue while the menu changes', async () => {
  const lab = await startCarrierObservatory({ template: packFixture('observatory'), menu: true, menuTtlMs: 3200 })
  const db = new DatabaseSync(lab.databasePath, { readOnly: true })
  try {
    const connection = (await carrierClient(lab.grant, lab.carrierToken, {
      hello: { capabilities: [id + '@' + version] },
    }))!
    const ready = await connection.wait('session.ready')
    const capability = (ready.capabilities as { deviceScope: string }[])[0]
    const device = { capabilityId: id, version, deviceScope: capability!.deviceScope }
    const activeChoice = async () => (await lab.playerView()).actions.find(row => row.label === label)
    const initial = (await lab.playerView()).actions.find(row => row.label === '开始 修复雾港航标')
    expect(initial).toBeDefined()
    const input = (inputId: string, optionId: string, skill?: string) =>
      connection.send({
        type: 'player.input',
        id: inputId,
        inputId,
        kind: 'perform',
        payload: { optionId, ...(skill ? { arguments: { skill } } : {}) },
      })
    const head = () => db.prepare('SELECT max(seq) AS head FROM events').get()?.head
    input('start', initial!.id)
    await connection.wait('player.result', row => row.id === 'start' && row.committed === true)
    const initialHead = head()
    expect(await activeChoice()).toBeUndefined()
    const { contextGeneration } = await connection.wait(
      'capability.context_scope',
      row => row.deviceScope === device.deviceScope && typeof row.contextGeneration === 'string',
    )
    const push = async (revision: number, skills: string[]) => {
      connection.send({
        type: 'capability.context',
        id: 'menu-' + revision,
        ...device,
        contextGeneration,
        key: 'battle-menu',
        characterId: player,
        revision,
        value: { skills, secret: 'ephemeral-should-not-be-recorded' },
      })
      expect(await connection.wait('capability.context_ack', row => row.id === 'menu-' + revision)).toMatchObject({
        admission: 'accepted',
      })
    }
    await push(1, ['align'])
    const first = (await activeChoice())!
    expect(first).toBeDefined()
    expect(head()).toBe(initialHead)
    await push(2, ['align'])
    const second = (await activeChoice())!
    expect(second.id).not.toBe(first.id)
    input('stale-issuance', first.id, 'align')
    expect(await connection.wait('player.ack', row => row.id === 'stale-issuance')).toMatchObject({
      status: 'rejected',
    })
    expect(connection.frames.some(frame => frame.type === 'capability.invoke')).toBe(false)
    await vi.waitFor(async () => expect(await activeChoice()).toBeUndefined(), { timeout: 6000, interval: 100 })
    expect(head()).toBe(initialHead)
    await push(3, ['reflect'])
    const selected = (await activeChoice())!
    input('started-reflect', selected.id, 'reflect')
    const invocation = await connection.wait('capability.invoke')
    expect(invocation).toMatchObject({
      method: 'align',
      arguments: { skill: 'reflect' },
      expectedContext: [
        { key: 'battle-menu', characterId: player, revision: 3, contextGeneration, validForMs: expect.any(Number) },
      ],
    })
    // The connected device state changes while the original request awaits its queued reply.
    // It has not applied the physical effect; later it will send a definite negative result.
    await push(4, [])
    expect(await activeChoice()).toBeUndefined()
    connection.send({
      type: 'capability.result',
      id: invocation.id,
      ...device,
      completion: 'queued',
      data: { queued: true },
    })
    expect(await connection.wait('player.result', row => row.id === 'started-reflect')).toMatchObject({
      committed: true,
      state: 'complete',
    })
    const actionId = invocation.actionId
    connection.send({
      type: 'capability.receipt',
      id: 'no-longer-valid',
      ...device,
      receipt: { actionId, outcome: 'not-executed', text: 'Device menu changed before execution.' },
    })
    expect(await connection.wait('capability.receipt_ack')).toMatchObject({
      admission: 'accepted',
      settlement: 'settled',
    })
    expect(db.prepare('SELECT dispatch, settlement FROM external_action_intents').all()).toEqual([
      { dispatch: 'terminal', settlement: 'settled' },
    ])
    expect(JSON.stringify(db.prepare('SELECT data_json FROM events').all())).not.toContain(
      'ephemeral-should-not-be-recorded',
    )
  } finally {
    db.close()
    await lab.close()
  }
}, 30000)
