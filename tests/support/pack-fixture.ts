import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFixture } from '../fixtures/world-source.ts'

const roots = new Map<string, string>()
export function cleanupFixtures() {
  for (const root of roots.values()) rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  roots.clear()
}

export function packFixture(name: string, ...parts: string[]) {
  let root = roots.get(name)
  if (!root) {
    root = mkdtempSync(join(tmpdir(), 'wp-'))
    roots.set(name, root)
    writeFixture(join(root, name), name)
  }
  return join(root, name, ...parts)
}
