import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import type { StateReferenceReport } from '../../apps/host/src/editor/state-references.ts'
import { writeFixture } from '../fixtures/world-source.ts'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'creator-ref-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function install(sample: 'lamp' | 'porch') {
  writeFixture(root, sample === 'lamp' ? 'prototype-g1' : 'porch-note')
  cpSync(join(import.meta.dirname, '../fixtures/creator-continuity/source', sample), root, { recursive: true })
}
const uses = (dir: string, id: string, activity?: string) =>
  editorCommand(dir, {
    operation: 'state-references',
    kind: activity ? 'local' : 'world',
    id,
    activity,
    action: 'delete',
  }) as Promise<StateReferenceReport>

it('distinguishes disclosures from proposals and private initial values from free text before and after publication', async () => {
  install('lamp')
  for (const dir of [root, (await exportProject(root)).directory]) {
    const source = dir === root ? 'creator-activities/light.json' : 'scripts/activities/light.js'
    const signal = await uses(dir, 'signal')
    expect(signal.references.filter(r => r.section === 'activity')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'light', choice: 'tell', source, path: 'nodes/1/reveals/0/key', access: 'read' }),
        expect.objectContaining({
          id: 'light',
          choice: 'tell',
          source,
          path: 'nodes/1/effects/0/ref',
          access: 'propose',
        }),
      ]),
    )
    const local = await uses(dir, 'rune', 'light')
    expect(local.references).toMatchObject([
      { id: 'light', choice: 'start', source, path: 'privateInitial/0/key', access: 'propose' },
    ])
    expect(local.impact?.blocked).toBe(true)
    expect((await uses(dir, 'rune', 'other')).references).toHaveLength(0)
  }
})

it('identifies the effective pacing progress reader, including when only the emitted script remains', async () => {
  install('porch')
  for (const dir of [root, (await exportProject(root)).directory]) {
    const draft = dir === root
    const report = await uses(dir, 'lantern')
    expect(report.references.filter(r => r.section === 'pacing')).toMatchObject([
      {
        source: draft ? 'creator-rules.json' : 'scripts/pacing.js',
        field: 'stagnation.progress',
        path: (draft ? 'tempo/config/' : '') + 'stagnation/progress/statuses/0',
        access: 'read',
      },
    ])
    expect(report.impact?.blocked).toBe(true)
  }
})
