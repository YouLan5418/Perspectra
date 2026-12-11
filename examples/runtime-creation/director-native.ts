
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import type { startDirectorPhase2Lab } from './phase2-demo.ts'

type Lab = Pick<Awaited<ReturnType<typeof startDirectorPhase2Lab>>, 'grant'|'carrierToken'>

export async function launchDirectorUnity(executable: string, lab: Lab, steps?: readonly object[]) {
  const root=await mkdtemp(join(tmpdir(),'perspectra-director-unity-'))
  const trace=join(root,'steps.jsonl'), log=join(root,'player.log'), script=join(root,'steps.json')
  const vars=Object.fromEntries(['SystemRoot','WINDIR','PATH','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA'].map(k=>[k,process.env[k]]))
  try {
    if(steps)await writeFile(script,JSON.stringify({steps}))
    const proc=spawn(resolve(executable),[
      '-logFile',log,'-screen-fullscreen','0','-screen-width','960','-screen-height','720',
      ...(steps?['-batchmode','-nographics']:[]),
    ],{cwd:root,windowsHide:!!steps,stdio:'ignore',env:{...vars,
      PERSPECTRA_CARRIER_URL:'ws://127.0.0.1:'+lab.grant.port+'/carrier/v1',
      PERSPECTRA_CARRIER_INSTANCE:lab.grant.instanceId,PERSPECTRA_CARRIER_WORLD:lab.grant.worldId,
      PERSPECTRA_CARRIER_BRANCH:lab.grant.branchId,PERSPECTRA_CARRIER_PLAYER:lab.grant.playerId,
      PERSPECTRA_CARRIER_TOKEN:lab.carrierToken,PERSPECTRA_CARRIER_DIRECTOR_PRESENTATION:'1',
      ...(steps?{PERSPECTRA_CARRIER_SCRIPT:script,PERSPECTRA_CARRIER_TRACE:trace}:{}),
    }})
    const exit=new Promise<number|null>((done,reject)=>{
      proc.once('error',reject);proc.once('close',done)
    })
    const watchdog=steps?setTimeout(()=>proc.kill(),100_000):undefined
    void exit.finally(()=>clearTimeout(watchdog)).catch(()=>{})
    return {
      trace,log,exit,
      async close(){
        if(proc.exitCode===null&&proc.signalCode===null)proc.kill()
        await exit.catch(()=>{})
        await rm(root,{recursive:true,force:true,maxRetries:3})
      },
    }
  } catch(error){
    await rm(root,{recursive:true,force:true,maxRetries:3})
    throw error
  }
}
