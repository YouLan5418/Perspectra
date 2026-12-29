import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { declaredSourceFiles, manifest, manifestFile, packPath } from './pack-source.ts'
import type { HostPluginSettings } from './host-plugin-settings.ts'
import { validateInstalledPack } from './pack-validation.ts'
import { withAuthoringPlugins } from './authoring-installation.ts'
import { validatePageBindings } from './runtime/activity-page-catalog.ts'
import { inspectPackWeb } from './runtime/pack-frontend.ts'

/** Resolve the edit against a complete snapshot, then validate and verify the same declared bytes. */
export async function validatePackCandidate<T extends readonly { file: string; text: string }[]>(
  source: string,
  settings: readonly HostPluginSettings[],
  propose: (snapshot: string) => T | Promise<T>,
  activity?: { key: string; inspectValidated: (stage: string) => Promise<void> },
) {
  const root = realpathSync(source)
  const files = declaredSourceFiles(manifest(root))
  files.add(manifestFile)
  const originals = new Map<string, Buffer>()
  const stage = mkdtempSync(join(tmpdir(), 'perspectra-candidate-'))
  try {
    for (const name of files) {
      const before = readFileSync(packPath(root, name))
      originals.set(name, before)
      const target = packPath(stage, name)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, before, { flag: 'wx' })
    }
    const edits = await propose(stage)
    for (const { file, text } of edits) {
      if (!files.has(file)) throw new TypeError('未声明的源包文件：' + file)
      writeFileSync(packPath(stage, file), text)
    }
    await validateInstalledPack(stage, settings)
    // A declared config can also be served by the frontend. Overlay the proposed bytes
    // while retaining the original tree for media outside the compiler's file list.
    const overrides = new Map(
      edits.filter(edit => edit.file.startsWith('frontend/')).map(edit => [edit.file, Buffer.from(edit.text)]),
    )
    const frontend = await inspectPackWeb(root, overrides)
    await withAuthoringPlugins(settings, async () => {
      // A single hand-written script does not publish the other activities' pending graph drafts.
      // Only its own page and autoplay can lose operation bindings in this edit.
      if (activity && frontend) {
        const { activityPages, stage: layout, ...web } = frontend
        const page =
          activityPages && Object.hasOwn(activityPages, activity.key) ? activityPages[activity.key] : undefined
        await validatePageBindings(stage, {
          ...web,
          ...(page ? { activityPages: { [activity.key]: page } } : {}),
          ...(layout?.autoplay?.activity === activity.key ? { stage: layout } : {}),
        })
      } else await validatePageBindings(stage, frontend)
      await activity?.inspectValidated(stage)
    })
    if (activity && (await inspectPackWeb(root, overrides))?.digest !== frontend?.digest)
      throw new TypeError('活动页面已被其他编辑修改，请重新载入')
    return {
      edits,
      verifySource() {
        for (const [name, before] of originals)
          if (!before.equals(readFileSync(packPath(root, name))))
            throw new TypeError('源包已被其他编辑修改，请重新载入：' + name)
      },
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
