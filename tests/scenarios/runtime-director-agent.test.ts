import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { currentEntityState, readRuntimeManifest } from '@perspectra/core/kernel'
import { messageParameters, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { WorldStore } from '@perspectra/core/store'
import { takeDirectorAgentSettings } from '../../apps/host/src/runtime/director-agent.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { restoreStoryNode } from '../../apps/host/src/story-nodes.ts'
import { makeEmptyCampus } from '../../examples/runtime-creation/campus.ts'
import {
  campusCommunication,
  makeExchangeCampus,
  makeSocialCampus,
} from '../../examples/runtime-creation/social-campus.ts'
import { startStubModel } from '../support/stub-model.ts'
import { attachChrome } from '../support/director-browser.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'

const key = () => randomBytes(32).toString('hex')
const actions = [
  { kind: 'append-location', key: 'room', name: '木工体验室' },
  { kind: 'append-character', key: 'zhou', name: '周遥', locationId: 'room', portrayal: '喜欢木工的学生。' },
  {
    kind: 'schedule-world-event',
    key: 'poster',
    locationId: 'site1',
    day: 1,
    slot: '午后',
    observation: '入口贴上了工坊开放时间。',
  },
]

it('consumes only a paired operator grant, even when validation fails', () => {
  const token = key()
  const scope = { brief: '普通校园', locationIds: ['location:front-room'] }
  for (const value of [
    scope,
    { ...scope, locationIds: ['location:x', 'location:x'] },
    { ...scope, includeHistory: true },
    { ...scope, shareGroundItems: 'yes' },
    { ...scope, shareGroundActions: true },
    {},
  ]) {
    const env = { PERSPECTRA_DIRECTOR_AGENT_TOKEN: token, PERSPECTRA_DIRECTOR_AGENT_SCOPE: JSON.stringify(value) }
    if (value === scope) expect(takeDirectorAgentSettings(env)?.brief).toBe(scope.brief)
    else expect(() => takeDirectorAgentSettings(env)).toThrow(/独立凭证/)
    expect(env).toEqual({})
  }
})

async function lab(composition = false, shareGroundItems = false, makeCampus = makeEmptyCampus) {
  const root = mkdtempSync(join(tmpdir(), 'director-agent-'))
  const packPath = join(root, 'pack'),
    dataDirectory = join(root, 'data')
  const sites = makeCampus(packPath)
  const model = await startStubModel()
  const options = {
    packPath,
    dataDirectory,
    models: model.models,
    runtimeCreation: true,
    storyNodes: composition,
    ...(makeCampus === makeExchangeCampus ? { plugins: { communication: campusCommunication } } : {}),
    ...(composition ? { directorLabPackHash: (await compileWorldPackSource(packPath, [])).packHash } : {}),
  }
  const host = await WorldHostRuntime.create(options)
  const agent = key(),
    owner = key()
  const grant = {
    token: agent,
    brief: '普通校园',
    locations: composition ? sites : sites.slice(0, 1),
    shareGroundItems,
    shareGroundActions: shareGroundItems,
  }
  const review = await startDirectorReview(owner, host, grant)
  const request = async (path: string, payload: object = {}, auth = agent, origin?: string) => {
    const result = await fetch(review.origin + path, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + auth, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify(payload),
    })
    return { status: result.status, value: await result.json() }
  }
  const cli = (operation: string, input: object = {}) =>
    new Promise<Record<string, unknown>>((done, reject) => {
      const child = spawn(process.execPath, ['examples/runtime-creation/agent.mjs', operation], {
        windowsHide: true,
        env: { PERSPECTRA_DIRECTOR_AGENT_TOKEN: agent, PERSPECTRA_DIRECTOR_AGENT_ORIGIN: review.origin },
      })
      let output = '',
        error = ''
      child.stdout.on('data', chunk => (output += chunk))
      child.stderr.on('data', chunk => (error += chunk))
      child.once('error', reject)
      child.once('close', code => (code === 0 ? done(JSON.parse(output)) : reject(new Error(error))))
      child.stdin.end(JSON.stringify(input))
    })
  return {
    host,
    model,
    root,
    options,
    request,
    cli,
    agent,
    owner,
    grant,
    review,
    async close() {
      await review.close()
      await host.close()
      await model.close()
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

it('lets an external CLI propose a scene, fences private data and publishes only via the owner', async () => {
  const f = await lab()
  try {
    const { host, request, cli, owner, agent } = f
    const before = host.director.inspect()
    const scope = await cli('inspect')
    expect(scope).not.toHaveProperty('actionRules')
    const extra = { kind: 'append-entity', key: 'leaf', name: '落叶', locationId: 'site1' }
    expect((await request('/agent/prepare', { snapshot: scope.snapshot, operations: [extra] })).status).toBe(409)
    expect(() =>
      host.director.prepare({ id: 'off', version: 2, operations: [{ ...extra, locationId: 'location:front-room' }] }),
    ).toThrow(/没有启用/)
    expect(scope.locations).toEqual([{ ref: 'site1', name: '学生活动中心' }])
    expect(JSON.stringify(scope)).not.toMatch(
      /阅览室|location:|character:|branchId|headSeq|resultPoints|ticket|revision|authoredPack/,
    )
    for (const token of [agent, owner]) expect(JSON.stringify(scope).includes(token)).toBe(false)
    expect((await request('/review/v1/confirm', {})).status).toBe(401)
    expect((await request('/agent/inspect', {}, owner)).status).toBe(401)
    expect((await request('/agent/inspect', {}, agent, f.review.origin)).status).toBe(403)
    expect((await request('/agent/confirm')).status).toBe(403)
    await expect(startDirectorReview(owner, host, { ...f.grant, token: owner })).rejects.toThrow(/独立授权/)
    const payload = { snapshot: scope.snapshot, operations: actions }
    for (const operations of [
      [{ ...actions[1], locationId: 'location:back-room' }],
      [{ ...actions[1], locationId: 'site2' }],
      [{ ...actions[0], plugin: 'extra' }],
      [{ kind: 'retire-entity', key: 'gone', characterId: 'character:friend' }],
      [actions[1], actions[0]],
      [actions[0], actions[0]],
    ])
      expect((await request('/agent/prepare', { ...payload, operations })).status).toBe(409)
    const prepared = await cli('prepare', payload)
    expect(host.directorReview().pending).toHaveLength(0)
    expect(prepared).not.toHaveProperty('ticket')
    const proposed = await cli('propose', { draft: prepared.draft })
    expect(proposed).toEqual({ status: 'awaiting-owner' })
    expect(await cli('propose', { draft: prepared.draft })).toEqual(proposed)
    expect(host.directorReview().pending).toHaveLength(1)
    const ticket = host.directorReview().pending[0]!.ticket
    expect(ticket === prepared.draft).toBe(false)
    expect((await request('/review/v1/confirm', { ticket }, agent)).status).toBe(401)
    expect(host.director.inspect()).toEqual(before)
    expect((await request('/review/v1/confirm', { ticket }, owner)).value.status).toBe('loaded')
    expect(await cli('status')).toEqual({ status: 'loaded' })
    expect((await cli('inspect')).locations).toContainEqual({ ref: 'site2', name: '木工体验室' })
    expect((await request('/agent/prepare', payload)).status).toBe(409)
    const frontend = new FrontendActions(host)
    const move = (await frontend.view()).actions.find(row => row.label === '前往 木工体验室')!
    await host.perform(move.action)
    expect((await frontend.view()).scene?.recipients?.map(row => row.name)).toContain('周遥')
    const store = new WorldStore(join(f.options.dataDirectory, 'world.sqlite'))
    try {
      const fresh = readRuntimeManifest(store, host.address)!
      expect(fresh.manifest.locations.some(row => row.name === '木工体验室')).toBe(true)
      expect(fresh).toEqual(store.readManifest(host.address))
      expect(JSON.stringify(store.readManifest(host.address, Number(before.headSeq)))).not.toContain('木工体验室')
    } finally {
      store.close()
    }
    await f.review.close()
    await host.close()
    const reopened = await WorldHostRuntime.create(f.options)
    try {
      expect((await new FrontendActions(reopened).view()).scene?.locationName).toBe('木工体验室')
      expect(reopened.director.inspect().savedRequests).toHaveLength(1)
    } finally {
      await reopened.close()
    }
  } finally {
    await f.close()
  }
}, 60000)

it('does not issue grants by default, or accept withdrawn, expired, stale or revoked drafts', async () => {
  const f = await lab()
  try {
    const { host, request, owner } = f
    const noAgent = await startDirectorReview(key(), host)
    try {
      expect(
        (
          await fetch(noAgent.origin + '/agent/inspect', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + f.agent },
          })
        ).status,
      ).toBe(401)
    } finally {
      await noAgent.close()
    }
    const scope = (await request('/agent/inspect')).value
    const prepare = async () => ({
      draft: (await request('/agent/prepare', { snapshot: scope.snapshot, operations: actions })).value.draft,
    })
    const first = await prepare()
    expect((await request('/agent/propose', first)).status).toBe(200)
    const ticket = host.directorReview().pending[0]!.ticket
    await request('/review/v1/withdraw', { ticket }, owner)
    expect((await request('/agent/status')).value.status).toBe('closed')
    expect((await request('/agent/propose', first)).status).toBe(409)
    const old = await prepare()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60_000)
    try {
      expect((await request('/agent/status')).value.status).toBe('closed')
      expect((await request('/agent/propose', old)).status).toBe(409)
    } finally {
      clock.mockRestore()
    }
    const fresh = await prepare()
    const move = (await new FrontendActions(host).view()).actions.find(row => row.label === '前往 阅览室')!
    await host.perform(move.action)
    expect((await request('/agent/status')).value.status).toBe('stale')
    expect((await request('/agent/propose', fresh)).status).toBe(409)
    expect(host.directorReview().pending).toHaveLength(0)
    scope.snapshot = (await request('/agent/inspect')).value.snapshot
    expect((await request('/agent/propose', await prepare())).status).toBe(200)
    expect(host.directorReview().pending).toHaveLength(1)
    await request('/review/v1/revoke', {}, owner)
    expect(host.directorReview().pending).toHaveLength(0)
    expect((await request('/agent/inspect')).status).toBe(410)
    expect(host.director.inspect().savedRequests).toEqual([])
  } finally {
    await f.close()
  }
}, 60000)

