import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setupLab } from './setup.ts'
import { startLab } from './lab.ts'

const root = await mkdtemp(join(tmpdir(),'perspectra-mcp-lab-'))
const paths = await setupLab(root)
const lab = await startLab(paths)
const input = createInterface({input:process.stdin,output:process.stdout,terminal:!!process.stdin.isTTY})
try {
  if (process.argv.includes('--check')) {
    await lab.perform('查阅测试笔记')
    await lab.perform('写入测试笔记')
    await lab.perform('测试外部结果未知')
    const diagnostic = await (await lab.operatorFetch()).json()
    console.log(JSON.stringify({notes:JSON.parse(await readFile(paths.notesPath,'utf8')).length,
      states:diagnostic.recent.map((row: {dispatch:string,settlement:string}) => [row.dispatch,row.settlement]),
      awaitingVerification:diagnostic.quarantine},null,2))
    if (!diagnostic.quarantine.length || !(await lab.view()).externalCapabilityNotice) process.exitCode = 1
  } else {
    console.log('公开示例，只有本机模型桩与临时笔记。浏览器：'+lab.webUrl+'/#token='+lab.token)
    console.log('可信操作者命令：ledger / verify <actionId> / q。专用诊断凭证不打印。')
    for await (const line of input) {
      const [cmd,id]=line.trim().split(/\s+/)
      if (cmd==='q') break
      if (cmd==='ledger') console.log(JSON.stringify(await (await lab.operatorFetch()).json(),null,2))
      if (cmd==='verify' && id) {
        // In this public fixture only: existence in its own isolated note book is positive evidence.
        let exists = false
        try { exists=JSON.parse(await readFile(paths.notesPath,'utf8')).some((row: {actionId:string}) => row.actionId===id) }
        catch { /* absence or unusable evidence does not prove no effect */ }
        if (!exists) console.log('没有外部执行证据，保留待核对；不会重发。')
        else console.log(JSON.stringify(await lab.runtime.reconcileExternalAction({actionId:id,outcome:'applied'})))
      }
    }
  }
} finally {
  input.close()
  await lab.close()
}
