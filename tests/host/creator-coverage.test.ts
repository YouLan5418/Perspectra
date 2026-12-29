import { randomUUID } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it } from 'vitest'
import { officialCardRules } from '@perspectra/plugins/cards'
import { configCandidates } from '../../packages/world-pack/src/editor-config.ts'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { activityPages } from '../../apps/host/src/editor/activity-pages.ts'
import { autonomyBook } from '../../apps/host/src/editor/autonomy.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { eventOptions } from '../../apps/host/src/editor/event-options.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { knowledgeFields } from '../../apps/host/src/editor/knowledge-fields.ts'
import { pacingBook } from '../../apps/host/src/editor/pacing-settings.ts'
import { pluginConfigBook } from '../../apps/host/src/editor/plugin-config.ts'
import { stageBook } from '../../apps/host/src/editor/stage.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { officialPackPlugins } from '../../apps/host/src/official-pack-metadata.ts'
import { projectPlayerView } from '../../apps/host/src/runtime/frontend-adapter.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'
import { B, C, copyCards, PLAYER } from '../support/cards-fixture.ts'
import { investigationFixture } from '../support/investigation-fixture.ts'
import { packFixture } from '../support/pack-fixture.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// Record a stage only after its assertions pass. A failed stage remains visible even if later stages cannot run.
const report: string[] = []
async function verify(name: string, step: string, check: () => Promise<void>) {
  const row = report.push('| ' + name + ' | ' + step + ' | 未通过 |') - 1
  await check()
  report[row] = '| ' + name + ' | ' + step + ' | 通过 |'
}
afterAll(() => {
  const summary = [
    '### 创作者工具样例检查',
    '',
    '| 样例 | 检查环节 | 结果 |',
    '| --- | --- | --- |',
    ...report,
    '',
  ].join('\n')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n')
  if (process.env.npm_lifecycle_event === 'test:creator-coverage') console.log(summary)
})

function temporaryPack() {
  const root = mkdtempSync(join(tmpdir(), 'creator-coverage-'))
  roots.push(root)
  const pack = join(root, 'pack')
  cpSync(packFixture('porch-note'), pack, { recursive: true })
  const path = join(pack, 'worldpack.source.json')
  return { root, pack, path, manifest: JSON.parse(readFileSync(path, 'utf8')) }
}

it('requires exactly one editing route for every official authorable plugin, using actual selected projects', async () => {
  const { pack, path, manifest } = temporaryPack()
  manifest.plugins['official-world-events'] = { version: '1' }
  manifest.assetFiles.push('world-events.json')
  writeFileSync(path, JSON.stringify(manifest))
  writeFileSync(join(pack, 'world-events.json'), JSON.stringify({ rules: [], grants: [] }))
  const { config } = pacingBook(pack)
  await editorCommand(pack, { operation: 'pacing-save', base: config, config: { ...config, cycleRounds: 5 } })
  await editorCommand(pack, { operation: 'actor-tree-enable' })
  const paced = (await exportProject(pack)).directory
  const samples = ['card-table', 'hill-ruins', 'trpg-pack', 'cross-scene-sms', 'character-autonomy']
  const projects = await Promise.all(
    [pack, paced, ...samples.map(name => packFixture(name))].map(async source => ({
      ...(await pluginConfigBook(source)),
      directory: await projectCapabilities(source),
    })),
  )
  for (const { directory } of projects) {
    expect(directory.coverage, directory.packId).toMatchObject({
      missing: [],
      issues: [],
      matched: directory.entries.length,
    })
  }
  // Check the editable source and its independent export, without
  // enabling this optional behavior in any shipped game.
  for (const book of projects.slice(0, 2)) {
    expect(book.selectedPlugins).toContain('official-actor-tree')
    expect(book.directory.entries.filter(e => e.id === 'plugin/official-actor-tree')).toHaveLength(1)
  }
  const tempo = projects.find(book => book.selectedPlugins.includes('official-pacing'))
  expect(tempo?.dedicated).toContainEqual(expect.objectContaining({ id: 'official-pacing', section: 'rules' }))
  for (const plugin of officialPackPlugins) {
    if (!plugin.configFile && !plugin.authoring?.length && !plugin.section) {
      report.push('| ' + plugin.id + ' | 无配置文件或创作声明 | 不适用 |')
      continue
    }
    const selected = projects.filter(book => book.selectedPlugins.includes(plugin.id))
    await verify(plugin.id, '工程发现与编辑入口', async () => {
      expect(selected.length, plugin.id + ' 缺少已启用的样例工程').toBeGreaterThan(0)
      for (const book of selected) {
        expect(book.directory.packHash).toBe(book.packHash)
        expect(book.directory.entries.filter(e => e.id === 'plugin/' + plugin.id)).toMatchObject([
          { route: book.dedicated.find(page => page.id === plugin.id)?.section ?? 'plugins' },
        ])
        const routes = [...book.dedicated, ...book.entries].filter(page => page.id === plugin.id)
        expect(routes, book.packId + ' › ' + plugin.id + ' 必须有且仅有一个编辑入口').toHaveLength(1)
      }
    })
  }
})