const item = { kind: 'append-entity', key: 'card', name: '留白卡', locationId: 'site1' }
const newStudent = {
  kind: 'append-character',
  key: 'zhou',
  name: '周屿',
  portrayal: '摄影社成员，喜欢冲洗黑白胶片。',
  locationId: 'site1',
}
type CampusLab = Awaited<ReturnType<typeof lab>>
async function queueStudent(f: CampusLab, student = newStudent) {
  const { snapshot } = await f.cli('inspect')
  const { draft } = await f.cli('prepare', { snapshot, operations: [student] })
  expect(await f.cli('propose', { draft })).toEqual({ status: 'awaiting-owner' })
  return f.host.directorReview().pending[0]!.ticket
}

it('lets an added NPC actually play, preserves the roster across a save, and only delivers registered messages', async () => {
  const f = await lab(false, false, makeSocialCampus)
  const { host, model, options } = f
  const playerId = 'character:player',
    old = 'character:companion',
    contact = 'character:friend'
  const calls: { actor: string; input: string }[] = []
  let reply = false
  model.decide = (actor, input) => {
    calls.push({ actor, input: JSON.stringify(input) })
    const activity = (input.context as WorldJsonObject).activity as WorldJsonObject | undefined
    if (input.canPerform && activity && !input.continuation) {
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          targetRef: { kind: 'character', id: actor },
          bindingId: activity.id!,
          definitionRef: { id: 'activity:guess', version: 1 },
          arguments: { activityId: activity.id!, revision: activity.revision!, value: 50 },
        },
      }
    }
    if (actor === contact && reply && input.canPerform && !input.continuation) {
      reply = false
      return { decision: 'perform', actionType: 'interact', parameters: messageParameters(playerId, '收到回信请求') }
    }
    return { decision: 'abstain' }
  }
  try {
    const { frontend, menu, click } = player(host)
    const partners = async () =>
      (await frontend.view()).actions.find(a => a.label === '开始 轮流猜数字')!.participantSelection!.candidates
    const before = await partners()
    const ticket = await queueStudent(f)
    expect(await partners()).toEqual(before)
    expect((await host.confirmDirector(ticket)).status).toBe('loaded')
    const added = (await frontend.view()).scene!.recipients.find(person => person.name === newStudent.name)!
    expect(await partners()).toEqual([...before, added])
    expect((await menu()).filter(label => label.endsWith('发通信'))).toEqual(['给 旁观者 发通信'])
    for (const actor of [old, added.id]) {
      await click('开始 轮流猜数字', { npcIds: [actor] })
      await click('主动让出回合')
      expect((await host.state()).activity).toMatchObject({
        participants: [playerId, actor],
        game: {
          active: true,
          round: 3,
          turn: playerId,
          public: { guesses: 1, lastResult: expect.stringContaining(actor + '第1次猜了50') },
        },
      })
      await click('猜数字', { arguments: { value: 73 } })
      expect((await host.state()).activity?.game).toMatchObject({ active: false, phase: 'finished' })
    }
    await click('前往 阅览室')
    expect(await partners()).toEqual([])
    const head = host.director.inspect().headSeq
    await expect(click('开始 轮流猜数字', { npcIds: [added.id] })).rejects.toThrow(/当前可用/)
    const send = (recipientId: string) =>
      host.submit('/message ' + JSON.stringify({ recipientId, text: '异地信件内容' }))
    for (const id of [old, added.id]) await expect(send(id)).rejects.toThrow(/不能给这个人发通信/)
    expect(host.director.inspect().headSeq).toBe(head)
    calls.length = 0
    reply = true
    await send(contact)
    expect((await frontend.view()).history.slice(-2).map(row => row.text)).toEqual(['异地信件内容', '收到回信请求'])
    expect(calls.filter(c => c.input.includes('异地信件内容')).map(c => c.actor)).toContain(contact)
    expect(calls.some(c => c.actor !== contact && c.input.includes('异地信件内容'))).toBe(false)
    await click('前往 学生活动中心')
    await click('开始 轮流猜数字', { npcIds: [added.id] })
    await click('暂停 轮流猜数字')
    await f.review.close()
    await host.close()
    const reopened = await WorldHostRuntime.create(options)
    try {
      const stage = player(reopened)
      await stage.click('继续 轮流猜数字')
      expect((await reopened.state()).activity?.participants).toEqual([playerId, added.id])
      await stage.click('主动让出回合')
      expect((await reopened.state()).activity?.game).toMatchObject({ turn: playerId, public: { guesses: 1 } })
      await stage.click('按玩法退出')
      expect((await stage.menu()).filter(label => label.endsWith('发通信'))).toEqual(['给 旁观者 发通信'])
    } finally {
      await reopened.close()
    }
  } finally {
    await f.close()
  }
}, 90000)

