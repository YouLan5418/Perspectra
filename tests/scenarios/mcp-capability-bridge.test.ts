import { packFixture } from '../support/pack-fixture.ts'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { brandId, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { AuthorizedSourceStore } from '@perspectra/core/memory'
import { labPluginSecret, noteUser, otherUser, setupLab } from '../../examples/mcp-capability-lab/setup.ts'
import { diagnosticsPath, startLab } from '../../examples/mcp-capability-lab/lab.ts'

const cat = 'mcp-notes'
const look = '查阅测试笔记'
const write = '写入测试笔记'
const privateFact = '夜班表已更新。'
const labels = (view: { actions: { label: string }[] }) => view.actions.map(x => x.label)
const list = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as { actionId: string; title: string }[]
const calls = async (file: string) =>
  (await readFile(file + '.calls', 'utf8'))
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { name: string; operationId: string | null; tag: string })

it('uses the production player view and adjudication for real stdio reads/writes, and never repeats an unknown write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-capability-'))
  const paths = await setupLab(root, { template: packFixture('plugin-capabilities-demo') })
  const secret = labPluginSecret()
  const lab = await startLab(paths, { secret })
  const requests: { actor: string; input: WorldJsonObject }[] = []
  let npcRead = false
  lab.model.decide = (actor, input) => {
    requests.push({ actor, input })
    if (actor === noteUser && npcRead) {
      npcRead = false
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: noteUser },
          bindingId: 'status',
          definitionRef: { id: 'status:notes-lookup', version: 1 },
          arguments: {},
        },
      }
    }
    return { decision: 'abstain' }
  }
  try {
    const start = await lab.view()
    expect(labels(start)).toEqual(expect.arrayContaining([look, write, '请求设备确认']))
    expect(JSON.stringify(start)).not.toMatch(/public_note_search|unmapped_fixture_tool|mcpToken/)
    expect((await lab.perform(look)).status).toBe(200)
    expect(JSON.stringify(await lab.view())).toContain(privateFact)
    for (const label of ['测试只读超时', '测试凭据回显过滤']) {
      const denied = await lab.perform(label)
      expect(denied.status).toBe(400)
      expect(await denied.text()).toContain('外部程序已拒绝该操作')
    }
    expect((await (await lab.operatorFetch()).json()).recent).toEqual([])

    const beforeUnsent = await calls(paths.notesPath)
    expect((await lab.perform('测试未发送')).status).toBe(400)
    expect(await calls(paths.notesPath)).toEqual(beforeUnsent)
    const unsent = (await (await lab.operatorFetch()).json()).recent[0]
    expect(unsent).toMatchObject({ dispatch: 'terminal', outcome: 'not-executed', settlement: 'none' })
    expect((await lab.perform('测试明确未执行')).status).toBe(400)
    const declined = (await (await lab.operatorFetch()).json()).recent[0]
    expect(declined).toMatchObject({ dispatch: 'terminal', outcome: 'not-executed', settlement: 'none' })
    expect(labels(await lab.view())).toContain(write)

    expect((await lab.perform(write)).status).toBe(200)
    expect(await list(paths.notesPath)).toHaveLength(1)
    const success = (await (await lab.operatorFetch()).json()).recent[0]
    expect(success).toMatchObject({ dispatch: 'terminal', outcome: 'applied', settlement: 'settled' })
    expect((await list(paths.notesPath))[0]?.actionId).toBe(success.actionId)

    await lab.perform('测试外部结果未知')
    const snapshot = await (await lab.operatorFetch()).json()
    const pending = snapshot.recent[0]
    expect(pending).toMatchObject({ dispatch: 'intent', outcome: null, settlement: 'none' })
    expect(snapshot.quarantine).toContainEqual({ capability: cat, reason: 'intent' })
    expect(snapshot.bound).toContainEqual(expect.objectContaining({ id: cat, availability: 'online' }))
    const paused = await lab.view()
    expect(paused.externalCapabilityNotice).toBeTruthy()
    expect(labels(paused)).toEqual(expect.arrayContaining([look, '请求设备确认']))
    expect(labels(paused)).not.toContain(write)

    expect((await lab.operatorFetch(lab.token)).status).toBe(401)
    expect((await lab.operatorFetch(lab.operator, 'old-instance')).status).toBe(410)
    expect((await lab.operatorFetch(lab.operator, lab.grant.instanceId, 'POST')).status).toBe(404)
    const creator = await (
      await fetch(lab.webUrl + '/api/creator-debug', { headers: { 'x-playtest-token': lab.token } })
    ).text()
    expect(creator).not.toContain(pending.actionId)
    expect((await fetch(lab.webUrl + diagnosticsPath, { headers: { 'x-playtest-token': lab.token } })).status).toBe(404)

    npcRead = true
    expect((await lab.action('speak', { text: '再聊一会儿。', scope: 'scene_public' })).status).toBe(200)
    expect((await lab.perform(look)).status).toBe(200)
    expect((await lab.perform('请求设备确认')).status).toBe(200)
    expect(await list(paths.notesPath)).toHaveLength(2)
    expect((await calls(paths.notesPath)).filter(row => row.operationId === pending.actionId)).toHaveLength(1)

    const known = (await list(paths.notesPath)).find(row => row.actionId === pending.actionId)
    expect(known).toBeDefined()
    expect(
      (await lab.runtime.reconcileExternalAction({ actionId: known!.actionId, outcome: 'applied' })).admission,
    ).toBe('accepted')
    const recovered = await lab.view()
    expect(recovered.externalCapabilityNotice).toBeUndefined()
    expect(labels(recovered)).toContain(write)
    expect(await list(paths.notesPath)).toHaveLength(2)
    expect((await calls(paths.notesPath)).filter(row => row.operationId === pending.actionId)).toHaveLength(1)

    const store = new WorldStore(join(lab.runtime.dataDirectory, 'world.sqlite'))
    const memory = new AuthorizedSourceStore(join(root, 'test-memory.sqlite'), store)
    try {
      const address = lab.runtime.address
      const head = store.head(address).headSeq
      const authorized = (role: string) => {
        const id = brandId(role, 'CharacterId')
        memory.catchUp(address, id, head)
        return memory.sources(address, id, head)
      }
      expect(JSON.stringify(authorized('character:player'))).toContain(privateFact)
      expect(JSON.stringify(authorized(noteUser))).toContain(privateFact)
      expect(JSON.stringify(authorized(otherUser))).not.toContain(privateFact)
      const seen = requests.filter(row => row.actor === otherUser).map(row => JSON.stringify(row.input))
      expect(seen.length).toBeGreaterThan(0)
      for (const prompt of seen) expect(prompt).not.toMatch(/notes-lookup|夜班表已更新。|public_note_search/)
      for (const value of [
        JSON.stringify(store.readEvents(address)),
        JSON.stringify(requests),
        creator,
        JSON.stringify(snapshot),
        JSON.stringify(recovered),
      ])
        expect(value).not.toContain(secret)
    } finally {
      memory.close()
      store.close()
    }
  } finally {
    await lab.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
}, 40_000)

