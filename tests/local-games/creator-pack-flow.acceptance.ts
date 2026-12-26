import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { it, expect } from 'vitest'
import { scanPackFlow } from '../../apps/host/src/editor/pack-flow.ts'

for (const pack of ['second-sola-unnamed-dream-native', 'status-market', 'model-girls-sweet-days']) {
  const root = resolve('examples/world-packs', pack)
  it.skipIf(!existsSync(join(root, 'worldpack.source.json')))('本地源包扫描 · ' + pack, () => {
    const report = scanPackFlow(root)
    expect(report.states.length).toBeGreaterThan(0)
    expect(report.audit.notes.join()).not.toContain('隔离读取失败')
    if (pack === 'second-sola-unnamed-dream-native') {
      expect(report.phases.length).toBeGreaterThan(1)
      expect(report.projects[0]?.milestones).toBeDefined()
      expect(report.events.length).toBeGreaterThan(0)
      expect(report.activities.some(a => a.beats.length)).toBe(true)
      expect(
        report.activities.some(a => Object.values(a.phaseLabels).some(label => /\p{Script=Han}/u.test(label))),
      ).toBe(true)
    } else if (pack === 'status-market') expect(report.knowledge.length).toBeGreaterThan(0)
    else expect(report.presets.hasPackPreset).toBe(true)
  })
}