it('gives an added NPC its own private history and ordinary movement, without inheriting an authored off-scene schedule', async () => {
  const f = await lab(false, false, path => {
    const sites = makeEmptyCampus(path)
    const file = join(path, 'worldpack.source.json')
    const config = JSON.parse(readFileSync(file, 'utf8'))
    config.plugins['official-autonomy'] = {}
    config.assetFiles.push('autonomy.json')
    writeFileSync(file, JSON.stringify(config))
    writeFileSync(
      join(path, 'autonomy.json'),
      JSON.stringify({
        characters: [
          {
            characterId: 'character:friend',
            triggers: [{ actionType: 'speak' }],
            everyPlayerTurns: 1,
            opportunities: 1,
            interactions: [],
            locationIds: sites.map(p => p.id),
          },
        ],
      }),
    )
    return sites
  })
  const { host, model, options } = f
  const requests: { actor: string; input: string; autonomous: boolean }[] = []
  let moving: string | undefined
  model.decide = (actor, input) => {
    requests.push({ actor, input: JSON.stringify(input), autonomous: !!(input.context as WorldJsonObject).autonomy })
    if (actor === moving && input.canPerform && !input.continuation) {
      moving = undefined
      return { decision: 'perform', actionType: 'move', parameters: { locationId: 'location:back-room' } }
    }
    return { decision: 'abstain' }
  }
  const tell = (runtime: WorldHostRuntime, id: string, text: string) =>
    runtime.submit('/act speak ' + JSON.stringify({ text, scope: 'private', addresseeIds: [id] }))
  try {
    const old = 'character:companion'
    await tell(host, old, '暗号月台藏青')
    const ticket = await queueStudent(f)
    expect((await host.confirmDirector(ticket)).status).toBe('loaded')
    const added = (await player(host).frontend.view()).scene!.recipients.find(p => p.name === newStudent.name)!
    await tell(host, added.id, '编号 BW-418')
    await tell(host, old, '笔记本是淡绿色的')
    const inspection = await f.cli('inspect')
    expect(JSON.stringify(inspection)).not.toMatch(/月台藏青|淡绿色|BW-418|周屿|摄影社/)
    await f.review.close()
    await host.close()
    const reopened = await WorldHostRuntime.create(options)
    try {
      const stage = player(reopened)
      const before = requests.length
      moving = added.id
      await tell(reopened, added.id, '你还记得编号吗？')
      expect(requests.slice(before).some(r => r.actor === added.id && r.input.includes('BW-418'))).toBe(true)
      expect((await stage.frontend.view()).scene!.recipients).not.toContainEqual(added)
      await stage.click('前往 阅览室')
      expect((await stage.frontend.view()).scene!.recipients).toContainEqual(added)
      const here = requests.length
      await tell(reopened, added.id, '阅览室好安静。')
      expect(
        requests
          .slice(here)
          .filter(r => r.autonomous)
          .map(r => r.actor),
      ).toEqual(['character:friend'])
      expect(requests.filter(r => r.actor === added.id).every(r => !/月台藏青|淡绿色/u.test(r.input))).toBe(true)
      expect(requests.filter(r => r.actor !== added.id).every(r => !r.input.includes('BW-418'))).toBe(true)
    } finally {
      await reopened.close()
    }
  } finally {
    await f.close()
  }
}, 90000)

