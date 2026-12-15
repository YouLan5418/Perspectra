/** Interactive local owner and player. A separate terminal runs the external MCP client on demand. */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { FrontendActions } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { startDirectorReview } from '../../apps/host/src/runtime/director-review.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { openDirectorClient } from '../host-plugins/mcp-bridge/director-client.mjs'
import { makeEmptyCampus } from './campus.ts'
import { launchClient } from './agent-launch.mjs'

const mode = process.argv[2] ?? 'blank'
if (!['blank', 'rain', 'notebook'].includes(mode)) throw new Error('请选择 blank、rain 或 notebook。')
const sample =
  mode === 'blank'
    ? undefined
    : JSON.parse(readFileSync(new URL('./' + mode + '-sample.json', import.meta.url), 'utf8'))
const brief = sample?.brief ?? '普通现代大学校园，无奇幻设定。'
const root = mkdtempSync(join(tmpdir(), 'perspectra-sandbox-'))
const packPath = join(root, 'campus')
const credential = () => randomBytes(32).toString('hex')
const terminal = createInterface({ input: process.stdin, terminal: process.stdin.isTTY === true })
const lines = terminal[Symbol.asyncIterator]()
const stop = () => terminal.close()
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
terminal.once('SIGINT', stop)
let host, review, model, client, shown
const print = s => console.log(stripVTControlCharacters(s))

try {
  const locations = makeEmptyCampus(packPath)
  const pack = await compileWorldPackSource(packPath, [])
  if (sample && pack.packHash !== sample.pack) throw new Error('示例世界包与实验记录不一致。')
  model = await startStubModel()
  model.decide = () => ({ decision: 'abstain' })
  host = await WorldHostRuntime.create({
    packPath,
    models: model.models,
    dataDirectory: join(root, 'world'),
    runtimeCreation: true,
    directorLabPackHash: pack.packHash,
  })
  const front = new FrontendActions(host)
  const token = credential()
  review = await startDirectorReview(credential(), host, { token, brief, locations })
  const grant = { PERSPECTRA_DIRECTOR_AGENT_ORIGIN: review.origin, PERSPECTRA_DIRECTOR_AGENT_TOKEN: token }
  const preview = () => {
    const row = host.directorReview().pending[0]
    shown = row?.ticket
    if (!row) return print('暂无待审提案。')
    print('待审内容，尚未发布。请检查地点、物品、角色自主性和公告。')
    print(JSON.stringify(row.summary.operations, null, 2))
    print('确认会整批发布到当前临时校园。也可输入「撤回」。')
  }
  const scene = async () => {
    const v = await front.view()
    print('当前位置 · ' + v.scene.locationName + '    已发布 ' + host.director.inspect().savedRequests.length + ' 批')
    print(v.actions.map((row, i) => i + 1 + '. ' + row.label).join('    '))
    return v
  }
  print('南桥大学 · 独立临时存档。关闭后清理。角色使用本地桩模型。')
  print('公开背景 · ' + brief)
  if (sample) {
    client = await openDirectorClient(review.origin, token)
    const { snapshot } = await client.call('director_inspect')
    const operations = sample.steps.find(step => step.status === 'prepared').operations
    const ready = await client.call('director_prepare', { snapshot, operations })
    if (!ready.draft) throw new Error(ready.error ?? '示例预检失败。')
    const queued = await client.call('director_propose', { draft: ready.draft })
    if (queued.status !== 'awaiting-owner') throw new Error(queued.error ?? '送审失败。')
    print('载入 Gemini 的实验原稿。样例回放不请求外部模型。')
    preview()
  }
  print('输入 codex 或 claude 启动本机客户端。输入「预览」「确认」「撤回」「菜单」或操作编号，输入「退出」结束。')
  let view = await scene()
  for await (const text of lines) {
    const command = text.trim()
    if (command === '退出' || command === 'exit') break
    if (command === 'codex' || command === 'claude') {
      const work = mkdtempSync(join(tmpdir(), 'perspectra-client-work-'))
      launchClient(command, grant, work)
      print('新终端使用客户端自己的账号与模型。请向它说明创作目标或允许它自行决定。送审后回此处输入「预览」。')
      print('独立客户端工作目录保留在 ' + work)
      continue
    }
    if (command === '预览') {
      preview()
      continue
    }
    if (command === '确认' || command === '撤回') {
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
      const publication = await host.confirmDirector(row.ticket)
      if (publication.status !== 'loaded') throw new Error('已提交但加载未完成，请勿重复确认。')
      print('发布完成。')
    } else if (command !== '菜单' && command) {
      const option = view.actions[Number(command) - 1] ?? view.actions.find(row => row.label === command)
      if (!option) {
        print('请按当前菜单选择。')
        continue
      }
      const count = view.history.length
      await front.perform({
        operation: 'perform',
        requestId: randomUUID(),
        actionId: randomUUID(),
        payload: { optionId: option.id },
      })
      for (const row of host.directorReview().pending) host.withdrawDirector(row.ticket)
      shown = undefined
      for (const line of (await front.view()).history.slice(count)) print(line.text)
    }
    view = await scene()
  }
} finally {
  terminal.close()
  try {
    await client?.close()
    await review?.close()
    await host?.close()
    await model?.close()
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
}
