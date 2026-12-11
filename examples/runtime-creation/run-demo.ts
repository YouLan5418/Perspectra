import { createInterface } from 'node:readline/promises'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { startStubModel } from '../../tests/support/stub-model.ts'
import { greenhouse, greenhouseBatch, greenhouseNpc, makeGreenhouseDemoPack, makeGreenhousePhase1Pack } from './greenhouse.ts'

const root = mkdtempSync(join(tmpdir(), 'perspectra-director-demo-'))
const packPath = join(root, 'pack')
const phase1 = process.argv.includes('--phase1')
const model = await startStubModel()
const terminal = createInterface({ input: process.stdin, output: process.stdout })
const stop = new AbortController()
const interrupt = () => stop.abort()
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)
terminal.on('SIGINT', interrupt)
let runtime: WorldHostRuntime | undefined
let server: ReturnType<typeof createHostServer> | undefined
try {
  if (phase1) makeGreenhousePhase1Pack(packPath)
  else makeGreenhouseDemoPack(packPath)
  model.decide = actor => actor === (phase1 ? greenhouseNpc : 'character:director-greenhouse')
    ? { decision: 'publish', segments: [{ type: 'speech', text: '欢迎来温室。今天要一起整理种子包吗？' }] }
    : { decision: 'abstain' }
  runtime = await WorldHostRuntime.create({ packPath, dataDirectory: join(root,'data'),
    models: model.models, runtimeCreation: true, storyNodes: true,
  })
  const token = randomBytes(32).toString('hex')
  server = createHostServer(runtime, token)
  const port = await listenOnSafePort(server)
  console.log('本机试玩页（仅当前会话，不要分享）：http://127.0.0.1:' + port + '/#token=' + token)
  const preview = runtime.director.prepare(phase1 ? greenhouseBatch : greenhouse)
  runtime.director.propose(preview.ticket!)
  console.log('提案预览（还未生效）：', JSON.stringify(preview.summary, null, 2))
  const answer = await terminal.question('要发布到这条临时故事线，请输入「确认」，直接回车则不发布：', { signal: stop.signal })
  if (answer === '确认') {
    const result = await runtime.confirmDirector(preview.ticket!)
    if (result.status === 'loaded') {
      console.log('已发布。网页会自动更新。前往旧温室，向学姐说一句话，然后快进到两天后的深夜。')
      if (phase1)
        console.log('在后室找出水阀钥匙，再回旧温室。开始「温室委托」后依次抽取、接受、交付，查看「温室已解锁」和 1 枚园艺纪念章。')
      else
        console.log('读完通知后开始「温室开放日」，按抽取、接受、交付、离开的顺序操作。')
    } else {
      console.log('提案已经落盘，但没加载成功：', result.requestId)
      console.log('不要重新确认同一提案。正式使用时应重开同一存档；此演示的临时档结束会清理。')
    }
  } else {
    runtime.withdrawDirector(preview.ticket!)
    console.log('没有发布任何内容。')
  }
  await terminal.question('按回车关闭演示并清理临时存档。', { signal: stop.signal })
} catch (error) {
  if (!stop.signal.aborted) throw error
} finally {
  terminal.close()
  if (server) {
    const http = server
    http.closeAllConnections()
    await new Promise<void>(done => http.close(() => done()))
  }
  await runtime?.close()
  await model.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