it('only unlocks two-way messaging on a committed exchange and keeps earlier branches independent', async () => {
  const f = await lab(true, false, makeExchangeCampus)
  const { host, model, options } = f
  const { frontend, menu, click } = player(host)
  const label = '给 周屿 发通信'
  const me = 'character:player'
  const contacts = 'campus-contacts'
  try {
    await host.confirmDirector(await queueStudent(f))
    const id = (await frontend.view()).scene!.recipients.find(row => row.name === newStudent.name)!.id
    const invite = () => click('开始 交换联系方式', { npcIds: [id] })
    const denied = async (runtime: WorldHostRuntime) => {
      const before = runtime.director.inspect().headSeq
      expect(await player(runtime).menu()).not.toContain(label)
      await expect(
        runtime.submit('/message ' + JSON.stringify({ recipientId: id, text: '未经交换的消息' })),
      ).rejects.toThrow(/不能给这个人发通信/)
      expect(runtime.director.inspect().headSeq).toBe(before)
    }
    let choice: string | undefined,
      reply = false
    model.decide = (actor, input) => {
      if (actor === id && !input.continuation && input.canPerform) {
        const activity = (input.context as WorldJsonObject).activity as WorldJsonObject | undefined
        if (activity && choice)
          return {
            decision: 'perform',
            actionType: 'interact',
            parameters: {
              targetRef: { kind: 'character', id },
              bindingId: activity.id!,
              definitionRef: { id: 'activity:respond', version: 1 },
              arguments: { activityId: activity.id!, revision: activity.revision!, choice },
            },
          }
        if (reply) {
          reply = false
          return { decision: 'perform', actionType: 'interact', parameters: messageParameters(me, '收到交换后的来信') }
        }
      }
      return { decision: 'abstain' }
    }
    await host.submit(
      '/act speak ' + JSON.stringify({ text: '我们交换过联系方式了。', scope: 'private', addresseeIds: [id] }),
    )
    await denied(host)
    await invite()
    expect((await host.state()).activity?.game).toMatchObject({ active: true, phase: 'invited' })
    await click('撤回交换邀请')
    await denied(host)
    choice = '拒绝'
    await invite()
    expect((await host.state()).activity?.game).toMatchObject({ active: false, phase: 'declined' })
    await denied(host)
    await host.submit('/act interact ' + JSON.stringify(messageParameters(id, '没有达成交换的来信')))
    const node = await host.saveNode('双方交换之前')
    choice = '同意'
    await invite()
    expect((await host.state()).activity?.game).toMatchObject({ active: false, phase: 'accepted' })
    expect(await menu()).toContain(label)
    expect(await menu()).not.toContain('给 澄 发通信')
    await invite()
    expect((await menu()).filter(s => s === label)).toHaveLength(1)
    const db = new WorldStore(join(options.dataDirectory, 'world.sqlite'))
    try {
      const records = db.readEvents(host.address)
      expect(
        records.some(e => e.eventType === 'character.speak' && (e.data as WorldJsonObject).medium === '通信'),
      ).toBe(false)
      const exchanges = records.filter(
        e =>
          e.eventType === 'status.updated' &&
          ((e.data as WorldJsonObject).source as WorldJsonObject).activityKey === 'exchange',
      )
      expect(exchanges).toHaveLength(1)
      expect(exchanges[0]!.data).toMatchObject({
        changes: [
          { holderId: me, key: contacts, value: [id] },
          { holderId: id, key: contacts, value: [me] },
        ],
        reveals: [
          { observerId: me, holderId: me, key: contacts },
          { observerId: id, holderId: id, key: contacts },
        ],
      })
      const outcome = records.find(
        r => r.transactionId === exchanges[0]!.transactionId && r.eventType === 'activity.updated',
      )
      expect(outcome?.data).toMatchObject({ state: { game: { phase: 'accepted' } } })
    } finally {
      db.close()
    }
    expect(JSON.stringify(await f.cli('inspect'))).not.toMatch(/周屿|已交换|campus-contacts|摄影社/)
    await host.confirmDirector(
      await queueStudent(f, { ...newStudent, key: 'tang', name: '唐远', portrayal: '喜欢看流星雨的大学生。' }),
    )
    expect((await menu()).filter(s => s.endsWith('发通信'))).toEqual(['给 旁观者 发通信', label])
    await click('前往 阅览室')
    await f.review.close()
    await host.close()
    const reopened = await WorldHostRuntime.create(options)
    try {
      const stage = player(reopened)
      expect((await stage.frontend.view()).scene!.recipients).toEqual([])
      reply = true
      await stage.click(label, { arguments: { text: '交换后的来信' } })
      expect((await stage.frontend.view()).history.slice(-2).map(line => line.text)).toEqual([
        '交换后的来信',
        '收到交换后的来信',
      ])
    } finally {
      await reopened.close()
    }
    const path = join(f.root, 'before-exchange')
    restoreStoryNode(options.dataDirectory, node.id, path, node.packHash)
    const earlier = await WorldHostRuntime.create({ ...options, dataDirectory: path })
    try {
      expect((await player(earlier).frontend.view()).scene!.recipients.map(person => person.id)).toContain(id)
      await denied(earlier)
    } finally {
      await earlier.close()
    }
  } finally {
    await f.close()
  }
}, 90000)

