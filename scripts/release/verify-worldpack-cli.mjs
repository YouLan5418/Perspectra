import { writeFixture } from '../../tests/fixtures/world-source.ts'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildWorldPackCli } from '../build/build-worldpack-cli.mjs'
import { copyMemoryRuntime } from '../build/copy-memory-runtime.mjs'

// With no argument, build a small isolated layout; with a root, test the actual portable payload.
// All fixtures and databases are fresh and outside the repository. No external model calls.
const work = await mkdtemp(join(tmpdir(), 'Perspectra CLI 中文 '))
const root = process.argv[2] ? resolve(process.argv[2]) : join(work, '程序 空格')
if (!process.argv[2]) {
  await buildWorldPackCli(root)
  await cp(process.execPath, join(root, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'))
  // Gameplay simulation uses the packaged Host assets.
  await cp(resolve('packages/frontend/assets'), join(root, 'runtime', 'frontend-assets'), { recursive: true })
  await copyMemoryRuntime(join(root, 'runtime'))
}
const cwd = join(work, '工作目录')
await mkdir(cwd)
const source = join(work, '我的游戏')
writeFixture(source, 'hand-in-hand')
const env = {
  ...process.env,
  PATH: '',
  NODE_OPTIONS: '',
  NODE_PATH: '',
  PERSPECTRA_RUNTIME_ROOT: join(root, 'runtime'),
}
const run = async args => {
  const windows = process.platform === 'win32'
  const child = windows
    ? spawn(
        process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe',
        ['/d', '/s', '/c', `""${join(root, 'worldpack.cmd')}" ${args.map(arg => `"${arg}"`).join(' ')}"`],
        { cwd, env, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
    : spawn(
        join(root, 'runtime/node'),
        ['--disable-warning=ExperimentalWarning', join(root, 'runtime/worldpack.mjs'), ...args],
        {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
  let stdout = '',
    stderr = ''
  child.stdout.on('data', chunk => (stdout += chunk))
  child.stderr.on('data', chunk => (stderr += chunk))
  const timer = setTimeout(() => child.kill(), 30_000)
  try {
    const code = await new Promise((done, reject) => {
      child.once('error', reject)
      child.once('close', done)
    })
    const line = code === 0 || code === 2 ? stdout : stderr
    assert.notEqual(line.trim(), '', `CLI exited with code ${code} without JSON output`)
    assert.equal(line.trim().split('\n').length, 1, `Expected one JSON line: ${line}`)
    const result = JSON.parse(line)
    if (code !== 0 && code !== 2) assert.equal(stdout, '', 'Failures must not look like successful JSON output')
    return { code, result }
  } finally {
    clearTimeout(timer)
  }
}
const success = async args => {
  const { code, result } = await run(args)
  assert.equal(code, 0, JSON.stringify(result))
  return result
}
const version = await success(['--version'])
const packageJson = JSON.parse(await readFile('package.json', 'utf8'))
assert.equal(version.version, packageJson.version)
assert.equal(version.sourceSchemaVersion, 'worldpack-source/v5')
assert.equal((await success(['--help'])).command, 'help')
const definitions = await success(['catalog', 'definitions'])
assert.ok(definitions.entries.some(e => e.id === 'plugin/official-cards'))
const project = await success(['editor', 'capabilities', source])
assert.equal(project.packId, 'pack:hand-in-hand')
assert.ok(project.entries.some(e => e.kind === 'state'))
assert.ok(!project.entries.some(e => e.id === 'plugin/official-cards'))
const selected = project.entries.find(e => e.kind === 'state')
assert.deepEqual((await success(['editor', 'capabilities', source, selected.id])).entries, [selected])
for (const [book, docs, report, check] of [
  [definitions, ['catalog', 'docs'], ['catalog', 'coverage'], ['catalog', 'check']],
  [
    project,
    ['editor', 'capability-docs', source],
    ['editor', 'capability-report', source],
    ['editor', 'capability-check', source],
  ],
]) {
  const snapshot = join(work, '能力快照.json')
  const inventory = await success(report)
  assert.deepEqual(inventory.missing, [])
  assert.deepEqual(inventory.issues, [])
  assert.equal(inventory.matched, book.entries.length)
  assert.ok((await success(docs)).markdown.includes('tool/express'))
  await writeFile(snapshot, JSON.stringify(book))
  assert.equal((await success([...check, snapshot])).status, 'compatible')
  const previous = structuredClone(book)
  previous.entries.find(row => row.kind === 'node').fields.push('retiredField')
  await writeFile(snapshot, JSON.stringify(previous))
  const incompatible = await run([...check, snapshot])
  assert.equal(incompatible.code, 2)
  assert.equal(incompatible.result.status, 'incompatible')
}
const summary = await success(['editor', 'assistant-capabilities', source, '--query', selected.id])
assert.ok(summary.entries.some(e => e.id === selected.id))
assert.ok(Buffer.byteLength(JSON.stringify(summary.entries)) <= 4096)
const statusPath = join(source, 'scripts/status.js')
const statusScript = await readFile(statusPath, 'utf8')
await writeFile(statusPath, 'throw new Error("invalid status definition")\n')
const badStatus = await run(['validate', source])
assert.equal(badStatus.code, 1)
assert.match(badStatus.result.message, /invalid status definition/u)
// Validation loads the declared definitions, while resolving an action belongs to play.
await writeFile(
  statusPath,
  statusScript + '\nglobalThis.statusScript.resolve = () => { throw Error("unexpected play") }\n',
)
assert.equal((await success(['validate', source])).status, 'valid')
await writeFile(statusPath, statusScript)
const report = (await success(['test', source])).report
assert.equal(report.status, 'compiled')
assert.equal(report.assertionsExecuted, 0)
const artifact = join(work, '编译结果', 'game.worldpack.json')
assert.equal((await success(['compile', source, '--out', artifact])).status, 'compiled')
assert.equal((await success(['inspect', artifact])).inspection.packId, 'pack:hand-in-hand')
assert.equal((await success(['activate', artifact, '--data-dir', join(work, '新实验数据')])).status, 'activated')
const usage = await run(['unknown'])
assert.equal(usage.code, 1)
assert.equal(usage.result.errorCode, 'INVALID_REQUEST')
const manifestPath = join(source, 'worldpack.source.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
await writeFile(manifestPath, JSON.stringify({ ...manifest, sourceSchemaVersion: 'worldpack-source/v99' }))
const invalid = await run(['validate', source])
assert.equal(invalid.code, 1)
assert.equal(invalid.result.details.diagnostics[0].file, 'worldpack.source.json')
assert.equal(invalid.result.details.diagnostics[0].jsonPointer, '/sourceSchemaVersion')
await writeFile(manifestPath, JSON.stringify(manifest))
const charactersPath = join(source, 'characters.json')
const characters = JSON.parse(await readFile(charactersPath, 'utf8'))
characters.characters[0].initialLocationId = 'location:missing'
await writeFile(charactersPath, JSON.stringify(characters))
const reference = await run(['validate', source])
assert.equal(reference.code, 1)
assert.equal(reference.result.errorCode, 'PACK_REFERENCE_INVALID')
const playable = join(work, 'investigation')
writeFixture(playable, 'investigation')
assert.ok((await success(['editor', 'records', playable])).records.length)
assert.equal((await success(['simulate', playable, join(playable, 'scenario.json')])).passed, true)
const missing = await run(['validate', join(work, '不存在')])
assert.equal(missing.code, 1)
assert.equal(typeof missing.result.message, 'string')
console.log(
  JSON.stringify({
    status: 'passed',
    root,
    evidenceDirectory: work,
    version: version.version,
    isolatedPath: true,
    modelCalls: 0,
    assertionsExecuted: 0,
    checks: [
      'version',
      'help',
      'catalog-definitions',
      'catalog-docs-coverage-check',
      'editor-capability-docs-report-check',
      'editor-capabilities',
      'assistant-capabilities',
      'validate',
      'test',
      'compile',
      'inspect',
      'activate',
      'usage',
      'schema',
      'references',
      'missing-source',
      'status-definition-validated-without-resolving-actions',
      'editor-records',
      'simulate',
    ],
  }),
)
