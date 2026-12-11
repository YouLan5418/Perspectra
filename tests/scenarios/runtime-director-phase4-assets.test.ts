import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { isJsonObject } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { greenhouseNpc, greenhouseRetirement } from '../../examples/runtime-creation/greenhouse.ts'
import { greenhousePhase3Batch } from '../../examples/runtime-creation/greenhouse-festival.ts'
import {
  approvedPortrait,
  approveLabel,
  assetLab,
  identity,
  missingId,
  portraitId,
  portraitDigest,
} from '../../examples/runtime-creation/phase4-demo.ts'
import { carrierClient } from '../support/carrier-client.ts'
import { attachChrome } from '../support/director-browser.ts'

type Lab = Awaited<ReturnType<typeof assetLab>>
type Session = Awaited<ReturnType<Lab['open']>>
type Transport = Awaited<ReturnType<Lab['carrier']>>
type Peer = NonNullable<Awaited<ReturnType<typeof carrierClient>>>
const browser = process.env.PERSPECTRA_DIRECTOR_CHROME_EXE
const png = Buffer.from(approvedPortrait()[0]!.png).toString('base64')

async function publish(session: Session, proposal: object = greenhousePhase3Batch) {
  const call = async (op: string, data: object) => {
    const response = await fetch(session.review.origin + '/review/v1/' + op, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + session.ownerToken, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    return result
  }
  const { ticket } = await call('prepare', { proposal })
  expect((await call('confirm', { ticket })).status).toBe('loaded')
}

async function action(session: Session, label: string) {
  const choice = (await session.frontend.view()).actions.find(a => a.label === label)
  expect(choice, label).toBeDefined()
  const r = await fetch(session.playerOrigin + '/frontend-api/v1/action', {
    method: 'POST',
    headers: { 'x-playtest-token': session.token, 'content-type': 'application/json' },
    body: JSON.stringify({
      requestId: randomUUID(),
      actionId: randomUUID(),
      operation: 'perform',
      payload: { optionId: choice!.id },
    }),
  })
  expect(r.status, (await r.text()).slice(0, 300)).toBe(200)
}

const connected = async (transport: Transport) =>
  (await carrierClient(transport.grant, transport.token, { hello: { capabilities: [identity] } }))!
const credentials = (frame: Record<string, unknown>) => ({
  capabilityId: frame.capabilityId,
  version: frame.version,
  deviceScope: frame.deviceScope,
})
async function ready(peer: Peer) {
  const connection = await peer.wait('session.ready')
  return (connection.capabilities as Record<string, unknown>[])[0]!
}
async function queue(session: Session, peer: Peer, completion: 'queued' | 'completed' = 'queued') {
  const actionPending = action(session, approveLabel)
  const invoke = await peer.wait('capability.invoke', row => !seen.has(row))
  seen.add(invoke)
  peer.send({ type: 'capability.result', id: invoke.id, ...credentials(invoke), completion, data: {} })
  await actionPending
  expect(session.runtime.externalActionLedger().find(a => a.actionId === invoke.actionId)?.dispatch).toBe(
    completion === 'queued' ? 'queued' : 'terminal',
  )
  return invoke
}
const seen = new WeakSet<object>()
async function terminal(
  peer: Peer,
  invoke: Record<string, unknown>,
  id = portraitId,
  outcome: 'applied' | 'not-executed' = 'applied',
) {
  const receiptId = randomUUID()
  const receipt = { actionId: invoke.actionId, outcome, ...(outcome === 'applied' ? { data: { assetId: id } } : {}) }
  peer.send({ type: 'capability.receipt', id: receiptId, ...credentials(invoke), receipt })
  return peer.wait('capability.receipt_ack', row => row.id === receiptId)
}
function proof(session: Session) {
  const store = new WorldStore(join(session.runtime.dataDirectory, 'world.sqlite'))
  try {
    return store.readEvents(session.runtime.address).flatMap(ev => {
      if (ev.eventType !== 'world.tick-advanced') return []
      const authority = store.readRoundAuthority(session.runtime.address, ev.transactionId)?.authority
      return authority && isJsonObject(authority.directorAsset) ? [authority.directorAsset] : []
    })
  } finally {
    store.close()
  }
}
async function blank(session: Session) {
  expect((await session.frontend.view()).directorPortrait).toBeUndefined()
}

it('reconciles only the original queued receipt, restores one immutable reference and fences offstage and sibling views', async () => {
  const lab = await assetLab()
  try {
    const beforeDevice = await lab.open('save', false, approvedPortrait(), true)
    await publish(beforeDevice)
    await action(beforeDevice, '前往 旧温室')
    await blank(beforeDevice)
    const node = await beforeDevice.runtime.saveNode('设备尚未安装的温室')
    restoreStoryNode(beforeDevice.runtime.dataDirectory, node.id, join(lab.root, 'sibling'), node.packHash)
    await beforeDevice.runtime.close()

    const host = await lab.open()
    let current = host
    const transport = await lab.carrier(host, () => current.runtime)
    const old = await connected(transport)
    const pair = await ready(old)
    expect(pair.online).toBe(true)
    const initial = await old.wait('view.snapshot')
    expect(initial.view).not.toHaveProperty('directorPortrait')
    expect(host.runtime.supportsHistoryRestore()).toBe(false)
    const invoke = await queue(host, old)
    await blank(host)
    expect(proof(host)).toEqual([])
    await action(host, '前往 前室') // unrelated gameplay is still possible
    await expect(host.runtime.saveNode('不能择时回滚设备')).rejects.toThrow(/外部状态配对|不能|不支持/u)
    old.socket.close()
    await old.close
    await transport.grant.close()
    await host.runtime.close()

    const recovered = await lab.open()
    current = recovered
    const recoveredGateway = await lab.carrier(recovered, () => current.runtime)
    await carrierClient(recoveredGateway.grant, recoveredGateway.token, {
      headers: { 'X-Perspectra-Instance': transport.grant.instanceId },
      expectDenied: true,
    })
    const next = await connected(recoveredGateway)
    expect((await ready(next)).deviceScope).toBe(pair.deviceScope)
    expect(await terminal(next, invoke)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
    await blank(recovered)
    const awarded = proof(recovered)
    expect(awarded).toMatchObject([
      {
        version: 1,
        assetId: portraitId,
        characterId: greenhouseNpc,
        sha256: portraitDigest,
        actionId: invoke.actionId,
      },
    ])
    expect(JSON.stringify(awarded)).not.toContain(png)
    await action(recovered, '前往 旧温室')
    expect((await recovered.frontend.view()).directorPortrait).toEqual({ characterId: greenhouseNpc, png })
    expect(await terminal(next, invoke)).toMatchObject({ admission: 'duplicate', settlement: 'settled' })
    expect(next.frames.filter(row => row.type === 'capability.invoke')).toEqual([])
    expect(proof(recovered)).toEqual(awarded)
    expect(JSON.stringify(next.frames)).not.toContain(png)

    await recovered.runtime.close()
    const missingOnReopen = await lab.open('save', true, [])
    expect(proof(missingOnReopen)).toEqual(awarded)
    await blank(missingOnReopen)
    await missingOnReopen.runtime.close()
    const resumed = await lab.open()
    expect((await resumed.frontend.view()).directorPortrait).toEqual({ characterId: greenhouseNpc, png })
    const sibling = await lab.open('sibling')
    await blank(sibling)
    expect(proof(sibling)).toEqual([])
    current = sibling
    await next.close
    await carrierClient(recoveredGateway.grant, recoveredGateway.token, { expectDenied: true })
    const unrelated = await connected(await lab.carrier(sibling))
    expect((await ready(unrelated)).deviceScope).not.toBe(pair.deviceScope)
    const deniedId = randomUUID()
    unrelated.send({
      type: 'capability.receipt',
      id: deniedId,
      ...credentials(invoke),
      receipt: { actionId: invoke.actionId, outcome: 'applied', data: { assetId: portraitId } },
    })
    expect(await unrelated.wait('protocol.error', row => row.id === deniedId)).toMatchObject({
      code: 'device-not-bound',
    })
    expect(await terminal(unrelated, { ...invoke, deviceScope: (await ready(unrelated)).deviceScope })).toMatchObject({
      admission: 'unavailable',
    })
    await blank(sibling)
  } finally {
    await lab.close()
  }
}, 80_000)

it('keeps placeholder for missing composition bytes, missing receipt outcome or a wrong static registration', async () => {
  const lab = await assetLab()
  try {
    const host = await lab.open('missing', true, [{ id: portraitId, png: new Uint8Array([1, 2, 3]) }])
    await publish(host)
    await action(host, '前往 旧温室')
    const peer = await connected(await lab.carrier(host))
    await ready(peer)
    const invoke = await queue(host, peer)
    expect(await terminal(peer, invoke)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
    await blank(host)
    expect(proof(host)).toEqual([])
    await action(host, '开始 园艺值班簿')
    await action(host, '阅读线索')
    await blank(host)
    const normal = await lab.open('bad-receipt')
    await publish(normal)
    await action(normal, '前往 旧温室')
    const native = await connected(await lab.carrier(normal))
    const unknown = await queue(normal, native)
    const inappropriate = randomUUID()
    native.send({
      type: 'capability.receipt',
      id: inappropriate,
      ...credentials(unknown),
      receipt: {
        actionId: unknown.actionId,
        outcome: 'applied',
        text: '普通说明也不得进入素材回执。',
        data: { assetId: portraitId },
      },
    })
    const refused = await native.wait('capability.receipt_ack', row => row.id === inappropriate)
    expect(refused.admission).not.toBe('accepted')
    expect(normal.runtime.externalActionLedger().find(row => row.actionId === unknown.actionId)?.dispatch).toBe(
      'queued',
    )
    expect(await terminal(native, unknown, missingId)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
    const denied = await queue(normal, native)
    expect(await terminal(native, denied, portraitId, 'not-executed')).toMatchObject({
      admission: 'accepted',
      settlement: 'settled',
    })
    expect(proof(normal)).toEqual([])
    await blank(normal)
  } finally {
    await lab.close()
  }
}, 75_000)

it.skipIf(!browser)(
  'shows a newly decoded PNG in the real Web stage without reloading the page; retirement removes it',
  async () => {
    const lab = await assetLab()
    let chrome: Awaited<ReturnType<typeof attachChrome>> | undefined
    try {
      const session = await lab.open()
      await publish(session)
      await action(session, '前往 旧温室')
      chrome = await attachChrome(browser!, join(lab.root, 'browser'))
      const page = chrome
      await chrome.request('Page.navigate', { url: session.playerOrigin + '/#token=' + session.token })
      const context = await vi.waitFor(
        async () => {
          for (const ctx of page.contexts.values()) {
            const found = await page
              .evaluate(
                ctx,
                '!!document.querySelector(".portrait[data-character-id=\\"character:director-greenhouse-guide\\"]")',
              )
              .catch(() => false)
            if (found) return ctx
          }
          throw new Error('in-scene placeholder not yet mounted')
        },
        { timeout: 8_000 },
      )
      const evaluate = (js: string) => page.evaluate(context, js)
      const before = await evaluate('performance.timeOrigin')
      expect(await evaluate('!!document.querySelector("[data-director-portrait]")')).toBe(false)
      const peer = await connected(await lab.carrier(session))
      const invoke = await queue(session, peer)
      expect(await terminal(peer, invoke)).toMatchObject({ admission: 'accepted', settlement: 'settled' })
      await vi.waitFor(
        async () => {
          expect(await evaluate('document.querySelector("[data-director-portrait]")?.naturalWidth')).toBe(64)
        },
        { timeout: 9_000 },
      )
      expect(await evaluate('performance.timeOrigin')).toBe(before)
      await publish(session, greenhouseRetirement)
      await blank(session)
      await vi.waitFor(
        async () => {
          expect(await evaluate('!!document.querySelector("[data-director-portrait]")')).toBe(false)
        },
        { timeout: 9_000 },
      )
      expect(proof(session)).toHaveLength(1)
      await action(session, '前往 前室')
      expect((await session.frontend.view()).actions.map(a => a.label)).not.toContain('前往 旧温室')
    } finally {
      await chrome?.close()
      await lab.close()
    }
  },
  70_000,
)