async function saveAndReopen(pack: string, id: string, value: unknown) {
  const { packHash } = await pluginConfigBook(pack)
  await editorCommand(pack, { operation: 'plugin-config-save', id, packHash, value })
  const next = await pluginConfigBook(pack)
  expect(next.validation).toBe('')
  expect(next.packHash).not.toBe(packHash)
  expect(JSON.parse(next.entries.find(e => e.id === id)!.text)).toEqual(value)
}
async function simulate(pack: string, check: (sim: LensSimulation) => Promise<void>) {
  const sim = await LensSimulation.open(pack)
  try {
    await check(sim)
  } finally {
    await sim.close()
  }
}

it('round-trips cards and starts each generated activity after export', async () => {
  const { pack, root } = copyCards()
  roots.push(root)
  const id = 'official-cards'
  const keys = officialCardRules.map(rule => 'cards-' + rule.id)
  await verify(id, '参与角色、奖励配置与重开', async () => {
    const book = await pluginConfigBook(pack)
    const entry = book.entries.find(row => row.id === id)!
    const choices = configCandidates(
      'plugin',
      { npcIds: [B, C] },
      { ...book, hints: entry.hints },
      ['npcIds', '0'],
      false,
      true,
    )?.map(c => c.id)
    expect(choices).toContain(B)
    expect(choices).not.toContain(PLAYER)
    expect(choices).not.toContain(C)
    await expect(
      editorCommand(pack, {
        operation: 'plugin-config-save',
        id,
        packHash: book.packHash,
        value: { npcIds: [PLAYER, C] },
      }),
    ).rejects.toThrow('非玩家')
    await saveAndReopen(pack, id, {
      npcIds: [B, C],
      npcMode: 'deterministic',
      seed: 11,
      reward: { rule: 'auction', amount: 5, minimumBid: 1 },
    })
  })
  await verify(id, '活动页、舞台、自主、知识与测试候选', async () => {
    const roles = await autonomyBook(pack)
    const knowledge = await knowledgeFields(pack)
    const { candidates } = await testsBook(pack)
    const lists = {
      活动页: (await activityPages(pack)).activities.map(m => m.key),
      舞台: (await stageBook(pack)).activityMenus.map(m => m.id),
      自主: roles.activityMenus.map(m => m.id),
      知识: knowledge.fields.find(f => f.path.join('.') === 'activity.activityKey')?.choices?.map(c => c.value),
      测试: candidates.activities.map(a => a.key),
    }
    for (const [name, list] of Object.entries(lists))
      for (const key of keys)
        expect(
          list?.filter(v => v === key),
          name + ' › ' + key,
        ).toHaveLength(1)
    expect(roles.statusKeys.filter(s => s.id === 'cards-credit')).toHaveLength(1)
    expect(candidates.characterKeys).toContain('cards-credit')
  })
  const { directory } = await exportProject(pack, join(root, 'export'))
  for (const key of keys)
    await verify(id, '导出推演与观察 · ' + key, () =>
      simulate(directory, async sim => {
        const runtime = sim.previewRuntime
        await runtime.activityAction({
          activityKey: key,
          activityId: null,
          revision: 0,
          operation: 'start',
          parameters: {},
          requestId: randomUUID(),
        })
        expect(projectPlayerView(await sim.state()).activityStage).toMatchObject({
          renderer: 'official-cards.table',
          activityKey: key,
        })
        expect(runtime.creatorInspection().statusTruth?.characters[PLAYER]).toMatchObject({ 'cards-credit': 0 })
      }),
    )
})

it('matches native-only editor candidates against actual runtime declarations and state', async () => {
  const { root, pack } = investigationFixture(2)
  roots.push(root)
  const id = 'scripts/gameplay'
  await verify(id, '配置与重开', () => saveAndReopen(pack, id, { energy: 3 }))
  await verify(id, '导出、推演、观察与跨页候选', async () => {
    const { directory } = await exportProject(pack, join(root, 'export'))
    const roles = await autonomyBook(pack)
    const { fields } = await knowledgeFields(pack)
    const { candidates } = await testsBook(pack)
    await simulate(directory, async sim => {
      const snapshot = sim.previewRuntime.creatorInspection()
      const states = snapshot.statusTruth?.characters[PLAYER]
      expect(states).toMatchObject({ energy: 3, clues: [], 'search-enabled': true })
      for (const key of Object.keys(states!)) {
        expect(
          roles.statusKeys.filter(s => s.id === key),
          '自主 › ' + key,
        ).toHaveLength(1)
        expect(
          fields.find(f => f.path.join('.') === 'knownStatus..key')?.choices?.map(c => c.value),
          '知识 › ' + key,
        ).toContain(key)
        expect(
          fields.some(f => f.path.join('.') === 'self.' + key),
          '知识 › 自己 › ' + key,
        ).toBe(true)
        expect(candidates.characterKeys, '测试 › ' + key).toContain(key)
      }
      expect(snapshot.gameplayOperations.map(op => op.id)).toContain('investigation:search')
      for (const op of snapshot.gameplayOperations) {
        expect(
          roles.operations.map(o => o.id),
          '自主 › ' + op.id,
        ).toContain(op.id)
        expect(candidates.interactions, '测试 › ' + op.id).toContain(op.id)
        expect(
          candidates.interactionParameters.find(p => p.id === op.id),
          '参数预览 › ' + op.id,
        ).toMatchObject({
          label: op.label,
          schema: { type: 'object' },
        })
      }
    })
  })
})

