import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { pageFieldValue } from '../../../apps/host/src/runtime/activity-page-rules.ts'
import { activityPageCandidates } from '../../../apps/host/src/editor/activity-page-candidates.ts'
import { exportProject } from '../../../apps/host/src/editor/export.ts'
import { readProject, saveGraph } from '../../../apps/host/src/editor/project.ts'
import { operationGrantBook } from '../../../apps/host/src/editor/operation-grants.ts'
import { projectPlayerView } from '../../../apps/host/src/runtime/frontend-adapter.ts'
import { openRpgWorld } from '../../support/rpg-fixture.ts'

it('preserves an existing activity page button without registering or running its alias as a second action', async () => {
  const root = mkdtempSync(join(tmpdir(), 'operation-button-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  const key = 'read-note',
    id = 'status:take'
  const before = readProject(source).graphs.find(g => g.key === key)!
  saveGraph(source, before, {
    ...before,
    choices: before.choices.map(c => (c.id === 'leave' ? { ...c, operation: { id, version: 1, mode: 'bind' } } : c)),
  })
  const candidates = await activityPageCandidates(source, { key })
  expect(candidates.operations).toContainEqual({ id: 'activity:leave', label: '先不拆' })
  expect((await operationGrantBook(source)).operations.map(row => row.id)).not.toContain('activity:read-note:leave')
  const { directory } = await exportProject(source, join(root, 'out'))
  const world = await openRpgWorld(directory, join(root, 'data'))
  try {
    const start = await world.runtime.activityAction({
      activityKey: key,
      activityId: null,
      revision: 0,
      operation: 'start',
      parameters: {},
      requestId: 'start',
    })
    const view = projectPlayerView(start)
    const available = { source: 'available', key: 'activity:leave' } as const
    expect(pageFieldValue(available, view)).toBe(true)
    expect(pageFieldValue(available, { ...view, activity: { ...view.activity!, key: 'other' } })).toBe(false)
    const pick = view.actions.find(a => a.activityBinding?.id === 'leave')!
    expect(pick.activityBinding).toEqual({ key, id: 'leave' })
    expect(pick.action.parameters.definitionRef).toEqual({ id, version: 1 })
    const n = world.events().length
    const end = await world.runtime.perform(pick.action, undefined, 'pickup')
    expect(pageFieldValue(available, projectPlayerView(end))).not.toBe(true)
    const delta = world.events().slice(n)
    expect(delta.filter(e => e.eventType === 'status.updated')).toHaveLength(1)
    expect(delta.filter(e => e.eventType === 'activity.updated')).toHaveLength(1)
  } finally {
    await world.close()
  }
}, 30000)
