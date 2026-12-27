import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { withAuthoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { assistActivity } from '../../apps/host/src/editor/assistant.ts'
import { assistRulingScript, readHandActivity } from '../../apps/host/src/editor/adjudication-files.ts'
import { assistInteractionScript, interactionScript } from '../../apps/host/src/editor/interaction-script.ts'
import { readProject } from '../../apps/host/src/editor/project.ts'
import { packFixture } from '../support/pack-fixture.ts'

const roots: string[] = []
function copy(name: string) {
  const root = mkdtempSync(join(tmpdir(), 'assistant-capabilities-'))
  roots.push(root)
  const pack = join(root, 'pack')
  cpSync(packFixture(name), pack, { recursive: true })
  return { root, pack }
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const context = (prompt: string) => JSON.parse(prompt.split('\n').at(-1)!)

function guestProject() {
  const { root, pack } = copy('porch-note')
  const file = join(pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const plugin = { id: 'guest-notes', version: '1.0.0' }
  manifest.plugins[plugin.id] = { version: plugin.version }
  manifest.assetFiles.push('guest.json')
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(pack, 'guest.json'), JSON.stringify({ note: 'PRIVATE_CONFIG' }))
  const path = join(root, 'guest.mjs')
  writeFileSync(join(root, 'guest.plugin.json'), JSON.stringify({ ...plugin, name: 'Guest', services: ['rules'] }))
  writeFileSync(
    path,
    `export const hostApi='2.0'
    export const packPlugin={...${JSON.stringify(plugin)},configFile:'guest.json',configSchema:{type:'object',title:'PRIVATE_SCHEMA_TITLE',description:'PRIVATE_SCHEMA',properties:{note:{type:'string'}}}}
    export default function(){throw Error('PRIVATE_INSTALLER')}`,
  )
  const setting = { id: 'guest', enabled: true, path, nativeAllowed: true, config: { label: 'PRIVATE_HOST_SETTING' } }
  return { root, pack, plugin, setting }
}

it('gives a selected activity the project declarations without granting new graph fields or invoking an installed provider', async () => {
  const { root, pack, plugin, setting } = guestProject()
  const key = readProject(pack).graphs[0]!.key
  const call = (nativeAllowed: boolean) =>
    withAuthoringPlugins([{ ...setting, nativeAllowed }], () =>
      assistActivity(pack, { key, provider: 'codex', prompt: '调整开场' }, async (_provider, prompt) => {
        const { capabilities } = context(prompt)
        expect(prompt).not.toContain(root)
        expect(prompt).not.toContain('PRIVATE_')
        if (nativeAllowed) {
          expect(capabilities.entries).toContainEqual(expect.objectContaining({ kind: 'activity', key }))
          expect(capabilities.entries).toContainEqual(expect.objectContaining({ kind: 'plugin', key: plugin.id }))
        } else {
          expect(prompt).not.toContain(plugin.id)
          expect(capabilities.unavailable).toBe(true)
        }
        return '{"opening":"新的开场"}'
      }),
    )
  await call(true)
  await call(false)
  await expect(
    assistActivity(pack, { key, provider: 'codex', prompt: '新增字段' }, async () => '{"capabilities":[]}'),
  ).rejects.toThrow('助手补丁格式不正确')
  expect(readProject(pack).graphs[0]!.opening).toBe('新的开场')
})

it('keeps interaction drafts editable when a stored script fails compilation and never forwards the error', async () => {
  const { pack } = copy('investigation')
  const book = interactionScript(pack)
  const draft = { source: book.source, provider: 'codex', prompt: '调整搜查' }
  await assistInteractionScript(pack, draft, undefined, async (_provider, prompt) => {
    const { capabilities } = context(prompt)
    expect(capabilities.entries).toContainEqual(
      expect.objectContaining({ kind: 'operation', key: 'investigation:search' }),
    )
    expect(capabilities.entries).toContainEqual(
      expect.objectContaining({ kind: 'state', key: 'energy', owner: 'character' }),
    )
    expect(JSON.stringify(capabilities)).not.toContain('clue:letter')
    return book.source
  })
  writeFileSync(join(pack, book.base.path), 'throw Error("PRIVATE_FAILURE")')
  const failure = runEditorCli(['assistant-capabilities', pack])
  await expect(failure).rejects.toThrow('工程能力目录不可用')
  await expect(failure).rejects.not.toThrow('PRIVATE_FAILURE')
  const preview = await assistInteractionScript(pack, draft, undefined, async (_provider, prompt) => {
    expect(context(prompt).capabilities.unavailable).toBe(true)
    expect(prompt).not.toContain('PRIVATE_FAILURE')
    return book.source
  })
  expect(preview.operations.map(op => op.id)).toContain('investigation:search')
  expect(readFileSync(join(pack, book.base.path), 'utf8')).toContain('PRIVATE_FAILURE')
})

it('keeps hand-authored activity operations scoped to the selected activity', async () => {
  const { pack } = copy('multiple-activities')
  const key = 'invite'
  const { source } = readHandActivity(pack, key)
  const proposal = await assistRulingScript(
    pack,
    { kind: 'activity', key, source, prompt: '调整邀约', provider: 'claude' },
    undefined,
    async (_provider, prompt) => {
      const { capabilities } = context(prompt)
      expect(capabilities.entries).toContainEqual(expect.objectContaining({ key: 'activity:respond', activity: key }))
      expect(prompt).not.toContain('轮流猜数字')
      expect(JSON.stringify(capabilities)).not.toContain('activity:guess')
      return source
    },
  )
  expect(proposal.source).toBe(source.trim())
})

it('bounds the declaration list and keeps an explicitly requested operation even on a large project', async () => {
  const { pack } = copy('investigation')
  const book = interactionScript(pack)
  writeFileSync(
    join(pack, book.base.path),
    book.source +
      `
    for(let n=0;n<48;n++) module.exports.operations.push({
      ...module.exports.operations[0],id:'archive:lookup-'+n,ui:{label:'查找档案编号第'+n+'页'}
    })
    // UNSELECTED_SCRIPT_BODY`,
  )
  const cli = (await runEditorCli(['assistant-capabilities', pack])) as { entries: { id: string }[] }
  expect(cli).toMatchObject({ incomplete: true })
  expect(cli.entries.length).toBeLessThanOrEqual(32)
  expect(Buffer.byteLength(JSON.stringify(cli.entries))).toBeLessThanOrEqual(4096)
  await expect(runEditorCli(['assistant-capabilities', pack, '--query', 'lookup-47'])).resolves.toMatchObject({
    entries: [{ id: 'operation/archive:lookup-47' }],
    incomplete: false,
  })
  await assistInteractionScript(
    pack,
    { source: book.source, prompt: '查找档案编号第47页', provider: 'dsh' },
    undefined,
    async (_provider, prompt) => {
      const { capabilities } = context(prompt)
      expect(prompt).not.toContain('UNSELECTED_SCRIPT_BODY')
      expect(capabilities.incomplete).toBe(true)
      expect(capabilities.entries).toContainEqual(expect.objectContaining({ key: 'archive:lookup-47' }))
      expect(capabilities.entries.length).toBeLessThanOrEqual(32)
      expect(Buffer.byteLength(JSON.stringify(capabilities.entries))).toBeLessThanOrEqual(4096)
      return book.source
    },
  )
})

it('queries compact declarations by visible title, key, scoped ID and provider and resolves an exact detail', async () => {
  const pack = packFixture('multiple-activities')
  const query = (...args: string[]) => runEditorCli(['assistant-capabilities', pack, ...args])
  const id = 'operation/invite/activity:respond'
  const answer = { id, kind: 'operation', key: 'activity:respond', title: '回应邀请', activity: 'invite' }
  const summary = await query()
  expect(summary).toMatchObject({
    notice: expect.any(String),
    incomplete: expect.any(Boolean),
    entries: expect.arrayContaining([expect.objectContaining({ kind: 'activity', key: 'invite' })]),
  })
  expect(summary).not.toHaveProperty('packHash')
  expect(JSON.stringify(summary)).not.toContain('scripts/activities/')
  for (const term of ['应邀', ':RESPON', id]) {
    await expect(query('--query', term)).resolves.toMatchObject({ entries: [answer], incomplete: false })
  }
  await expect(runEditorCli(['capabilities', pack, id])).resolves.toMatchObject({
    entries: [{ ...answer, source: { kind: 'script' } }],
  })
  await expect(query('--query', '没有匹配声明')).resolves.toMatchObject({ entries: [], incomplete: false })
  await expect(
    runEditorCli(['assistant-capabilities', packFixture('hill-ruins'), '--query', 'official-rpg']),
  ).resolves.toMatchObject({
    entries: expect.arrayContaining([expect.objectContaining({ kind: 'state', key: 'rpg-hp' })]),
  })
})

it('limits activity queries to the selected activity and rejects ambiguous arguments', async () => {
  const pack = packFixture('multiple-activities')
  const query = (...args: string[]) => runEditorCli(['assistant-capabilities', pack, ...args])
  await expect(runEditorCli(['assistant-capabilities', '--help'])).resolves.toMatchObject({
    usage: expect.stringContaining('--activity'),
  })
  const scoped = (await query('--activity', 'invite')) as { entries: { id: string }[] }
  expect(scoped.entries.map(e => e.id).sort()).toEqual([
    'activity/invite',
    'operation/invite/activity:cancel',
    'operation/invite/activity:finish',
    'operation/invite/activity:respond',
  ])
  await expect(query('--query', 'activity:quit', '--activity', 'guess')).resolves.toMatchObject({
    entries: [{ id: 'operation/guess/activity:quit' }],
  })
  for (const args of [
    ['--activity', 'missing'],
    ['--query'],
    ['--query', ' '],
    ['--unknown', 'invite'],
    ['invite'],
    ['--query', 'invite', 'extra'],
    ['--query', 'invite', '--query', 'guess'],
    ['--activity', 'invite', '--activity', 'guess'],
  ])
    await expect(query(...args)).rejects.toThrow()
})

it('loads approved --plugins for a real CLI query without exposing the configuration or revoked plugin', async () => {
  const { root, pack, plugin, setting } = guestProject()
  const settings = join(root, 'settings.json')
  const query = (nativeAllowed: boolean) => {
    writeFileSync(settings, JSON.stringify([{ ...setting, nativeAllowed }]))
    return spawnSync(
      process.execPath,
      [
        '--disable-warning=ExperimentalWarning',
        '--import',
        'tsx',
        'apps/host/src/cli/worldpack.ts',
        'editor',
        'assistant-capabilities',
        pack,
        '--query',
        'guest',
        '--plugins',
        settings,
      ],
      { encoding: 'utf8', windowsHide: true },
    )
  }
  const allowed = query(true)
  expect(allowed.status, allowed.stderr).toBe(0)
  expect(JSON.parse(allowed.stdout)).toMatchObject({
    entries: [{ kind: 'plugin', id: 'plugin/' + plugin.id, key: plugin.id }],
  })
  expect(allowed.stdout).not.toContain(root)
  expect(allowed.stdout).not.toContain('PRIVATE_')
  await expect(
    runEditorCli(['assistant-capabilities', pack, '--query', 'PRIVATE_SCHEMA_TITLE'], [setting]),
  ).resolves.toMatchObject({ entries: [] })
  const denied = query(false)
  expect(denied.status).toBe(1)
  expect(denied.stdout).toBe('')
  expect(JSON.parse(denied.stderr)).toMatchObject({ message: expect.any(String) })
  expect(denied.stderr).not.toContain(root)
  expect(denied.stderr).not.toMatch(/guest-notes|PRIVATE_|native execution is not allowed/)
}, 30000)
