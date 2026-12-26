import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { brandId } from '@perspectra/sdk/contracts'
import { WorldStore } from '@perspectra/core/store'
import { retireTailResults, type TailRecord } from '../../apps/host/src/tail-storage.ts'
import { createUtility } from '../../packages/memory-core/src/node/utility.ts'

function candidate() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'attempt-log-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const id = randomUUID(),
    dir = '.tail/results/' + id,
    path = join(root, dir),
    memory = join(path, 'memory-core')
  mkdirSync(memory, { recursive: true })
  const address = {
    tenantId: brandId('tenant:log', 'TenantId'),
    worldId: brandId('world:log', 'WorldId'),
    branchId: brandId('branch:main', 'BranchId'),
  }
  const store = new WorldStore(join(path, 'world.sqlite'))
  store.createBranch(address)
  const { headSeq, tick } = store.head(address)
  store.close()
  const old: TailRecord = {
    id,
    base: randomUUID(),
    input: { text: 'hello' },
    environment: 'fixture',
    headSeq,
    tick,
    activityRandom: [],
    selected: id,
    candidates: [{ id, directory: dir, headSeq, tick }],
  }
  writeFileSync(join(path, '.managed-result.json'), JSON.stringify({ version: id }))
  const current = { version: randomUUID(), directory: '.', tail: null }
  writeFileSync(join(root, 'current-world.json'), JSON.stringify(current))
  const tracePath = join(memory, 'utility-attempts.jsonl')
  const attempt = createUtility(
    {
      protocol: 'openai',
      model: 'stub',
      endpoint: 'https://model.invalid/v1/chat/completions',
      apiKey: 'private-test-key',
    },
    new AbortController().signal,
    async () => Response.json({ choices: [{ message: { content: '{"atoms":[]}' }, finish_reason: 'stop' }] }),
    { tracePath },
  )
  return { path, memory, tracePath, attempt, retire: () => retireTailResults(root, old, current, address) }
}

it('rotates the official utility attempt stream without exposing source material or credentials', async () => {
  const { tracePath, attempt, memory } = candidate()
  const limit = 4 * 1024 * 1024
  writeFileSync(tracePath, Buffer.alloc(limit, 32))
  await attempt('system', 'private-input', 64)
  expect(statSync(tracePath).size).toBeLessThan(limit)
  expect(statSync(join(memory, 'utility-attempts.prev.jsonl')).size).toBe(limit)
  const lines = readFileSync(tracePath, 'utf8').trim().split('\n')
  expect(lines.length).toBeGreaterThan(0)
  for (const line of lines) {
    expect(JSON.parse(line)).toHaveProperty('event')
    expect(line).not.toMatch(/private-input|private-test-key/)
  }
})

it.each([null, 'utility-attempts.prev.jsonl', 'utility-attempts.old.jsonl', 'utility-attempts-plugin.jsonl'])(
  'reclaims only managed utility journals when the companion is %s',
  async extra => {
    const { path, memory, tracePath, attempt, retire } = candidate()
    await attempt('system', 'payload', 64)
    expect(existsSync(tracePath)).toBe(true)
    if (extra) writeFileSync(join(memory, extra), 'untouched')
    retire()
    if (extra && extra !== 'utility-attempts.prev.jsonl') {
      expect(readFileSync(join(memory, extra), 'utf8')).toBe('untouched')
      expect(existsSync(tracePath)).toBe(true)
    } else expect(existsSync(path)).toBe(false)
  },
)
