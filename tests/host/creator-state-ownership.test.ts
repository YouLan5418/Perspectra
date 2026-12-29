import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { compileWorldPackSource, validatePackAuthoring } from '@perspectra/world-pack'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { authoringValidators, validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { pluginConfigBook } from '../../apps/host/src/editor/plugin-config.ts'
import { officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { copyCards } from '../support/cards-fixture.ts'

function example() {
  const f = copyCards({ reward: { rule: 'auction', amount: 6, minimumBid: 7 } })
  onTestFinished(f.cleanup)
  const path = join(f.pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  function script(id: string, refs: object[] = []) {
    manifest.assetFiles.push('read.cjs')
    manifest.scripts = { gameplay: { entry: 'read.cjs' } }
    writeFileSync(path, JSON.stringify(manifest))
    writeFileSync(
      join(f.pack, 'read.cjs'),
      'module.exports=' +
        JSON.stringify({
          id,
          version: '1',
          dataVersion: 1,
          requiredServices: [],
          operations: [],
          configSchema: { type: 'object', properties: {}, additionalProperties: false },
          stateReferences: refs,
        }),
    )
  }
  function plugin() {
    const id = 'counter-service',
      version = '1.0.0'
    manifest.plugins[id] = { version }
    manifest.assetFiles.push('counter.json')
    writeFileSync(path, JSON.stringify(manifest))
    writeFileSync(join(f.pack, 'counter.json'), JSON.stringify({ signal: 'counter-power' }))
    writeFileSync(
      join(f.root, 'counter.plugin.json'),
      JSON.stringify({ id, version, name: 'Meter', services: ['content'] }),
    )
    const file = join(f.root, 'counter.mjs')
    writeFileSync(
      file,
      `
     export const hostApi='2.13'
     const id='counter-service'
     const configSchema={type:'object',properties:{signal:{type:'string'}},required:['signal']}
     export const packPlugin={id,version:'1.0.0',configFile:'counter.json',dataVersion:1,configSchema,
       editorFields:[{path:['signal'],reference:'state'}],
       generate:({signal},facts)=>({
         statusModules:[{declaration:{id:'counter',characters:[facts.playerId]},module:{
           definition:{statuses:[{key:'counter-power',label:'计数',type:'number',owner:'public',alwaysKnown:true}],actions:[]},
           initialize:ids=>({public:{'counter-power':3},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
           policy:()=>({operations:[]}),resolve:()=>({rejectReason:'只读'})
         }}],
         gameplay:[{id,version:'1',dataVersion:1,configSchema,requiredServices:['status'],operations:[],
           stateReferences:[{key:signal,scope:'world',type:'number',access:'read',version:1}]},
           {id:'counter:other',version:'1',dataVersion:1,configSchema,requiredServices:[],operations:[]}]
       })}
     export default function(ctx){ctx.effect(()=>ctx.content.register(packPlugin))}
   `,
    )
    return [{ id: 'counter', path: file, enabled: true, nativeAllowed: true }]
  }
  return { ...f, script, plugin }
}

it('includes selected official generated status without requiring an unrelated native installation', async () => {
  const { pack, script } = example()
  script('campus:stall', [{ key: 'cards-credit', scope: 'character', type: 'number', access: 'read', version: 1 }])
  const sim = await LensSimulation.open(pack)
  try {
    expect((await sim.statusTruth()).characters).toHaveProperty(['character:player', 'cards-credit'])
  } finally {
    await sim.close()
  }
  await validateInstalledPack(pack, [])
  const compiled = await compileWorldPackSource(pack, [])
  validatePackAuthoring(compiled, file => readFileSync(join(pack, file), 'utf8'), {
    content: officialPackPlugins,
    ...authoringValidators(pack),
  })
})
it('distinguishes an owning gameplay definition from a status service of the same plugin', async () => {
  const { pack, plugin } = example()
  await withAuthoringPlugins(plugin(), async () => {
    const sim = await LensSimulation.open(pack)
    try {
      expect((await sim.statusTruth()).public).toMatchObject({ 'counter-power': 3 })
    } finally {
      await sim.close()
    }
    const book = await pluginConfigBook(pack)
    const row = book.entries.find(e => e.id === 'counter-service')!
    if (!('stateInputs' in row)) throw new Error('Missing state input metadata')
    expect(row.stateInputs[0]?.candidates).toContain('counter-power')
    expect((await projectCapabilities(pack)).warnings.join(' ')).not.toContain('不能重复导入自己的状态')
  })
})
it('rejects a script that collides with a gameplay id nested in another generator', async () => {
  const { pack, plugin, script } = example()
  script('counter:other')
  const settings = plugin()
  await withAuthoringPlugins(settings, async () => {
    await expect(LensSimulation.open(pack)).rejects.toThrow(/GAMEPLAY_DUPLICATE_MODULE.*counter:other/)
    await expect(validateInstalledPack(pack, settings)).rejects.toThrow(/GAMEPLAY_DUPLICATE_MODULE.*counter:other/)
  })
})
