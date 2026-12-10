import { startObservatoryLab, windowsPlayer } from './harness.ts'

if (process.platform !== 'win32' || process.argv.length > 3)
  throw new Error('Usage: node --import tsx examples/unity-activity-lab/run-demo.ts [Windows Unity Player exe]')

const lab = await startObservatoryLab(process.argv[2] ?? windowsPlayer)
let stop!: () => void
const stopped = new Promise<void>(done => { stop = done })
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  const host = await lab.open()
  console.log('本机试玩链接（只供本次本机浏览器，不要分享）：\n' + host.url)
  console.log('开始「修复潮灯航标」，对准反光镜后切到 Unity 应用。回到网页对暮宁说「请扣稳中继」。再切到 Unity 锁住中继，最后回网页核对领奖。使用本机模型桩，无需模型密钥。')
  await Promise.race([stopped, lab.exited])
} finally {
  await lab.close()
}
