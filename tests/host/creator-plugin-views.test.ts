import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { pluginConfigBook } from '../../apps/host/src/editor/plugin-config.ts'
import { pluginViews, bindDebugView } from '../../apps/host/src/plugin-views.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { copyCards, PLAYER } from '../support/cards-fixture.ts'

const configSchema = {
  type: 'object',
  properties: {
    energy: { type: 'integer', minimum: 0, maximum: 20 },
    mode: { type: 'string', enum: ['walk', 'run'] },
    note: { type: 'string' },
  },
  required: ['energy', 'mode'],
}
const editorView = {
  title: '值班室',
  groups: [
    {
      title: '巡逻',
      fields: [
        { key: 'energy', control: 'slider' },
        { key: 'mode', control: 'radio' },
      ],
    },
    { title: '备注', fields: [{ key: 'note', control: 'multiline', help: '仅供编辑' }] },
  ],
}
const debugView = {
  title: '巡逻记录',
  fields: [
    { key: 'watch-power', label: '精力', display: 'meter', max: 20 },
    { key: 'cards-credit', label: '其他插件的状态' },
  ],
}

it('rejects unsupported controls, duplicate bindings, getters and executable hints without disabling other surfaces', () => {
  const descriptor = { id: 'guard', configSchema, editorView, debugView }
  expect(pluginViews(descriptor)).toEqual({
    editor: editorView,
    debug: { ...debugView, fields: [debugView.fields[0], { ...debugView.fields[1], display: 'value' }] },
    warnings: [],
  })
  const field = { key: 'energy', control: 'slider' }
  let called = false
  for (const invalid of [
    [field, field],
    [{ key: 'missing' }],
    [{ key: 'energy', control: 'radio' }],
    [{ key: 'note', control: 'slider' }],
    [{ key: 'mode', control: 'multiline' }],
    [
      {
        ...field,
        onChange() {
          called = true
        },
      },
    ],
    [
      {
        get key() {
          called = true
          return 'energy'
        },
      },
    ],
    [{ key: '__proto__' }],
  ]) {
    const parsed = pluginViews({
      ...descriptor,
      editorView: { title: '坏面板', groups: [{ title: '坏分组', fields: invalid }] },
    })
    expect(parsed.editor).toBeUndefined()
    expect(parsed.debug?.title).toBe('巡逻记录')
    expect(parsed.warnings).toHaveLength(1)
  }
  const broken = pluginViews({
    ...descriptor,
    get debugView() {
      called = true
      return debugView
    },
  })
  expect(broken.debug).toBeUndefined()
  expect(broken.editor?.title).toBe('值班室')
  expect(called).toBe(false)
  expect(bindDebugView(descriptor, [{ key: 'watch-power', type: 'string', owner: 'public' }])).toBeUndefined()
})

it('binds the official score panel only when the pack explicitly enables the reward', async () => {
  const { pack, cleanup } = copyCards()
  try {
    const book = await pluginConfigBook(pack)
    expect(book.entries[0]?.editorView?.title).toBe('牌桌设置')
    const { entries } = await projectCapabilities(pack)
    expect(entries.find(e => e.id === 'editor/official-cards')?.title).toBe('牌桌设置')
    expect(entries.find(e => e.id === 'debug/official-cards')).toBeUndefined()
    const sim = await LensSimulation.open(pack)
    try {
      expect(sim.previewRuntime.creatorInspection().pluginDebugViews ?? []).toEqual([])
    } finally {
      await sim.close()
    }
  } finally {
    cleanup()
  }
})