it('hands a player request to a separate model client and queues its successful preflight without another generation', async () => {
  const f = await lab()
  const scope = await f.cli('inspect')
  const input = '帮我在学生活动中心加一个叫周屿的摄影社学生，喜欢冲洗黑白胶片。'
  const prompts: { messages: { role: string; content: string }[] }[] = []
  const server = createServer((req, res) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', chunk => {
      data += chunk
    })
    req.on('end', () => {
      prompts.push(JSON.parse(data))
      if (prompts.length !== 1) {
        res.writeHead(503).end()
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                tool_calls: [
                  {
                    id: 'tool-1',
                    type: 'function',
                    function: {
                      name: 'director_prepare',
                      arguments: JSON.stringify({ snapshot: scope.snapshot, operations: [newStudent] }),
                    },
                  },
                ],
              },
            },
          ],
        }),
      )
    })
  })
  try {
    const port = await listenOnSafePort(server)
    const client = spawn(process.execPath, ['examples/runtime-creation/agent-draft.mjs'], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: {
        PERSPECTRA_DIRECTOR_AGENT_TOKEN: f.agent,
        PERSPECTRA_DIRECTOR_AGENT_ORIGIN: f.review.origin,
        PERSPECTRA_LAB_SNAPSHOT: String(scope.snapshot),
        PERSPECTRA_MODEL: 'fixture',
        PERSPECTRA_MODEL_ENDPOINT: 'http://127.0.0.1:' + port + '/v1/chat/completions',
      },
    })
    const exit = once(client, 'close')
    let result: unknown
    client.once('message', value => {
      result = value
    })
    client.send({ request: input })
    const [code] = await exit
    expect(prompts).toHaveLength(1)
    expect(prompts[0]!.messages.at(-1)).toEqual({ role: 'user', content: input })
    expect(JSON.stringify(prompts)).not.toContain(f.agent)
    expect(code).toBe(0)
    expect(result).toEqual({ outcome: 'awaiting-owner', calls: 1 })
    expect(f.host.director.inspect().savedRequests).toHaveLength(0)
    expect(f.host.directorReview().pending).toHaveLength(1)
    expect(JSON.stringify(f.host.directorReview().pending)).not.toContain(input)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await f.close()
  }
}, 60000)

const chromePath = process.env.PERSPECTRA_DIRECTOR_CHROME_EXE
async function onCampusStage(
  f: CampusLab,
  test: (f: CampusLab, js: (code: string) => Promise<unknown>, read: (id: string) => Promise<unknown>) => Promise<void>,
) {
  const token = key()
  const http = createHostServer(f.host, token)
  let page: Awaited<ReturnType<typeof attachChrome>> | undefined
  try {
    const port = await listenOnSafePort(http)
    const chrome = (page = await attachChrome(chromePath!, join(f.root, 'browser')))
    await chrome.request('Page.navigate', { url: 'http://127.0.0.1:' + port + '/#token=' + token })
    const frame = await vi.waitFor(
      async () => {
        for (const ctx of chrome.contexts.values()) {
          const text = await chrome.evaluate(ctx, 'document.getElementById("scene")?.textContent')
          if (text?.includes('学生活动中心')) return ctx
        }
        throw new Error('校园舞台尚未就绪')
      },
      { timeout: 10000 },
    )
    const js = (code: string) => chrome.evaluate(frame, code)
    const read = (id: string) => js('document.getElementById(' + JSON.stringify(id) + ').textContent')
    const start = await js('performance.timeOrigin')
    await test(f, js, read)
    expect(await js('performance.timeOrigin')).toBe(start)
  } finally {
    await page?.close()
    http.closeAllConnections()
    await new Promise<void>(resolve => http.close(() => resolve()))
    await f.close()
  }
}

it.skipIf(!chromePath)(
  'shows an external proposal on the running default stage only after owner approval and updates inventory',
  async () =>
    onCampusStage(await lab(true), async (f, js, read) => {
      const sample = JSON.parse(readFileSync('examples/runtime-creation/rain-sample.json', 'utf8'))
      const scope = await f.cli('inspect')
      const { draft } = await f.cli('prepare', { snapshot: scope.snapshot, operations: sample.steps[0].operations })
      await f.cli('propose', { draft })
      expect(await read('move-list')).not.toContain('风雨长廊')
      expect(await read('nearby-list')).not.toContain('指示牌')
      const [row] = f.host.directorReview().pending
      expect((await f.request('/review/v1/confirm', { ticket: row!.ticket }, f.owner)).value.status).toBe('loaded')
      expect((await new FrontendActions(f.host).view()).items).toContainEqual(
        expect.objectContaining({ name: '连廊休息角指示牌', where: 'here' }),
      )
      await vi.waitFor(
        async () => {
          expect(await read('move-list')).toContain('风雨长廊')
          expect(await read('actions')).toContain('搬起指示牌')
          expect(await read('nearby-list')).toContain('连廊休息角指示牌')
        },
        { timeout: 8500 },
      )
      await js('document.getElementById("actions-toggle").click()')
      const controls = await js(
        '[...document.querySelectorAll("#actions button")].filter(b=>b.textContent.includes("搬起指示牌")&&!b.disabled).map(b=>b.textContent)',
      )
      expect(controls).toHaveLength(1)
      await js(
        '[...document.querySelectorAll("#actions button")].find(b=>b.textContent.includes("搬起指示牌")&&!b.disabled).click()',
      )
      await vi.waitFor(
        async () => {
          await js('document.getElementById("skip-read").click()')
          expect(await read('inventory-list')).toContain('连廊休息角指示牌')
          expect(await read('nearby-list')).not.toContain('连廊休息角指示牌')
          expect(await read('actions')).not.toContain('查看靠墙放置的指示牌')
        },
        { timeout: 9500 },
      )
    }),
  60000,
)

