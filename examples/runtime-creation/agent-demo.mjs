/** Interactive local owner and player. A separate terminal runs the external MCP client on demand. */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { environmentRoleModels } from '../../apps/host/src/model-connections.ts'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { batchIds } from '../../apps/host/src/runtime/runtime-director-batch.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { openDirectorClient } from '../host-plugins/mcp-bridge/director-client.mjs'
import { makeEmptyCampus } from './campus.ts'
import { campusCommunication, makeExchangeCampus, makeSocialCampus } from './social-campus.ts'
import { campusEndpoint, campusModel, jsonTransport } from './agent-roles.mjs'
import { publicChange } from './agent-scenario.mjs'
import { launchClient, launchDraft, openPlayerPage } from './agent-launch.mjs'

const mode = process.argv[2] ?? 'blank'
const live = process.argv.includes('--live-roles')
const exchange = process.argv.includes('--exchange')
if (exchange && mode !== 'social') throw new Error('只有 social 样例支持当面交换联系方式。')
if (!['blank', 'social', 'rain', 'notebook', 'echo'].includes(mode))
  throw new Error('请选择 blank、social、rain、notebook 或 echo。')
const sample =
  mode === 'blank' || mode === 'social'
    ? undefined
    : JSON.parse(readFileSync(new URL('./' + mode + '-sample.json', import.meta.url), 'utf8'))
const brief =
  (sample?.brief ?? '普通现代大学校园，无奇幻设定。') + (process.argv.includes('--change') ? publicChange : '')
const root = mkdtempSync(join(tmpdir(), 'perspectra-sandbox-'))
const packPath = join(root, 'campus')
const credential = () => randomBytes(32).toString('hex')
const terminal = createInterface({ input: process.stdin, terminal: process.stdin.isTTY === true })
const lines = terminal[Symbol.asyncIterator]()
const stop = () => terminal.close()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
terminal.once('SIGINT', stop)
let host, review, model, client, shown, running, page
const print = s => console.log(stripVTControlCharacters(s))

// Resolve names only against what the player can currently see. The Host rechecks each action.
function playerInput(view, command) {
  const speech = /^(对话|私聊)\s+(.+)$/u.exec(command)
  if (speech) {
    const matches = view.scene.recipients.filter(p => speech[2].startsWith(p.name + ' '))
    if (matches.length !== 1) return '请用当前在场的唯一姓名，后面加空格和正文。'
    const person = matches[0]
    const text = speech[2].slice(person.name.length).trim()
    if (!text || Array.from(text).length > view.settings?.inputCharacters) return '请检查发言内容和长度。'
    const scope = speech[1] === '私聊' ? 'private' : 'direct'
    return { operation: 'speak', payload: { text, scope, addresseeIds: [person.id] } }
  }
  const number = /^(\d+)(?:\s+(.+))?$/u.exec(command)
  const option = number ? view.actions[Number(number[1]) - 1] : view.actions.find(row => row.label === command)
  if (!option) return '请按当前菜单选择。'
  const value = number?.[2]
  const payload = { optionId: option.id }
  if (option.participantSelection) {
    const matches = option.participantSelection.candidates.filter(c => c.name === value)
    if (matches.length !== 1) return '请在编号后输入一位名单中的角色姓名。同名时请用网页选择。'
    payload.npcIds = [matches[0].id]
  } else {
    const fields = Object.entries(option.argumentSchema?.properties ?? {})
    if (fields.length === 1) {
      const [[key, schema]] = fields
      if (!value) return '请在编号后输入' + schema.title + '。'
      if (schema.type === 'integer') {
        const n = Number(value)
        if (!Number.isSafeInteger(n) || n < schema.minimum || n > schema.maximum) return '请输入范围内的整数。'
        payload.arguments = { [key]: n }
      } else {
        if (Array.from(value).length > schema.maxLength) return '输入过长，请缩短。'
        payload.arguments = { [key]: value }
      }
    } else if (fields.length || value) return '请检查当前选项的输入要求，或改用网页。'
  }
  return { operation: 'perform', payload }
}

