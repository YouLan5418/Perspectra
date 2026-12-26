import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { flowContent } from '../../apps/launcher/src/creator/pack-flow-model.ts'
import { loadReflectionConfig } from '../../apps/host/src/runtime/reflection-source.ts'
import { parseReflectionConfig } from '@perspectra/providers/mind'
import { scanPackFlow, type PackFlowReport } from '../../apps/host/src/editor/pack-flow.ts'
import { validateInstalledPack } from '../../apps/host/src/pack-validation.ts'
import { loadAutonomySource, loadCommunicationSource } from '../../apps/host/src/runtime/gameplay-source.ts'
import { writeFixture } from '../fixtures/world-source.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'effective-flow-'))
  roots.push(root)
  writeFixture(root, 'cross-scene-sms')
  mkdirSync(join(root, 'cfg'))
  const read = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'))
  const put = (file: string, value: unknown) => writeFileSync(join(root, file), JSON.stringify(value))
  const manifest = read('worldpack.source.json')
  const report = async () => {
    put('worldpack.source.json', manifest)
    await validateInstalledPack(root, [])
    const pack = await compileWorldPackSource(root)
    const result = (await editorCommand(root, { operation: 'pack-flow' })) as PackFlowReport
    return { result, pack }
  }
  return { root, read, put, manifest, report }
}

it.each(['selected', 'disabled', 'default'])(
  'reads active communication instead of guessing a file name (%s)',
  async mode => {
    const f = fixture()
    f.put('cfg/phone.json', { ...f.read('communication.json'), medium: '电话' })
    f.manifest.assetFiles.push('cfg/phone.json')
    if (mode === 'selected') f.manifest.plugins['official-communication'] = { config: 'cfg/phone.json' }
    if (mode === 'disabled') delete f.manifest.plugins['official-communication']
    const { result, pack } = await f.report()
    const expected = loadCommunicationSource(f.root, pack)?.config ?? {}
    expect(result.communication).toEqual(expected)
    expect(scanPackFlow(f.root).communication).toEqual(expected)
  },
)

it('resolves an explicitly selected autonomy file for both trigger data and its source location', async () => {
  const f = fixture()
  f.manifest.plugins['official-autonomy'] = { config: 'cfg/wake.json' }
  f.manifest.assetFiles.push('cfg/wake.json')
  f.put('cfg/wake.json', {
    characters: [
      {
        characterId: 'character:companion',
        interactions: [],
        locationIds: ['location:front-room', 'location:back-room'],
        opportunities: 1,
        triggers: [{ statusKey: 'day', to: 2 }],
      },
    ],
  })
  const { result, pack } = await f.report()
  expect(result.autonomy).toEqual(loadAutonomySource(f.root, pack)?.config)
  expect(result.nodes.some(n => n.kind === '唤醒' && n.file === 'cfg/wake.json')).toBe(true)
})

it('displays all memory shards and compiler defaults, even when the first shard omits an actor', async () => {
  const f = fixture()
  const m = f.read('memory.json')
  f.put('memory.json', { ...m, characters: m.characters.slice(0, 1) })
  f.put('cfg/other.json', { ...m, characters: [{ ...m.characters[1], profile: 'deep', attentionTopics: ['雨'] }] })
  f.manifest.memoryFiles.push('cfg/other.json')
  const { result, pack } = await f.report()
  expect(result.memory.characters).toEqual(pack.content.memory)
})

it('does not execute unselected author scripts or include unlisted reflection when scanning a compiled source', async () => {
  const f = fixture()
  delete f.manifest.plugins['pack-scripts']
  delete f.manifest.scripts
  f.put('cognition-reflection.json', { triggers: [{ key: 'stage', kind: 'status' }] })
  const { result } = await f.report()
  expect(result.reflections).toEqual([])
  expect(result.operations).toEqual([])
})

it('expands the supported beat-to-NPC reflection shorthand exactly like the Host', async () => {
  const f = fixture()
  const file = 'cognition-reflection.json'
  f.manifest.assetFiles.push(file)
  f.put(file, { arrival: ['character:companion'] })
  const { result, pack } = await f.report()
  const effective = loadReflectionConfig(f.root, pack, parseReflectionConfig)
  expect(effective.triggers).toHaveLength(1)
  expect(result.reflections).toEqual(effective.triggers.map((row, index) => ({ ...row, index })))
  const { roles } = flowContent(result)
  expect(roles.find(r => r.id === 'character:companion')?.children?.some(row => row.kind === '反思')).toBe(true)
})

it.each([
  ['present', '在场'],
  ['witnesses', '目击'],
  [undefined, '目击'],
] as const)(
  'renders the dynamic reflection audience %s without treating it as a fixed character list',
  async (actors, label) => {
    const f = fixture()
    const file = 'cognition-reflection.json'
    f.manifest.assetFiles.push(file)
    f.put(file, { triggers: [{ kind: 'conversation', actors, channels: ['message'] }] })
    const { result, pack } = await f.report()
    const { roles } = flowContent(result)
    const npc = roles.find(r => r.id === 'character:companion')!,
      player = roles.find(r => r.id === result.playerId)!
    expect(result.reflections[0]).toMatchObject(loadReflectionConfig(f.root, pack, parseReflectionConfig).triggers[0]!)
    expect(npc.children?.find(row => row.kind === '反思')?.lines.join()).toContain(label)
    expect(player.children?.some(row => row.kind === '反思')).toBe(false)
  },
)

it('keeps an invalid selected communication asset visible as a diagnostic without showing the old default', async () => {
  const f = fixture()
  f.manifest.plugins['official-communication'] = { config: 'cfg/phone.json' }
  f.manifest.assetFiles.push('cfg/phone.json')
  f.put('worldpack.source.json', f.manifest)
  writeFileSync(join(f.root, 'cfg/phone.json'), '{')
  await expect(validateInstalledPack(f.root, [])).rejects.toThrow()
  const report = (await editorCommand(f.root, { operation: 'pack-flow' })) as PackFlowReport
  expect(report.communication).toEqual({})
  expect(report.audit.notes.join()).toContain('cfg/phone.json')
  expect(report.playerId).toBe('character:player')
})