it.skipIf(!chromePath)(
  'adds the new classmate to both speech and activity pickers in the open page, preserving unsent text',
  async () =>
    onCampusStage(await lab(false, false, makeSocialCampus), async (f, js, read) => {
      const { host } = f
      await js('document.getElementById("reply-open").click()')
      await js(
        '(()=>{const input=document.getElementById("input");input.value="一条未发送的草稿";input.dispatchEvent(new Event("input",{bubbles:true}))})()',
      )
      const ticket = await queueStudent(f)
      const partnerList =
        '[...document.querySelectorAll("#actions .participant-picker")].find(p=>p.textContent.includes("轮流猜数字"))'
      expect(await read('audience-recipients')).toContain('澄')
      expect(await read('audience-recipients')).not.toContain(newStudent.name)
      expect(await js(partnerList + '.textContent')).not.toContain(newStudent.name)
      expect((await host.confirmDirector(ticket)).status).toBe('loaded')
      await vi.waitFor(
        async () => {
          expect(await read('audience-recipients')).toContain(newStudent.name)
          expect(await js(partnerList + '.textContent')).toContain(newStudent.name)
        },
        { timeout: 10000 },
      )
      expect(await js('document.getElementById("input").value')).toBe('一条未发送的草稿')
      const who = (await new FrontendActions(host).view()).scene!.recipients.find(p => p.name === newStudent.name)!
      await js('document.getElementById("actions-toggle").click()')
      await js(
        '(()=>{const picker=' +
          partnerList +
          ';[...picker.querySelectorAll("label")].find(label=>label.textContent==="周屿").querySelector("input").click()})()',
      )
      expect(await js(partnerList + '.querySelector("input:checked").value')).toBe(who.id)
      await js(
        '[...document.querySelectorAll("#actions button")].find(b=>b.textContent.includes("开始 轮流猜数字")&&!b.disabled).click()',
      )
      await vi.waitFor(
        async () => {
          expect((await host.state()).activity?.participants).toEqual(['character:player', who.id])
        },
        { timeout: 9500 },
      )
      expect((await new FrontendActions(host).view()).history.map(l => l.text)).not.toContain('一条未发送的草稿')
    }),
  60000,
)
const take = {
  kind: 'compose-action',
  key: 'pick',
  title: '拿起留白卡',
  locationId: 'site1',
  effect: 'take',
  item: 'card',
}
const read = {
  kind: 'compose-action',
  key: 'read',
  title: '对着光看卡片',
  locationId: 'site2',
  effect: 'observe',
  item: 'card',
  after: 'pick',
  observation: '透光处有一幅浅浅的山景。',
}
const put = {
  kind: 'compose-action',
  key: 'put',
  title: '将留白卡留在阅览室',
  locationId: 'site2',
  effect: 'put',
  item: 'card',
  after: 'read',
  choice: 'end',
}
const keep = {
  kind: 'compose-action',
  key: 'keep',
  title: '看看卡片背面',
  locationId: 'site2',
  effect: 'observe',
  item: 'card',
  after: 'read',
  choice: 'end',
  observation: '背面是一行未填的日期。',
}
const posted = {
  kind: 'compose-action',
  key: 'posted',
  title: '查看墙上的留白卡',
  locationId: 'site1',
  effect: 'observe',
  focus: 'placed',
  item: 'card',
  observation: '钉在留言板上的卡片留有大片空白。',
}
const operations = [item, posted, take, read, put, keep]

it('rejects unreachable orders, undeclared effects and hidden references without spending publication budget', async () => {
  const f = await lab(true)
  try {
    const before = f.host.director.inspect()
    const { snapshot, actionRules } = (await f.request('/agent/inspect')).value
    expect(actionRules.effect).toHaveProperty('take')
    for (const rows of [
      [item, { ...take, locationId: 'site2' }],
      [item, { ...put, after: undefined }],
      [item, { ...take, effect: 'grant' }],
      [item, { ...posted, focus: undefined, item: undefined }],
      [item, { ...take, focus: 'scene' }],
      [item, take, { ...read, item: undefined }],
      [item, take, { ...read, focus: 'scene' }],
      [item, take, { ...read, focus: 'placed' }],
      [item, { ...take, after: 'pick' }],
      [item, { ...take, item: 'entity:secret' }],
      [{ ...item, holderId: 'character:player' }],
      [{ ...item, kind: 'append-entity', locationId: 'site3' }],
      [item, take, { ...read, after: 'card' }],
      [item, take, read, { ...put, choice: 'end' }, { ...keep, after: 'put' }],
      [item, take, read, put, { ...keep, choice: undefined, after: 'put' }],
      [item, take, { ...read, script: 'invoke' }],
    ]) {
      const bad = await f.request('/agent/prepare', { snapshot, operations: rows })
      expect(bad.status, JSON.stringify(rows)).toBe(409)
      expect(JSON.stringify(bad.value)).not.toMatch(/character:|location:|entity:|ticket|secret/)
    }
    expect(f.host.director.inspect()).toEqual(before)
    expect(f.host.directorReview().pending).toHaveLength(0)
  } finally {
    await f.close()
  }
}, 60000)

function player(host: WorldHostRuntime) {
  const frontend = new FrontendActions(host)
  const menu = async () => (await frontend.view()).actions.map(row => row.label)
  const click = async (label: string, inputs: WorldJsonObject = {}) => {
    const option = (await frontend.view()).actions.find(row => row.label === label)
    expect(option, JSON.stringify(await menu())).toBeDefined()
    await frontend.perform({
      operation: 'perform',
      requestId: randomUUID(),
      actionId: randomUUID(),
      payload: { optionId: option!.id, ...inputs },
    })
  }
  return { frontend, menu, click }
}