try {
  const makeCampus = exchange ? makeExchangeCampus : mode === 'social' ? makeSocialCampus : makeEmptyCampus
  const locations = makeCampus(packPath)
  const pack = await compileWorldPackSource(packPath, [])
  if (sample && pack.packHash !== sample.pack) throw new Error('示例世界包与实验记录不一致。')
  if (!live) model = await startStubModel()
  host = await WorldHostRuntime.create({
    packPath,
    models:
      model?.models ??
      environmentRoleModels({
        PERSPECTRA_MODEL_ENDPOINT: campusEndpoint,
        PERSPECTRA_MODEL: campusModel,
        PERSPECTRA_THINKING_LEVEL: 'low',
      }),
    plugins: {
      ...(live ? { llmTransport: jsonTransport(campusEndpoint, campusModel) } : {}),
      ...(exchange ? { communication: campusCommunication } : {}),
    },
    dataDirectory: join(root, 'world'),
    runtimeCreation: true,
    directorLabPackHash: pack.packHash,
  })
  const playerToken = credential()
  const token = credential()
  review = await startDirectorReview(credential(), host, {
    token,
    brief,
    locations,
    shareGroundItems: true,
    shareGroundActions: true,
  })
  const grant = { PERSPECTRA_DIRECTOR_AGENT_ORIGIN: review.origin, PERSPECTRA_DIRECTOR_AGENT_TOKEN: token }
  let automatic = false
  const tried = new Set()
  const days = new Set()
  const inspect = async () => {
    client ??= await openDirectorClient(review.origin, token)
    return client.call('director_inspect')
  }
  const create = (scope, request) => {
    if (
      running ||
      !scope.snapshot ||
      scope.remainingBatches < 1 ||
      scope.status === 'awaiting-owner' ||
      (!request && scope.status === 'prepared')
    )
      return print('当前无法起草。请查看在途请求、剩余额度和待审内容。')
    if (scope.status === 'prepared') print('本次点名要求通过预检后，将替换同一授权下尚未送审的旧稿。')
    print('已交给本机 8025 的 Gemini 3.8 Flash 起草。可以继续操作，世界改变会使旧稿失效。')
    running = launchDraft(grant, scope.snapshot, print, request)
    running.done.then(() => {
      running = undefined
    })
  }
  const onChange = (before, after) => {
    const day = after.currentTime?.day
    if (running || !day || days.has(day) || after.status === 'awaiting-owner') return
    const entered = (after.publicItems ?? []).filter(
      next => !before.publicItems?.some(prior => prior.ref === next.ref && prior.locationId === next.locationId),
    )
    if (!entered.length) return
    const signal = JSON.stringify(entered.map(row => [row.ref, row.locationId]))
    if (tried.has(signal)) return
    tried.add(signal)
    days.add(day)
    create(after)
  }
  // The borrowed activity scripts prefix their receipts with an actor ID. Use the names
  // seen on this stage, keeping spoken text, action payloads and the event log untouched.
  const cast = new Map()
  const present = view => {
    if (mode !== 'social') return view
    cast.set(host.playerId, view.player.name)
    for (const person of view.scene?.recipients ?? []) cast.set(person.id, person.name)
    const readable = text => text.replace(/^character:[a-z0-9-]+/u, id => cast.get(id) ?? id)
    for (const line of view.history) if (line.interactionReceipt || line.sceneNotice) line.text = readable(line.text)
    for (const activity of [view.activity, ...(view.activities ?? [])]) {
      if (!activity) continue
      for (const key of ['lastResult', 'statusText'])
        if (typeof activity.public[key] === 'string') activity.public[key] = readable(activity.public[key])
    }
    return view
  }
  // Both the normal browser stage and terminal use the existing player operation path.
  class PlayerActions extends FrontendActions {
    async view() {
      return present(await super.view())
    }
    async perform(request, policy) {
      const before = automatic ? await inspect() : undefined
      running?.stop()
      const result = await super.perform(request, policy)
      shown = undefined
      if (client || host.directorReview().pending.length) {
        const after = await inspect()
        if (before && automatic) onChange(before, after)
      }
      return present(result)
    }
  }
  const front = new PlayerActions(host)
  const published = new Map(locations.map(place => [place.id, place.name]))
  const labels = operations => {
    const names = new Map(published)
    for (const op of operations) {
      if (op.kind === 'append-location') names.set(batchIds(op.key).location, op.name)
      if (op.kind === 'append-entity') names.set(op.key, op.name)
      if (op.kind === 'compose-action') names.set(op.key, op.title)
    }
    return names
  }
  const preview = () => {
    const row = host.directorReview().pending[0]
    shown = row?.ticket
    if (!row) return print('暂无待审提案。')
    print('待审内容，尚未发布。请检查地点、物品、角色自主性和公告。')
    const operations = row.summary.operations
    const names = labels(operations)
    for (const [i, op] of operations.entries()) {
      const place = names.get(op.locationId)
      const label = text => print(i + 1 + '. ' + text)
      if (op.kind === 'append-location') label('新增地点「' + op.name + '」')
      if (op.kind === 'append-character') label(place + '新增角色「' + op.name + '」。' + op.portrayal)
      if (op.kind === 'schedule-world-event')
        label('第' + op.day + '天' + op.slot + '，' + place + '。' + op.observation)
      if (op.kind === 'append-entity') label('在' + place + '放置「' + op.name + '」')
      if (op.kind === 'compose-action') {
        const effect =
          op.effect === 'take'
            ? '拿取'
            : op.effect === 'put'
              ? '放下'
              : op.item
                ? op.focus === 'placed'
                  ? '原地观察'
                  : '持有后观察'
                : '观察环境'
        const details = [
          place,
          effect + (op.item ? '「' + names.get(op.item) + '」' : ''),
          op.after ? '完成「' + names.get(op.after) + '」后开放' : '',
          op.choice ? '互斥组选一项 ' + op.choice : '',
        ].filter(Boolean)
        label(op.title + '（' + details.join('，') + '）' + (op.observation ?? ''))
      }
    }
    print('确认会整批发布到当前临时校园。也可输入「撤回」。')
  }
  const scene = async () => {
    const v = await front.view()
    print('当前位置 · ' + v.scene.locationName + '    已发布 ' + host.director.inspect().savedRequests.length + ' 批')
    print('在场 · ' + (v.scene.recipients.map(p => p.name).join('、') || '只有你'))
    print(
      v.actions
        .map((row, i) => {
          const candidates = row.participantSelection?.candidates
          const field = Object.values(row.argumentSchema?.properties ?? {})[0]
          const hint = candidates
            ? '（' + (candidates.map(c => c.name).join('、') || '暂无人选') + '）'
            : field
              ? '（' + field.title + '）'
              : ''
          return i + 1 + '. ' + row.label + hint
        })
        .join('    '),
    )
    return v
  }
  print('南桥大学 · 独立临时存档，关闭后清理。')
  print(
    live
      ? '角色使用本机 8025 的 Gemini 3.8 Flash，游戏操作可能产生真实模型调用。'
      : '本局角色使用离线桩模型，不主动回复。',
  )
  print('公开背景 · ' + brief)
  print('同一授权能再次看到本局经确认创造、当前放在公开地点的物品、原设计和仍可用的原地操作。')
  if (sample) {
    const { snapshot } = await inspect()
    const operations = sample.steps.find(step => step.status === 'prepared').operations
    const ready = await client.call('director_prepare', { snapshot, operations })
    if (!ready.draft) throw new Error(ready.error ?? '示例预检失败。')
    const queued = await client.call('director_propose', { draft: ready.draft })
    if (queued.status !== 'awaiting-owner') throw new Error(queued.error ?? '送审失败。')
    print((sample.source ?? '载入 Gemini 的实验原稿') + '。样例回放不请求外部模型。')
    preview()
  }
  print(
    '输入「网页」打开本机舞台，输入 codex 或 claude 启动本机客户端。输入「预览」「确认」「撤回」「菜单」或操作编号，输入「退出」结束。',
  )
  print('输入「添加 玩家要求」将这句话交给本机 8025 的 Gemini 起草。输入「等待」等它返回，再输入「预览」。')
  print('输入「对话 姓名 内容」向在场角色说话，「私聊 姓名 内容」仅让对方听见。')
  if (mode === 'social') print('活动输入「编号 姓名」，猜数字输入「编号 数字」，给已有联系人发信输入「编号 正文」。')
  if (exchange) print('当面发起「交换联系方式」，对方通过活动同意后才能互发通信。口头回应不会建立联系。')
  print('输入「创作」让 Gemini 自选内容。「自动」允许公开物品落地后起草，「停止」关闭。默认关闭自动起草。')
  let view = await scene()
  for await (const text of lines) {
    const command = text.trim()
    if (command === '退出' || command === 'exit') break
    if (command === '网页') {
      if (!page) {
        page = createHostServer(host, playerToken, undefined, undefined, { frontendActions: front })
        await listenOnSafePort(page)
      }
      print(
        openPlayerPage(page.address().port, playerToken)
          ? '已请求打开默认浏览器。网页操作后，输入「菜单」可刷新终端选项。'
          : '未能打开 Windows 默认浏览器。仍可在终端操作。',
      )
      continue
    }
    if (command === '创作' || /^添加(?:\s|$)/u.test(command)) {
      const request = command === '创作' ? undefined : command.slice(2).trim()
      if (request === '') print('请在「添加」后写明想要的内容和地点。')
      else create(await inspect(), request)
      continue
    }
    if (command === '等待') {
      await running?.done
      continue
    }
    if (command === '自动' || command === '停止') {
      automatic = command === '自动'
      if (!automatic) running?.stop()
      print(
        automatic
          ? '开启公开物品落地后起草。每天至多一次，同物同地不重复请求。'
          : '已关闭自动起草。已送审的草稿可单独撤回。',
      )
      continue
    }
    if (command === 'codex' || command === 'claude') {
      const work = mkdtempSync(join(tmpdir(), 'perspectra-client-work-'))
      launchClient(command, grant, work)
      print('新终端使用客户端自己的账号与模型。请向它说明创作目标或允许它自行决定。送审后回此处输入「预览」。')
      print('独立客户端工作目录保留在 ' + work)
      continue
    }
    if (command === '预览') {
      await inspect()
      preview()
      continue
    }
    if (command === '确认' || command === '撤回') {
      await inspect()
      const row = host.directorReview().pending.find(r => r.ticket === shown)
      if (!row) {
        print('没有已预览且仍有效的提案，请重新预览。')
        continue
      }
      shown = undefined
      if (command === '撤回') {
        host.withdrawDirector(row.ticket)
        print('已撤回，未改变世界。')
        continue
      }
      let publication
      try {
        publication = await host.confirmDirector(row.ticket)
      } catch (error) {
        if (host.directorPublicationStatus(row.requestId)) throw error
        print('本次确认未生效。' + error.message)
        continue
      }
      if (publication.status !== 'loaded') throw new Error('已提交但加载未完成，请勿重复确认。')
      for (const [id, name] of labels(row.summary.operations)) published.set(id, name)
      print('发布完成。')
    } else if (command !== '菜单' && command) {
      if (page) {
        const now = await front.view()
        if (
          JSON.stringify(now.actions) !== JSON.stringify(view.actions) ||
          JSON.stringify(now.scene.recipients) !== JSON.stringify(view.scene.recipients)
        ) {
          print('舞台刚刚更新，请按最新选项操作。')
          view = await scene()
          continue
        }
        view = now
      }
      const input = playerInput(view, command)
      if (typeof input === 'string') {
        print(input)
        continue
      }
      if (live) print('正在处理本次操作，角色可能需要一些时间回应。')
      const result = await front.perform({ ...input, requestId: randomUUID(), actionId: randomUUID() })
      const updates = result.history.slice(view.history.length)
      for (const line of updates)
        print(line.speakerId && !line.interactionReceipt ? line.speaker + ' · ' + line.text : line.text)
      if (result.feedback?.message && (result.status === 'error' || !updates.length)) print(result.feedback.message)
    }
    view = await scene()
  }
} finally {
  terminal.close()
  try {
    if (page) {
      page.closeAllConnections()
      await new Promise(resolve => page.close(resolve))
    }
    running?.stop()
    await running?.done
    await client?.close()
    await review?.close()
    await host?.close()
    await model?.close()
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
