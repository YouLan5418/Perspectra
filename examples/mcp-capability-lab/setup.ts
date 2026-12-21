import { createHash, randomBytes } from 'node:crypto'
import { cp, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { compileWorldPackSource } from '@perspectra/world-pack'

export const noteUser = 'character:companion'
export const otherUser = 'character:friend'
const player = 'character:player'
const namespace = 'temporary-public-notes'
export const notesPlugin = resolve('examples/host-plugins/mcp-bridge/index.mjs')
export const demoPlugin = { id: 'demo-device', enabled: true, nativeAllowed: true,
  path: resolve('examples/host-plugins/demo-device.mjs') }
export const labPluginSecret = () => 'lab-fixture-' + randomBytes(18).toString('hex')
const object = (properties: object) => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)})
const text = (maxLength: number) => ({type:'string', maxLength, minLength:1})
const items = {type:'array',maxItems:10,items:object({title:text(80),excerpt:text(240)})}
const searchArgs = {query:text(120)}
const appendArgs = {title:text(80),line:text(240)}

export async function setupLab(root: string, options: { template?: string; required?: boolean; startup?: string; unbound?: boolean } = {}) {
  const packPath = join(root,'pack'), dataDirectory = join(root,'data'), notesPath = join(root,'public-notes.json')
  await mkdir(dataDirectory,{recursive:true})
  await cp(options.template ?? resolve('examples/world-packs/plugin-capabilities-demo'),packPath,{recursive:true})
  await cp(resolve('examples/mcp-capability-lab/notes.js'),join(packPath,'plugins','notes.js'))
  const manifestPath = join(packPath,'worldpack.source.json')
  const manifest = JSON.parse(await readFile(manifestPath,'utf8'))
  manifest.assetFiles.push('plugins/notes.js')
  await writeFile(manifestPath,JSON.stringify(manifest))
  const pluginsPath = join(packPath,'plugins.json')
  const layout = JSON.parse(await readFile(pluginsPath,'utf8'))
  layout.modules.push({
    id:'notes',entry:'plugins/notes.js',characters:[player,noteUser,otherUser],
    capabilities:[{id:'mcp-notes',version:'0.1.0',required:options.required ?? false,config:{}}],
  })
  await writeFile(pluginsPath,JSON.stringify(layout))
  const {packHash} = await compileWorldPackSource(packPath,[])
  const scope = {
    packHash, tenantId:'tenant:web-playtest', worldId:'world:web-playtest:'+packHash.slice(7,23),
    branchId:'branch:main',
    saveScope: createHash('sha256').update('perspectra-local-save-v1\0').update(await realpath(dataDirectory)).digest('hex'),
  }
  const configPath = join(root,'mcp-operator-config.json')
  const mapped = {
    servers:[{
      capabilityId:'mcp-notes',version:'0.1.0',transport:'stdio',command:process.execPath,
      args:[resolve('tests/fixtures/mcp-test-server.mjs'),notesPath,...(options.startup?[options.startup]:[])],
      scope:{...scope,...(options.unbound?{ saveScope:'0'.repeat(64) }:{})},useToken:true,allowExternalWrites:true,
      methods: {
        search:{mcpTool:'public_note_search',effect:'read',timeoutMs:650,actors:[player,noteUser],
          arguments:object(searchArgs),result:object({items}),
          wireArguments:object({...searchArgs,namespace:{const:namespace}}),wireResult:object({items,internal:text(1024)}),
          fixedArguments:{namespace}},
        append:{mcpTool:'public_note_append',effect:'external',timeoutMs:1000,actors:[player],
          arguments:object(appendArgs),result:object({ok:{const:true}}),
          wireArguments:object({...appendArgs,title:{...text(80),enum:['normal','decline','ambiguous','process-exit','invalid-output']},
            namespace:{const:namespace},operationId:text(200)}),
          wireResult:object({ok:{const:true}}),
          fixedArguments:{namespace},actionIdField:'operationId',noEffectContract:true},
      },
    }],
  }
  await writeFile(configPath,JSON.stringify(mapped,null,2))
  return {
    packPath, dataDirectory, notesPath, scope:{tenantId:scope.tenantId,worldId:scope.worldId,branchId:scope.branchId},
    plugins:[demoPlugin,{id:'mcp-bridge',enabled:true,nativeAllowed:true,path:notesPlugin,config:{configPath}}],
  }
}