it('uses an unknown authorized generator from editing through simulation, then refuses it after revocation', async () => {
  const { root, pack, path, manifest } = temporaryPack()
  const id = 'notebook-' + randomUUID().slice(0, 8)
  const plugin = { id, version: '1.0.0' }
  const entry = join(root, 'notebook.mjs'),
    marker = join(root, 'started')
  manifest.plugins[id] = { version: plugin.version }
  manifest.assetFiles.push('notebook.json')
  writeFileSync(path, JSON.stringify(manifest))
  const file = join(pack, 'notebook.json')
  const original = { count: 1, extra: { tags: ['a', 'b'] } }
  writeFileSync(file, JSON.stringify(original))
  writeFileSync(
    join(root, 'notebook.plugin.json'),
    JSON.stringify({ ...plugin, name: 'Notebook', services: ['content'] }),
  )
  writeFileSync(
    entry,
    `
    import {writeFileSync} from 'node:fs'
    export const hostApi='2.0'
    export const packPlugin={...${JSON.stringify(plugin)},configFile:'notebook.json',dataVersion:1,
      configSchema:{type:'object',properties:{count:{type:'integer',minimum:0},reader:{type:'string'}},required:['count']},
      editorFields:[{path:['reader'],reference:'character',title:'读者'}],
      generate:(config,facts)=>({statusModules:[{declaration:{id:'notebook',characters:[facts.playerId]},module:{
        definition:{
          statuses:[{key:'notebook-stamp',label:'印章',type:'number',owner:'public',alwaysKnown:true}],
          actions:[{id:'read',label:'阅读',schema:{type:'object',properties:{},required:[],additionalProperties:false}}]
        },
        initialize:ids=>({public:{'notebook-stamp':config.count},characters:Object.fromEntries(ids.map(id=>[id,{}]))}),
        policy:()=>({operations:['read']}),
        resolve:()=>({rejectReason:'只读样例'})
      }}]})}
    export default function(ctx){writeFileSync(${JSON.stringify(marker)},'open');ctx.effect(()=>ctx.content.register(packPlugin))}
  `,
  )
  const setting = { id: 'approved', path: entry, enabled: true, nativeAllowed: true }
  const sample = '临时第三方内容插件'
  const current = await withAuthoringPlugins([setting], async () => {
    const book = await pluginConfigBook(pack)
    const field = book.entries.find(row => row.id === id)!
    const value = { ...original, count: 7, reader: book.player }
    await verify(sample, '发现、引用、保存、重开与扩展字段保留', async () => {
      expect(configCandidates('plugin', value, { ...book, hints: field.hints }, ['reader'])?.map(c => c.id)).toContain(
        book.player,
      )
      await saveAndReopen(pack, id, value)
      const directory = await projectCapabilities(pack)
      for (const key of ['plugin/' + id, 'state/notebook-stamp', 'operation/status:notebook-read']) {
        expect(
          directory.entries.find(e => e.id === key),
          key,
        ).toMatchObject({ source: { kind: 'plugin', ...plugin } })
      }
      expect(JSON.stringify(directory)).not.toContain(root)
      expect((await eventOptions(pack)).operations.map(op => op.id)).toContain('notebook-read')
    })
    await verify(sample, '导出、隔离推演与观察', async () => {
      const { directory } = await exportProject(pack, join(root, 'export'))
      expect(JSON.parse(readFileSync(join(directory, 'notebook.json'), 'utf8'))).toEqual(value)
      expect(existsSync(marker)).toBe(false)
      await simulate(directory, async sim => {
        expect(existsSync(marker)).toBe(true)
        expect(sim.previewRuntime.creatorInspection().statusTruth?.public).toMatchObject({ 'notebook-stamp': 7 })
      })
    })
    return (await pluginConfigBook(pack)).packHash
  })
  await verify(sample, '撤权后拒绝读取、候选与写回', () =>
    withAuthoringPlugins([{ ...setting, nativeAllowed: false }], async () => {
      const before = readFileSync(file, 'utf8')
      await expect(pluginConfigBook(pack)).rejects.toThrow('not allowed')
      await expect(projectCapabilities(pack)).rejects.toThrow('not allowed')
      await expect(eventOptions(pack)).rejects.toThrow('not allowed')
      await expect(
        editorCommand(pack, { operation: 'plugin-config-save', id, packHash: current, value: original }),
      ).rejects.toThrow('not allowed')
      expect(readFileSync(file, 'utf8')).toBe(before)
    }),
  )
})
