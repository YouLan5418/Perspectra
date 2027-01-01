import { randomBytes, randomUUID } from 'node:crypto'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import type { RuntimeRoleModels } from '../../apps/host/src/model-connections.ts'
import { createHostServer } from '../../apps/host/src/runtime/http-server.ts'
import { startExternalDiagnostics } from '../../apps/host/src/runtime/external-diagnostics.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { listenOnSafePort } from '../../apps/host/src/safe-port.ts'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { demoPlugin, labPluginSecret, setupLab } from './setup.ts'

export const diagnosticsPath = '/operator/v1/external-capabilities'
type LabSetup = Awaited<ReturnType<typeof setupLab>>

/** A public pack with the same Host, HTTP frontend and SQLite as the production launcher. */
export async function startLab(paths: LabSetup, options: { enabled?: boolean; secret?: string; models?: RuntimeRoleModels } = {}) {
  const model = new ScriptedModel(false)
  const token = randomBytes(32).toString('hex')
  const operator = randomBytes(32).toString('hex')
  const secret = options.secret ?? labPluginSecret()
  const resources: (() => Promise<unknown>)[] = []
  let closing: Promise<unknown> | undefined
  const close = () => closing ??= Promise.allSettled([...resources].reverse().map(release => release()))
  try {
    const plugins = await loadHostPlugins(options.enabled === false ? [demoPlugin] : paths.plugins, {
      ...(options.enabled === false ? {} : {'mcp-bridge': {mcpToken:secret}}),
    })
    resources.push(() => plugins.close())
    const runtime = await WorldHostRuntime.create({
      packPath:paths.packPath,dataDirectory:paths.dataDirectory,models:options.models??model.models,capabilities:plugins.capabilities,
      plugins:options.models ? plugins.seams : {...plugins.seams,llmTransport:model.provider}, playerFeed:plugins.playerFeed, storyNodes:true,
    })
    resources.push(() => runtime.close())
    const web = createHostServer(runtime,token)
    resources.push(() => new Promise<void>(done => {web.close(() => done());web.closeAllConnections()}))
    const webUrl = `http://127.0.0.1:${await listenOnSafePort(web, '127.0.0.1')}`
    const grant = await startExternalDiagnostics(operator,runtime.externalDiagnosticsControl(() => plugins.capabilities.list()))
    resources.push(() => grant.close())
    const operatorApi = `http://127.0.0.1:${grant.port}`+diagnosticsPath
    const operatorFetch = (bearer = operator, instanceId: string = grant.instanceId, method = 'GET') =>
      fetch(operatorApi,{method,headers:{authorization:'Bearer '+bearer,'x-perspectra-instance':instanceId}})
    const view = async () => await (await fetch(webUrl+'/frontend-api/v1/view',{headers:{'x-playtest-token':token}})).json()
    const action = (operation: string,payload: object,actionId='act:'+randomUUID()) =>
      fetch(webUrl+'/frontend-api/v1/action',{
        method:'POST',headers:{'x-playtest-token':token,'content-type':'application/json'},
        body:JSON.stringify({operation,payload,actionId,requestId:'req:'+randomUUID()}),
      })
    const perform = async (label: string, actionId?: string) => {
      const row = (await view()).actions.find((option: {label:string}) => option.label === label)
      if (!row) throw new Error('Player option is not available: '+label)
      return action('perform',{optionId:row.id},actionId)
    }
    return {model,runtime,secret,token,grant,operator,operatorApi,operatorFetch,webUrl,view,action,perform,close}
  } catch (error) {
    await close()
    throw error
  }
}