it('continues only the same grant’s placed item, rechecking the live location and preserving it across reload', async () => {
  const f = await lab(true, true)
  const { host, request, options } = f
  try {
    const { menu, click } = player(host)
    const inspect = async () => (await request('/agent/inspect')).value
    const prepare = async (steps: unknown[], snapshot: string) =>
      request('/agent/prepare', { snapshot, operations: steps })
    const publish = async (steps: unknown[]) => {
      const ready = await prepare(steps, (await inspect()).snapshot)
      expect(ready.value).toMatchObject({ status: 'prepared' })
      expect((await request('/agent/propose', { draft: ready.value.draft })).status).toBe(200)
      const [row] = host.directorReview().pending
      expect((await host.confirmDirector(row!.ticket)).status).toBe('loaded')
    }
    expect(await inspect()).not.toHaveProperty('publicItems')
    await publish(operations)
    const first = await inspect()
    expect(first.publicItems).toEqual([{ ref: 'object1', name: item.name, locationId: 'site1' }])
    expect(first.openAtItem).toEqual([
      { item: 'object1', title: posted.title },
      { item: 'object1', title: take.title },
    ])
    expect(first.ownDesigns).toEqual([
      { item: 'object1', title: posted.title, locationId: 'site1', description: posted.observation },
      { item: 'object1', title: take.title, locationId: 'site1' },
      { item: 'object1', title: put.title, locationId: 'site2' },
    ])
    expect(JSON.stringify(first)).not.toContain(read.observation)
    expect(host.director.inspect()).not.toHaveProperty('placed')
    const again = { ...take, title: '再拿起留白卡', item: 'object1' }
    const prepared = await prepare([again], first.snapshot)
    expect(prepared.status).toBe(200)
    await click(take.title)
    const hidden = await inspect()
    expect(hidden).not.toHaveProperty('ownDesigns')
    expect(hidden).not.toHaveProperty('openAtItem')
    expect(JSON.stringify(hidden)).not.toMatch(/object1|留白卡|holder|character:|entity:|director-/)
    expect((await request('/agent/propose', { draft: prepared.value.draft })).status).toBe(409)
    expect((await prepare([again], hidden.snapshot)).status).toBe(409)
    await click('前往 阅览室')
    await click(read.title)
    await click(put.title)
    const moved = await inspect()
    expect(moved.ownDesigns).toEqual(first.ownDesigns)
    expect(moved.openAtItem).toEqual([])
    expect(moved.publicItems).toEqual([{ ref: 'object1', name: item.name, locationId: 'site2' }])
    expect((await prepare([again], moved.snapshot)).status).toBe(409)
    expect((await prepare([{ ...read, item: 'object1', after: undefined }], moved.snapshot)).status).toBe(409)
    const putBack = { ...put, item: 'object1', locationId: 'site1', after: 'pick', title: '把卡片送回去' }
    const newPosition = {
      ...posted,
      item: 'object1',
      after: 'put',
      title: '查看放在窗台的留白卡',
      observation: '窗台上有一张空白卡。',
    }
    await publish([{ ...again, locationId: 'site2' }, putBack, newPosition])
    expect((await inspect()).openAtItem).toEqual([{ item: 'object1', title: again.title }])
    expect(await menu()).toContain(again.title)
    await click(again.title)
    expect(await inspect()).not.toHaveProperty('publicItems')
    await click('前往 学生活动中心')
    await click(putBack.title)
    expect((await inspect()).publicItems).toEqual(first.publicItems)
    expect((await inspect()).openAtItem).toEqual([{ item: 'object1', title: newPosition.title }])
    const saved = await menu()
    expect(saved).not.toContain(posted.title)
    expect(saved).toContain(newPosition.title)
    await f.review.close()
    await host.close()
    const reopened = await WorldHostRuntime.create(options)
    const otherToken = key()
    const other = await startDirectorReview(key(), reopened, { ...f.grant, token: otherToken })
    const store = new WorldStore(join(options.dataDirectory, 'world.sqlite'))
    try {
      const entities = readRuntimeManifest(store, reopened.address)!.manifest.entities
      expect(entities).toHaveLength(1)
      const events = store.readEvents(reopened.address)
      expect(currentEntityState(events, String(entities[0]!.entityId))).toMatchObject({
        holderId: null,
        locationId: 'location:front-room',
      })
      expect(events.filter(e => e.eventType === 'entity.transferred')).toHaveLength(4)
      expect(await player(reopened).menu()).toEqual(saved)
      expect(reopened.director.inspect().savedRequests).toHaveLength(2)
      const response = await fetch(other.origin + '/agent/inspect', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + otherToken, 'content-type': 'application/json' },
        body: '{}',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).not.toHaveProperty('publicItems')
    } finally {
      store.close()
      await other.close()
      await reopened.close()
    }
  } finally {
    await f.close()
  }
}, 60000)

it('keeps original offers until a later batch actually moves the same object within the room', async () => {
  const f = await lab(true, true)
  const { host, request } = f
  try {
    const { menu, click, frontend } = player(host)
    const inspect = async () => (await request('/agent/inspect')).value
    const queue = async (rows: unknown[]) => {
      const prepared = await request('/agent/prepare', { snapshot: (await inspect()).snapshot, operations: rows })
      expect(prepared.value.status).toBe('prepared')
      expect((await request('/agent/propose', { draft: prepared.value.draft })).value.status).toBe('awaiting-owner')
      return host.directorReview().pending[0]!.ticket
    }
    await host.confirmDirector(await queue([item, posted, take]))
    const move = { ...take, title: '取下卡片另放', item: 'object1' }
    const place = { ...put, title: '把卡片放上窗台', item: 'object1', locationId: 'site1', after: 'pick' }
    const original = await menu()
    const pending = await queue([move, place])
    expect(await menu()).toEqual(original)
    host.withdrawDirector(pending)
    expect(await menu()).toEqual(original)
    await host.confirmDirector(await queue([move, place]))
    expect(await menu()).toEqual(expect.arrayContaining([posted.title, take.title, move.title]))
    const stale = (await frontend.view()).actions.find(row => row.label === posted.title)!
    await click(move.title)
    await click(place.title)
    expect((await inspect()).publicItems).toEqual([{ ref: 'object1', name: item.name, locationId: 'site1' }])
    expect((await inspect()).openAtItem).toEqual([])
    expect(await menu()).not.toContain(posted.title)
    expect(await menu()).not.toContain(take.title)
    await expect(host.perform(stale.action)).rejects.toThrow()
  } finally {
    await f.close()
  }
}, 60000)

