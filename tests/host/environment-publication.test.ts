import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { authoringPlugins } from '../../apps/host/src/authoring-installation.ts'
import { digest } from '../../apps/host/src/simulation/acceptance-identity.ts'
import { openFrozenPublication } from '../../apps/host/src/simulation/environment/publication.ts'
import { EnvironmentFault } from '../../apps/host/src/simulation/environment/validate.ts'
import { writeFixture } from '../fixtures/world-source.ts'

function installation(config: object = {}) {
  const home = mkdtempSync(join(tmpdir(), 'env-plugin-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const root = join(home, 'pack')
  writeFixture(root, 'investigation')
  const source = join(root, 'worldpack.source.json')
  const pack = JSON.parse(readFileSync(source, 'utf8'))
  pack.plugins.probe = { version: '1' }
  writeFileSync(source, JSON.stringify(pack))
  const descriptor = { id: 'probe', version: '1' }
  writeFileSync(
    join(home, 'investigation.plugin.json'),
    JSON.stringify({ ...descriptor, name: 'Probe', services: ['rules'], config }),
  )
  const entry = join(home, 'investigation.mjs')
  const cjs = join(home, 'investigation.cjs')
  const js = join(home, 'lib', 'descriptor.js')
  const json = join(home, 'identity.json')
  mkdirSync(join(home, 'lib'))
  writeFileSync(
    entry,
    `import probe from './investigation.cjs'
    export const hostApi = '2.0'
    export const packPlugin = probe
    export default function apply() {}`,
  )
  writeFileSync(cjs, "module.exports = require('./lib/descriptor.js')")
  writeFileSync(js, "module.exports = require('../identity.json')")
  writeFileSync(json, JSON.stringify(descriptor))
  const setting = { id: 'installed-probe', path: entry, enabled: true, nativeAllowed: true }
  async function open(values: Record<string, string | number> = {}) {
    const publication = await openFrozenPublication(root, { plugins: [{ ...setting, config: values }] })
    onTestFinished(publication.close)
    return publication
  }
  return { home, entry, cjs, js, json, open }
}

const changed = expect.objectContaining({
  diagnostic: expect.objectContaining({ layer: 'identity', code: 'PLUGINS_CHANGED', pointer: '/pack/plugins' }),
})

it('pins the local module graph before validator import and rejects changed cached dependencies', async () => {
  const plugin = installation()
  const publication = await plugin.open()
  const artifact = publication.pack.plugins[0]!.artifactDigest
  expect(artifact).not.toBe(digest(readFileSync(plugin.entry)))
  expect((await installation().open()).pack.plugins[0]!.artifactDigest).toBe(artifact)
  writeFileSync(join(plugin.home, 'settings.json'), '[]')
  publication.verifyLivePlugins()
  for (const path of [plugin.cjs, plugin.js, plugin.json]) {
    const bytes = readFileSync(path)
    appendFileSync(path, '\n')
    expect(publication.verifyLivePlugins).toThrow(EnvironmentFault)
    expect(publication.verifyLivePlugins).toThrow(changed)
    writeFileSync(path, bytes)
    publication.verifyLivePlugins()
  }
  appendFileSync(plugin.cjs, '\n')
  await expect(plugin.open()).rejects.toThrow(changed)
  const shared = installation()
  writeFileSync(
    shared.entry,
    readFileSync(shared.entry, 'utf8').replace(
      './investigation.cjs',
      relative(shared.home, plugin.cjs).replaceAll('\\', '/'),
    ),
  )
  await expect(shared.open()).rejects.toThrow(changed)
  const other = installation()
  appendFileSync(other.cjs, '\n')
  expect((await other.open()).pack.plugins[0]!.artifactDigest).not.toBe(artifact)
})

it('includes token budgets and costs in the public configuration identity without exposing settings', async () => {
  const plugin = installation({
    maxTokens: { type: 'integer', title: '上限' },
    tokenCost: { type: 'number', title: '费用', default: 0.25 },
    account: { type: 'string', title: '凭据', secret: true },
  })
  const publication = await plugin.open({ maxTokens: 1024 })
  expect(publication.pack.engineDigest).toBe(publication.engine.digest)
  expect(publication.pack.plugins[0]!.configDigest).toBe(
    digest(
      Buffer.from(
        JSON.stringify([
          ['maxTokens', 1024],
          ['tokenCost', 0.25],
        ]),
      ),
    ),
  )
  expect(JSON.stringify(publication.pack)).not.toMatch(/maxTokens|tokenCost|account/u)
})

it('rejects declared secrets, credential keys and key prefixes without echoing values', async () => {
  const keys = [
    'account',
    'apiKey',
    'access_token',
    'authToken',
    'secret',
    'password',
    'credential',
    'privateKey',
    'authorization',
  ]
  const plugin = installation(
    Object.fromEntries(
      [...keys, 'label'].map(name => [name, { type: 'string', title: name, secret: name === 'account' }]),
    ),
  )
  for (const config of [
    ...keys.map(key => ({ [key]: 'sensitive-value' })),
    { label: ' sk-sensitive-value.extra' },
    { label: 'Bearer sensitive-value.extra' },
    { label: 'AIza12345678901234567890.extra' },
  ]) {
    const attempt = plugin.open(config)
    await expect(attempt).rejects.toBeInstanceOf(EnvironmentFault)
    await expect(attempt).rejects.toMatchObject({
      diagnostic: { layer: 'identity', code: 'INVALID_PLUGIN_CONFIG', pointer: '/pack/plugins' },
      message: expect.not.stringMatching(/sensitive-value|AIza/u),
    })
  }
})

it('rechecks asynchronous opens before returning, preserves native failures and blocks stale callbacks', async () => {
  const plugin = installation()
  const publication = await plugin.open()
  const native = new Error('native failure')
  expect(() =>
    publication.withPlugins(() => {
      throw native
    }),
  ).toThrow(native)
  await expect(publication.withPlugins(() => Promise.reject(native))).rejects.toBe(native)
  await expect(
    publication.withPlugins(async () => {
      await Promise.resolve()
      return authoringPlugins()[0]?.path
    }),
  ).resolves.toBe(plugin.entry)
  const opening = publication.withPlugins(async () => {
    await Promise.resolve()
    rmSync(plugin.json)
    return 'stale'
  })
  await expect(opening).rejects.toBeInstanceOf(EnvironmentFault)
  await expect(opening).rejects.toThrow(changed)
  expect(() =>
    publication.withPlugins(() => {
      throw native
    }),
  ).toThrow(changed)
  publication.close()
  expect(publication.verifyLivePlugins).toThrow(EnvironmentFault)
  expect(publication.verifyLivePlugins).toThrow(
    expect.objectContaining({
      diagnostic: expect.objectContaining({ code: 'PUBLICATION_CLOSED' }),
    }),
  )
})

it('reports publication I/O errors in the environment diagnostic layer without disclosing paths', async () => {
  const { home } = installation()
  const attempt = openFrozenPublication(join(home, 'missing'))
  await expect(attempt).rejects.toBeInstanceOf(EnvironmentFault)
  await expect(attempt).rejects.toMatchObject({
    diagnostic: { layer: 'identity', code: 'PUBLICATION_FAILED', pointer: '/pack' },
    message: expect.not.stringContaining(home),
  })
})
