import { createInterface } from 'node:readline'
import { startObservatoryLab, windowsPlayer } from './harness.ts'

const args = process.argv.slice(2)
const v2 = args.includes('--v2')
const paths = args.filter(value => value !== '--v2')
if (process.platform !== 'win32' || paths.length > 1)
  throw new Error('Usage: node --import tsx examples/unity-activity-lab/run-demo.ts [--v2] [Windows Unity Player exe]')

const lab = await startObservatoryLab(paths[0] ?? windowsPlayer, v2)
let stop!: () => void
const stopped = new Promise<void>(done => { stop = done })
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  const host = await lab.open()
  console.log('本机试玩链接（只供本次本机浏览器，不要分享）：\n' + host.url)
  console.log(v2
    ? '开始「修复雾港航标」，在网页请求校准铜镜并在 Unity 确认，回网页对暮宁说「请扣稳中继」。在 Unity 勾选可选唤醒后确认中继。'
    : '开始「修复潮灯航标」，对准反光镜后切到 Unity 应用。回到网页对暮宁说「请扣稳中继」。再切到 Unity 锁住中继，最后回网页核对领奖。')
  console.log('使用本机模型桩，无需模型密钥。')
  const tty = createInterface({ input: process.stdin })
  tty.on('line', raw => {
    const [cmd, id, ...details] = raw.trim().split(/\s+/)
    if (cmd === 'q') return stop()
    if (cmd === 'ledger') return console.table(host.runtime.externalActionLedger().map(entry => ({
      id: entry.actionId, capability: entry.capability, method: entry.method, dispatch: entry.dispatch, settlement: entry.settlement,
      attempt: entry.attempt,
      review: entry.dispatch === 'intent' || (entry.dispatch === 'queued' && entry.deadlineMs <= Date.now()),
      reason: entry.errorCode ?? '', conflicts: entry.conflicts,
    })))
    if (!id || !['retry', 'ack-inline', 'reconcile'].includes(cmd ?? '')) return
    void Promise.resolve().then(() => cmd === 'retry' ? host.runtime.retryExternalSettlement(id)
      : cmd === 'ack-inline' ? host.runtime.acknowledgeUnsettledInlineAction(id)
      : host.runtime.reconcileExternalAction({ ...JSON.parse(details.join(' ')), actionId: id }))
      .then(result => console.log(result), error => console.error(error instanceof Error ? error.message : 'operator command failed'))
  })
  if (v2) console.log('V2：Unity 锁定中继后自动结算，无需点核对或等待。终端：ledger / retry <actionId> / q')
  try { await Promise.race([stopped, lab.exited]) } finally { tty.close() }
} finally {
  await lab.close()
}