it('settles an agent-created object, optional actions and a forked choice against the exact event prefix', async () => {
  const f = await lab(true)
  const { host, request, options } = f
  try {
    const before = await host.saveNode('投放之前')
    const { snapshot } = (await request('/agent/inspect')).value
    const ready = await request('/agent/prepare', { snapshot, operations })
    expect(ready.value).toMatchObject({ status: 'prepared', operations })
    await request('/agent/propose', { draft: ready.value.draft })
    const [pending] = host.directorReview().pending
    const { menu, click, frontend } = player(host)
    expect(await menu()).not.toContain(take.title)
    const original = host.director.inspect()
    const approved = await request('/review/v1/confirm', { ticket: pending!.ticket }, f.owner)
    expect(approved.value).toMatchObject({ status: 'loaded' })
    expect((await request('/agent/inspect')).value).not.toHaveProperty('publicItems')
    const store = new WorldStore(join(options.dataDirectory, 'world.sqlite'))
    try {
      const facts = () => store.readEvents(host.address)
      const initial = store.readManifest(host.address, Number(original.headSeq))!
      expect((initial.manifest as { entities: unknown[] }).entities).toEqual([])
      const compiled = readRuntimeManifest(store, host.address)!.manifest
      expect(compiled.entities).toHaveLength(1)
      const id = String(compiled.entities[0]!.entityId)
      const owner = String(compiled.playerBindings[0]!.characterId)
      const state = () => currentEntityState(facts(), id)
      expect(state()).toMatchObject({ locationId: 'location:front-room', holderId: null })
      const entry = (await frontend.view()).actions.find(row => row.label === take.title)!
      const onBoard = (await frontend.view()).actions.find(row => row.label === posted.title)!
      expect(onBoard).toBeDefined()
      expect(entry, JSON.stringify(await menu())).toBeDefined()
      const activityKey = String(entry.action.parameters.activityKey)
      await host.activityAction({
        activityKey,
        operation: 'start',
        activityId: null,
        revision: 0,
        parameters: {},
        requestId: randomUUID(),
      })
      const active = (await host.state()).activity!
      expect(state()?.holderId).toBeNull()
      await host.activityAction({
        activityKey,
        operation: 'leave',
        activityId: String(active.id),
        revision: Number(active.revision),
        parameters: {},
        requestId: randomUUID(),
      })
      expect(await menu()).toContain(take.title)
      expect(state()?.holderId).toBeNull()
      await click(take.title)
      expect(state()?.holderId).toBe(owner)
      expect(await menu()).not.toContain(take.title)
      expect(await menu()).not.toContain(read.title)
      expect(await menu()).not.toContain(posted.title)
      await expect(host.perform(onBoard.action)).rejects.toThrow()
      await expect(host.perform(entry.action)).rejects.toThrow()
      await click('前往 阅览室')
      expect(await menu()).not.toContain(put.title)
      await click(read.title)
      expect((await frontend.view()).history.some(row => row.text.includes(read.observation))).toBe(true)
      expect(await menu()).toEqual(expect.arrayContaining([put.title, keep.title]))
      const node = await host.saveNode('选择之前')
      await click(put.title)
      expect(state()).toMatchObject({ holderId: null, locationId: 'location:back-room' })
      expect(await menu()).not.toContain(keep.title)
      await click('前往 学生活动中心')
      expect(await menu()).not.toContain(posted.title)
      expect(state()?.locationId).toBe('location:back-room')
      const transfers = facts().filter(event => event.eventType === 'entity.transferred')
      expect(transfers).toHaveLength(2)
      for (const transfer of transfers)
        expect(
          facts().some(
            row =>
              row.transactionId === transfer.transactionId &&
              row.eventType === 'activity.updated' &&
              JSON.stringify(row.data).includes('directorResult'),
          ),
        ).toBe(true)
      const saved = await menu()
      await f.review.close()
      await host.close()
      const { directorLabPackHash: _hash, ...unapproved } = options
      await expect(WorldHostRuntime.create(unapproved)).rejects.toThrow(/没有启用/)
      const reopened = await WorldHostRuntime.create(options)
      try {
        expect(await player(reopened).menu()).toEqual(saved)
        expect(reopened.director.inspect().savedRequests).toHaveLength(1)
      } finally {
        await reopened.close()
      }
      for (const point of [before, node]) {
        const path = join(f.root, 'branch-' + point.id)
        restoreStoryNode(options.dataDirectory, point.id, path, point.packHash)
        const branch = await WorldHostRuntime.create({ ...options, dataDirectory: path })
        const db = new WorldStore(join(path, 'world.sqlite'))
        try {
          const sibling = player(branch)
          if (point === before) {
            expect(currentEntityState(db.readEvents(branch.address), id)).toBeUndefined()
            expect(await sibling.menu()).not.toContain(take.title)
            expect(branch.director.inspect().savedRequests).toEqual([])
          } else {
            await sibling.click(keep.title)
            expect(await sibling.menu()).not.toContain(put.title)
            expect(currentEntityState(db.readEvents(branch.address), id)?.holderId).toBe(owner)
          }
        } finally {
          db.close()
          await branch.close()
        }
      }
    } finally {
      store.close()
    }
  } finally {
    await f.close()
  }
}, 60000)
