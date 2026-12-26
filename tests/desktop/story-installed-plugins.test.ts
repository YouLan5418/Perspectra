import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { ScriptedModel } from '@perspectra/providers/scripted-model'
import { LauncherCore } from '../../apps/launcher/backend/core.ts'
import { WorldHostRuntime } from '../../apps/host/src/runtime/world-runtime.ts'
import { assembleRoleplay } from '../../apps/host/src/official-bundle.ts'
import { loadHostPlugins } from '../../apps/host/src/host-plugins.ts'
import { packFixture } from '../support/pack-fixture.ts'

it.each([
  ['tree-backup', 'tree-restore', 'perspectra-backup'],
  ['story-export', 'story-import', 'perspectra-story'],
] as const)(
  'validates %s and %s against approved rule metadata without activating the rule again',
  async (save, restore, extension) => {
    const root = mkdtempSync(join(tmpdir(), 'story-installed-'))
    const packPath = join(root, 'pack')
    const source = new LauncherCore(resolve('.'), join(root, 'source'))
    const target = new LauncherCore(resolve('.'), join(root, 'target'))
    try {
      cpSync(packFixture('prototype-g1'), packPath, { recursive: true })
      const file = join(packPath, 'worldpack.source.json')
      const manifest = JSON.parse(readFileSync(file, 'utf8'))
      const identity = { id: 'book-rule', version: '1.0.0' }
      manifest.plugins = { ...manifest.plugins, [identity.id]: { version: identity.version } }
      writeFileSync(file, JSON.stringify(manifest))
      const entry = join(root, 'book.mjs'),
        marker = join(root, 'activations.txt')
      writeFileSync(join(root, 'book.plugin.json'), JSON.stringify({ ...identity, name: 'Book', services: ['rules'] }))
      writeFileSync(
        entry,
        `import {appendFileSync} from 'node:fs'
      export const hostApi='2.0'
      export const packPlugin=${JSON.stringify(identity)}
      export default function(ctx){
        appendFileSync(${JSON.stringify(marker)},'open')
        ctx.effect(()=>ctx.rules.register({...packPlugin,open:async()=>({
          resolve:(context,next)=>next(context),affordances:(context,next)=>next(context)
        })}))
      }`,
      )
      const settings = [{ id: 'selected-book', path: entry, enabled: true, nativeAllowed: true }]
      const preferences = (core: LauncherCore, enabled: boolean) =>
        core.handle({
          operation: 'preferences',
          theme: 'system',
          largeText: false,
          hostPlugins: enabled ? settings : [],
        })
      for (const core of [source, target]) {
        await core.initialize()
        await preferences(core, true)
        await core.handle({ operation: 'load', path: packPath })
      }
      const packageId = source.snapshot().packs[0]!.id
      await source.handle({ operation: 'create', packageId, name: 'source' })
      const instanceId = source.snapshot().instances[0]!.id
      const plugins = await loadHostPlugins(settings, {}, {}, { gameplayIds: Object.keys(manifest.plugins) })
      let nodeId: string
      try {
        const scripted = new ScriptedModel()
        const runtime = await WorldHostRuntime.create({
          packPath,
          dataDirectory: join(source.root, 'instances', instanceId),
          storyNodes: true,
          models: scripted.models,
          composition: assembleRoleplay({ ...plugins.seams, llmTransport: scripted.provider }),
        })
        try {
          nodeId = (await runtime.saveNode('origin')).id
        } finally {
          await runtime.close()
        }
      } finally {
        await plugins.close()
      }
      expect(readFileSync(marker, 'utf8')).toBe('open')
      const path = join(root, 'story.' + extension)
      await source.handle({ operation: save, instanceId, nodeId, path })
      await preferences(target, false)
      const request = { operation: restore, packageId, name: 'restored', path }
      await expect(target.handle(request)).rejects.toThrow('book-rule')
      expect(target.snapshot().instances).toHaveLength(0)
      await preferences(target, true)
      await target.handle(request)
      expect(target.snapshot().instances).toHaveLength(1)
      expect(readFileSync(marker, 'utf8')).toBe('open')
    } finally {
      await source.close()
      await target.close()
      rmSync(root, { recursive: true, force: true })
    }
  },
  30000,
)
