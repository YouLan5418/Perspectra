import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { investigationFixture } from './investigation-fixture.ts'

/** Both public examples run unmodified through the pack's normal script providers. */
export function fieldStudyFixture() {
  const fixture = investigationFixture(3)
  const path = join(fixture.pack, 'worldpack.source.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const entry = 'scripts/activities/field-study.js'
  mkdirSync(join(fixture.pack, 'scripts/activities'), { recursive: true })
  copyFileSync('examples/gameplay/field-study.js', join(fixture.pack, entry))
  manifest.plugins['pack-scripts'] = {}
  manifest.assetFiles.push(entry)
  writeFileSync(path, JSON.stringify(manifest))
  return fixture
}
