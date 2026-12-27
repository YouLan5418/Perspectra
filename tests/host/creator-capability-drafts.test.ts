import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activityPageCandidates } from '../../apps/host/src/editor/activity-page-candidates.ts'
import { projectCapabilities } from '../../apps/host/src/editor/capabilities.ts'
import { testsBook } from '../../apps/host/src/editor/tests.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { interactionsFile } from '../../apps/host/src/editor/interaction-compiler.ts'
import { interactionsDraft } from '../../apps/host/src/editor/interaction-script.ts'
import { manifestFile, readProject } from '../../apps/host/src/editor/project.ts'
import { packFixture } from '../support/pack-fixture.ts'

let root: string, pack: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'creator-capability-drafts-'))
  pack = join(root, 'source')
  cpSync(packFixture('porch-note'), pack, { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('does not register a disabled generated activity as a draft when its source is still editable', async () => {
  const key = 'read-note'
  const before = await projectCapabilities(pack)
  expect(before.entries.find(e => e.kind === 'activity' && e.key === key)?.source.kind).toBe('script')
  const path = join(pack, manifestFile)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  delete manifest.plugins['pack-scripts']
  writeFileSync(path, JSON.stringify(manifest))
  expect(readProject(pack).graphs.map(g => g.key)).toContain(key)
  await expect(activityPageCandidates(pack, { key })).rejects.toThrow('找不到当前活动')
  const { entries } = await projectCapabilities(pack)
  expect(entries.filter(e => (e.kind === 'activity' && e.key === key) || e.activity === key)).toEqual([])
})

it('replaces managed script declarations with the explicit draft on reopening an export', async () => {
  const operation = (id: string, label: string) => ({
    id,
    label,
    targetKind: id === 'porch:keep' ? 'scene-character' : 'self',
    allowNpc: false,
    responders: 'none',
    when: { kind: 'always' },
    effects: [],
  })
  const draft = {
    version: 1,
    variables: [{ key: 'old-state', label: '旧状态', type: 'number', initial: 1 }],
    interactions: [operation('porch:old', '旧操作'), operation('porch:keep', '原名称')],
    travelLocks: [],
  }
  writeFileSync(join(pack, interactionsFile), JSON.stringify(draft))
  const { directory } = await exportProject(pack, join(root, 'export'))
  expect(interactionsDraft(directory).mode).toBe('managed')
  const params = async () => (await testsBook(directory)).candidates.interactionParameters
  const original = (await params()).find(o => o.id === 'porch:keep')!
  expect(original.schema).toMatchObject({ required: ['recipientId'] })
  const before = await projectCapabilities(directory)
  expect(before.entries.filter(e => ['old-state', 'porch:old', 'porch:keep'].includes(e.key))).toHaveLength(3)
  writeFileSync(
    join(directory, interactionsFile),
    JSON.stringify({
      ...draft,
      variables: [],
      interactions: [operation('porch:keep', '新名称'), operation('porch:new', '新操作')],
    }),
  )
  const { entries } = await projectCapabilities(directory)
  const modified = await params()
  expect(modified.find(o => o.id === 'porch:keep')).toEqual({ ...original, label: '新名称' })
  expect(modified.find(o => o.id === 'porch:old')).toBeUndefined()
  expect(entries.filter(e => e.key === 'old-state' || e.key === 'porch:old')).toEqual([])
  for (const [key, title] of [
    ['porch:keep', '新名称'],
    ['porch:new', '新操作'],
  ]) {
    expect(entries.filter(e => e.key === key)).toMatchObject([{ kind: 'operation', title, source: { kind: 'draft' } }])
  }
})