it('uses only the approved plugin layout, validates full writes, and binds live diagnostics to the contributing plugin', async () => {
  const { root, pack, cleanup } = copyCards({ reward: { rule: 'auction', amount: 4, minimumBid: 1 } })
  try {
    const id = 'watch-' + randomUUID().slice(0, 8)
    const plugin = { id, version: '1.0.0' }
    const path = join(root, 'watch.mjs')
    const started = join(root, 'started')
    const file = join(pack, 'watch.json')
    const manifestPath = join(pack, 'worldpack.source.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.plugins[id] = { version: plugin.version }
    manifest.assetFiles.push('watch.json')
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const value = { energy: 3, mode: 'walk', note: 'CONFIG_ONLY', extension: { retained: true } }
    writeFileSync(file, JSON.stringify(value))
    writeFileSync(join(root, 'watch.plugin.json'), JSON.stringify({ ...plugin, name: 'Watch', services: ['content'] }))
    writeFileSync(
      path,
      `
    import {writeFileSync} from 'node:fs'
    export const hostApi='2.0'
    export const packPlugin={...${JSON.stringify({ ...plugin, editorView, debugView, configSchema })},configFile:'watch.json',dataVersion:1,
      generate:(config,facts)=>({statusModules:[{declaration:{id:'watch',characters:[facts.playerId]},module:{
        definition:{ statuses:[{key:'watch-power',label:'精力',type:'number',owner:'public',alwaysKnown:true}], actions:[] },
        initialize:ids=>({public:{'watch-power':config.energy},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
        policy:()=>({operations:[]}),
        resolve:()=>({rejectReason:'只读演示'})
      }}]})}
    export default function(ctx){writeFileSync(${JSON.stringify(started)},'yes');ctx.effect(()=>ctx.content.register(packPlugin))}
    `,
    )
    const setting = { id: 'approved', path, enabled: true, nativeAllowed: true }
    const current = await withAuthoringPlugins([setting], async () => {
      const book = await pluginConfigBook(pack)
      expect(book.entries.find(e => e.id === id)?.editorView).toEqual(editorView)
      const { entries } = await projectCapabilities(pack)
      expect(entries.find(e => e.id === 'editor/' + id)).toMatchObject({
        title: editorView.title,
        fields: ['energy', 'mode', 'note'],
      })
      expect(entries.find(e => e.id === 'debug/' + id)).toMatchObject({
        title: debugView.title,
        fields: ['watch-power'],
      })
      expect(entries.find(e => e.id === 'debug/official-cards')).toMatchObject({ fields: ['cards-credit'] })
      expect(existsSync(started)).toBe(false)
      const save = (energy: number) =>
        editorCommand(pack, {
          operation: 'plugin-config-save',
          id,
          packHash: book.packHash,
          value: { ...value, energy },
          editorView: {},
        })
      await expect(save(99)).rejects.toThrow()
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(value)
      await save(8)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...value, energy: 8 })
      const sim = await LensSimulation.open(pack)
      try {
        const snapshot = sim.previewRuntime.creatorInspection()
        expect(snapshot.statusTruth?.public['watch-power']).toBe(8)
        expect(snapshot.statusTruth?.characters[PLAYER]?.['cards-credit']).toBe(0)
        const views = snapshot.pluginDebugViews!
        expect(views.find(v => v.pluginId === id)).toEqual({
          pluginId: id,
          title: debugView.title,
          fields: [{ ...debugView.fields[0], owner: 'public' }],
        })
        expect(views.find(v => v.pluginId === 'official-cards')?.fields).toEqual([
          { key: 'cards-credit', owner: 'character', label: '纸灯积分', display: 'badge' },
        ])
        expect(JSON.stringify(views)).not.toContain('CONFIG_ONLY')
        expect(JSON.stringify(await sim.state())).not.toContain(debugView.title)
        views[0]!.title = '伪造'
        expect(sim.previewRuntime.creatorInspection().pluginDebugViews![0]!.title).not.toBe('伪造')
      } finally {
        await sim.close()
      }
      return (await pluginConfigBook(pack)).packHash
    })
    await withAuthoringPlugins([{ ...setting, nativeAllowed: false }], async () => {
      await expect(projectCapabilities(pack)).rejects.toThrow('not allowed')
      await expect(pluginConfigBook(pack)).rejects.toThrow('not allowed')
      await expect(
        editorCommand(pack, { operation: 'plugin-config-save', id, packHash: current, value }),
      ).rejects.toThrow('not allowed')
      await expect(LensSimulation.open(pack)).rejects.toThrow('not allowed')
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...value, energy: 8 })
    })
  } finally {
    cleanup()
  }
})