it('validates raw stdio results before projecting away missing or undeclared fields', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-wire-result-'))
  const paths = await setupLab(root, {
    template: packFixture('plugin-capabilities-demo'),
    startup: 'invalid-wire-result',
  })
  const lab = await startLab(paths)
  try {
    // Both public projections are valid. Only the raw read lacks internal and the raw write adds extra.
    const readResponse = await lab.perform(look)
    const writeResponse = await lab.perform(write)
    const view = await lab.view()
    const snapshot = await (await lab.operatorFetch()).json()
    const records = await list(paths.notesPath)
    expect(records).toHaveLength(1)
    const actionId = records[0]!.actionId
    expect(await calls(paths.notesPath)).toEqual([
      { name: 'public_note_search', operationId: null, tag: 'query' },
      { name: 'public_note_append', operationId: actionId, tag: 'normal' },
    ])
    expect.soft(readResponse.status).toBe(400)
    expect.soft(writeResponse.ok).toBe(false)
    expect.soft(snapshot.recent).toMatchObject([{ actionId, dispatch: 'intent', outcome: null, settlement: 'none' }])
    expect.soft(snapshot.quarantine).toContainEqual({ capability: cat, reason: 'intent' })
    expect.soft(labels(view)).toContain(look)
    expect.soft(labels(view)).not.toContain(write)
    const visible = JSON.stringify([await readResponse.text(), await writeResponse.text(), view, snapshot])
    expect(visible).not.toContain(lab.secret)
    expect(visible).not.toContain(privateFact)
  } finally {
    await lab.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
}, 30_000)

it.each(['disabled', 'wrong-save', 'invalid-schema', 'crash-at-open'])(
  'keeps an optional MCP provider from blocking normal play (%s)',
  async mode => {
    const root = await mkdtemp(join(tmpdir(), 'mcp-optional-'))
    const paths = await setupLab(root, {
      template: packFixture('plugin-capabilities-demo'),
      unbound: mode === 'wrong-save',
      startup: mode,
    })
    const lab = await startLab(paths, { enabled: mode !== 'disabled' })
    try {
      const view = await lab.view()
      expect(labels(view)).not.toContain(look)
      expect(labels(view)).toContain('请求设备确认')
      const operator = await (await lab.operatorFetch()).json()
      expect(operator.recent).toEqual([])
      expect(operator.quarantine).toEqual([])
      expect(
        operator.bound.some(
          (row: { id: string; availability: string }) => row.id === cat && row.availability === 'offline',
        ),
      ).toBe(mode !== 'disabled')
      expect((await lab.action('speak', { text: '此局正常可用。' })).status).toBe(200)
      await expect(readFile(paths.notesPath + '.calls', 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await lab.close()
      await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
    }
  },
  25_000,
)

it('preserves a write dispatched before real stdio exit across Host reopen, with no second dispatch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-reopen-'))
  const paths = await setupLab(root, { template: packFixture('plugin-capabilities-demo') })
  const started = await startLab(paths)
  let second: typeof started | undefined
  try {
    await started.perform('测试设备进程退出')
    const records = await list(paths.notesPath)
    expect(records).toHaveLength(1)
    const pending = (await (await started.operatorFetch()).json()).recent[0]
    expect(pending).toMatchObject({ actionId: records[0]!.actionId, dispatch: 'intent' })
    expect((await (await started.operatorFetch()).json()).bound).toContainEqual(
      expect.objectContaining({ id: cat, availability: 'offline' }),
    )
    await started.close()
    second = await startLab(paths)
    expect((await second.operatorFetch(started.operator, started.grant.instanceId)).status).toBe(401)
    expect((await (await second.operatorFetch()).json()).recent[0]).toMatchObject({
      actionId: pending.actionId,
      dispatch: 'intent',
    })
    expect(labels(await second.view())).not.toContain(write)
    expect((await second.perform(look)).status).toBe(200)
    expect((await calls(paths.notesPath)).filter(row => row.operationId === pending.actionId)).toHaveLength(1)
    expect(
      (await second.runtime.reconcileExternalAction({ actionId: pending.actionId, outcome: 'applied' })).admission,
    ).toBe('accepted')
    expect(labels(await second.view())).toContain(write)
  } finally {
    await second?.close()
    await started.close()
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 })
  }
}, 30_000)
