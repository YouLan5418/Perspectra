import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { editorCommand } from '../../apps/host/src/editor/commands.ts'
import { runEditorCli } from '../../apps/host/src/editor/cli.ts'
import { draftFolder, saveGraph } from '../../apps/host/src/editor/project.ts'

it('queries the current local draft in both editor entry points without saving or adopting a different activity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'creator-unsaved-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  cpSync(resolve('examples/public-world'), source, { recursive: true })
  const saved = saveGraph(source, null, {
    key: 'pass',
    title: '核验',
    opening: '',
    choices: [
      {
        id: 'redeem',
        label: '验票',
        condition: { kind: 'always' },
        speech: '',
        result: '',
        next: 'end',
        operation: { id: 'status:take', version: 1, mode: 'bind' },
      },
    ],
  })
  const file = join(source, draftFolder, 'pass.json')
  const bytes = readFileSync(file)
  const graph = {
    ...saved,
    variables: [{ key: 'checked', type: 'boolean', label: '已核验', scope: 'private', initial: false }],
    choices: [{ ...saved.choices[0], effect: { kind: 'local', ref: 'checked', value: true } }],
  }
  const query = { kind: 'local', id: 'checked', activity: 'pass' }
  const inspect = (patch: object) => editorCommand(source, { operation: 'state-references', ...query, ...patch })
  expect(await inspect({})).toMatchObject({ defined: false, stateId: null, references: [] })
  const report = await inspect({ graph })
  expect(report).toMatchObject({
    defined: true,
    stateId: 'activity.pass.private.checked',
    references: [
      {
        section: 'activity',
        id: 'pass',
        choice: 'redeem',
        field: 'effect',
        path: 'choices/0/effect/ref',
        access: 'propose',
      },
    ],
  })
  const request = join(root, 'request.json')
  writeFileSync(request, JSON.stringify({ ...query, graph }))
  expect(await runEditorCli(['state-references', source, request])).toEqual(report)
  await expect(inspect({ graph: { ...graph, key: 'other' } })).rejects.toThrow()
  await expect(inspect({ graph, kind: 'world' })).rejects.toThrow()
  await expect(inspect({ graph: { ...graph, choices: [{ ...graph.choices[0], items: [] }] } })).rejects.toThrow(
    'choices[0].items',
  )
  expect(await inspect({})).toMatchObject({ defined: false, stateId: null, references: [] })
  expect(readFileSync(file)).toEqual(bytes)
})
