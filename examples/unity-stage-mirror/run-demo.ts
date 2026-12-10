import { createInterface } from 'node:readline'
import { executable, startStageMirrorLab } from './harness.ts'

if (process.platform !== 'win32' || process.argv.length > 3)
  throw new Error('Usage: node --import tsx examples/unity-stage-mirror/run-demo.ts [Windows Unity Player exe]')

const lab = await startStageMirrorLab()
const input = createInterface({ input: process.stdin })
let grant: Awaited<ReturnType<typeof lab.grant>> | undefined
let unity: ReturnType<typeof lab.launch> | undefined
let pending = Promise.resolve()
let stop!: () => void
const stopped = new Promise<void>(done => { stop = done })
const shutdown = () => { input.close(); stop() }
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
input.once('close', stop)

try {
  console.log('正式 Host 本机游戏链接（不分享）：\n' + lab.browserUrl)
  console.log('用网页选择普通攻击；Unity 只读显示回合和生命。终端：m 连接当前镜像，n 更换 5 分钟授权并打开，r 撤销，q 退出。')
  // The demo operator opted in by running this dedicated script; a normal Host never starts the listener.
  grant = await lab.grant()
  unity = lab.launch(grant, process.argv[2] ?? executable)
  input.on('line', line => {
    const command = line.trim().toLowerCase()
    if (command === 'q') { shutdown(); return }
    pending = pending.then(async () => {
      if (command === 'r') {
        grant?.revoke()
        console.log('Unity 舞台授权已撤销；网页不受影响。')
      } else if (command === 'n' || command === 'm') {
        await unity?.stop()
        if (command === 'n') {
          await grant?.close()
          grant = undefined
        }
        grant ??= await lab.grant()
        unity = lab.launch(grant, process.argv[2] ?? executable)
      }
    }).catch(error => console.error(error instanceof Error ? error.message : '镜像操作失败'))
  })
  await stopped
  await pending
} finally {
  input.close()
  await lab.close()
}
