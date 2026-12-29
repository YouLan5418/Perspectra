import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { compileWorldPackSource } from '@perspectra/world-pack'
import { packFixture } from '../support/pack-fixture.ts'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import {
  assistKnowledge,
  knowledgeBook,
  knowledgeReferences,
  type KnowledgeRow,
} from '../../apps/host/src/editor/knowledge.ts'
import { createWorld } from '../../apps/host/src/editor/workspace.ts'
import { exportProject } from '../../apps/host/src/editor/export.ts'
import { LensSimulation } from '../../apps/host/src/simulation/simulation.ts'

let temp: string, root: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'creator-setup-documents-'))
  root = join(temp, 'pack')
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))
const character = 'character:companion'
const seed: KnowledgeRow = {
  documentId: 'document:ticket',
  usage: 'memory_seed',
  audience: 'character_private',
  characterIds: [character],
  text: '票根印着紫色小船。',
  delivery: null,
}
const note: KnowledgeRow = {
  documentId: 'document:note',
  usage: 'author_note',
  audience: 'author_only',
  characterIds: [],
  text: '落款为作者临时备注。',
  delivery: null,
}
const save = (row: KnowledgeRow, base: KnowledgeRow | null = null) =>
  editorCommand(root, { operation: 'knowledge-save', includeDocuments: true, row, base })
const documents = async (path: string) =>
  ((await editorCommand(path, { operation: 'knowledge', includeDocuments: true })) as ReturnType<typeof knowledgeBook>)
    .rows

it('authors seed observations and notes without allowing delivery or exposing them to the knowledge assistant', async () => {
  await createWorld(root, { title: '渡口', player: '旅人', companion: '阿舟', location: '码头' })
  for (const row of [seed, note]) {
    await expect(save(row)).resolves.toHaveProperty('rows', expect.arrayContaining([row]))
    await expect(save({ ...row, delivery: { constant: true, priority: 1, keywords: [] } }, row)).rejects.toThrow()
    const run = vi.fn(async () => '{}')
    await expect(
      assistKnowledge(
        root,
        { provider: 'codex', prompt: '改写', documentId: row.documentId, base: row },
        undefined,
        run,
      ),
    ).rejects.toThrow()
    expect(run).not.toHaveBeenCalled()
  }
  expect(knowledgeBook(root).rows).toEqual([])
  await expect(save({ ...seed, characterIds: ['character:unknown'] }, seed)).rejects.toThrow()
  await expect(save({ ...note, usage: 'world_context', audience: 'public' }, note)).rejects.toThrow()
  expect(knowledgeReferences(root, 'character', character)).toMatchObject([{ id: seed.documentId }])
  const out = await exportProject(root, join(temp, 'out'))
  expect(await documents(out.directory)).toEqual(expect.arrayContaining([seed, note]))
  const pack = await compileWorldPackSource(out.directory, [])
  expect(pack.content.documents).toHaveLength(2)
  const sim = await LensSimulation.open(out.directory)
  try {
    expect(sim.perceived()[character]?.join(' ')).toContain(seed.text)
    expect(sim.perceived()[sim.playerId]?.join(' ')).not.toContain(seed.text)
    expect(JSON.stringify(sim.perceived())).not.toContain(note.text)
    const step = await sim.step({ kind: 'say', text: '几点开船？' })
    expect(step.error).toBeUndefined()
    expect(step.modelInputs?.some(c => c.characterId === character)).toBe(true)
    expect(JSON.stringify(step.modelInputs)).not.toContain(note.text)
  } finally {
    await sim.close()
  }
}, 60000)

it('splits shared Markdown on edit and keeps unrelated knowledge, non-delivery documents and stale writes isolated', async () => {
  cpSync(packFixture('status-market'), root, { recursive: true })
  const path = join(root, 'documents.json'),
    source = JSON.parse(readFileSync(path, 'utf8'))
  const original = knowledgeBook(root).rows
  const { contentRef } = source.documents[0]
  const other = {
    ...note,
    usage: 'world_context',
    audience: 'director_visible',
    documentId: 'document:director',
  } as const
  for (const { usage, audience, documentId } of [note, other])
    source.documents.push({ documentId, usage, audience, contentRef })
  writeFileSync(path, JSON.stringify(source))
  const rows = await documents(root)
  const base = rows.find(r => r.documentId === note.documentId)!
  expect(base).toMatchObject({ usage: 'author_note', text: original[0]!.text })
  await save(note, base)
  await expect(save({ ...note, text: '过时修改' }, base)).rejects.toThrow()
  const out = await exportProject(root, join(temp, 'out'))
  expect(knowledgeBook(out.directory).rows).toEqual(original)
  expect(await documents(out.directory)).toContainEqual(note)
  expect(await documents(out.directory)).toContainEqual({ ...other, text: original[0]!.text })
  expect(readFileSync(join(out.directory, contentRef))).toEqual(readFileSync(join(root, contentRef)))
  expect(readFileSync(join(out.directory, 'knowledge.json'))).toEqual(readFileSync(join(root, 'knowledge.json')))
})
