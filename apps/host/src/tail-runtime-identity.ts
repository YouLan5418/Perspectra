import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { coreMemoryRoot } from './official-bundle.ts'

/** Executable identity only; no Git dependency, credentials or generic replay protocol. */
export function tailRuntimeIdentity(): string {
  const entry = fileURLToPath(import.meta.url),
    hash = createHash('sha256')
  const bundled = !entry.endsWith('.ts')
  const root = bundled ? resolve(process.env.PERSPECTRA_RUNTIME_ROOT ?? '.') : resolve(dirname(entry), '../../..')
  const add = (name: string, path: string) =>
    hash.update(name.replaceAll('\\', '/')).update('\0').update(readFileSync(path))
  const hashTree = (directory: string, label: string, include: (path: string) => boolean) => {
    const base = realpathSync(directory)
    const visit = (folder: string): void => {
      for (const item of readdirSync(folder, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      )) {
        const path = join(folder, item.name)
        if (item.isDirectory()) visit(path)
        else if (item.isFile() && include(path)) add(join(label, relative(base, path)), path)
      }
    }
    visit(base)
  }
  const packageRoot = (name: string, from: ReturnType<typeof createRequire>): string => {
    let folder = dirname(realpathSync(from.resolve(name)))
    for (;;) {
      try {
        if (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).name === name) return realpathSync(folder)
      } catch (error) {
        if (!(error instanceof SyntaxError) && !(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
          throw error
      }
      const parent = dirname(folder)
      if (parent === folder) throw new Error(`Cannot locate runtime dependency: ${name}`)
      folder = parent
    }
  }

  if (bundled) add('apps/host/runtime-entry.mjs', entry)
  else {
    // Include whole source roots. Moving a rule to a new Host subdirectory must not
    // silently drop it from replay checks. Installed code is handled separately below.
    const source = (path: string) => /\.[cm]?[jt]s$/u.test(path) && !/\.(?:test|spec|d)\.[cm]?[jt]s$/u.test(path)
    hashTree(join(root, 'apps/host/src'), 'apps/host/src', source)
    const packages = join(root, 'packages')
    for (const name of readdirSync(packages).sort()) {
      const directory = join(packages, name)
      if (!existsSync(join(directory, 'src')) || !existsSync(join(directory, 'package.json'))) continue
      add(join('packages', name, 'package.json'), join(directory, 'package.json'))
      hashTree(join(directory, 'src'), join('packages', name, 'src'), source)
    }
    for (const name of ['apps/host/package.json', 'package.json', 'pnpm-lock.yaml']) add(name, join(root, name))
  }

  const memoryRoot = process.env.PERSPECTRA_RUNTIME_ROOT
    ? coreMemoryRoot(root)
    : bundled && existsSync(join(root, 'memory-core/node/core-worker.mjs'))
      ? join(root, 'memory-core')
      : coreMemoryRoot(root)
  const runtimeWorker = join(memoryRoot, 'node/core-worker.mjs')
  const usesRuntimeWorker = existsSync(runtimeWorker)
  const workerEntry = usesRuntimeWorker ? runtimeWorker : join(memoryRoot, 'src/node/core-worker.ts')
  if (!existsSync(workerEntry)) throw new Error('Node Core worker is missing: ' + workerEntry)
  if (usesRuntimeWorker)
    hashTree(
      join(memoryRoot, 'node'),
      'runtime/memory-core/node',
      path => path.endsWith('.mjs') || path.endsWith('.json'),
    )

  const requireFromWorker = createRequire(workerEntry)
  const dependencies = usesRuntimeWorker
    ? ['onnxruntime-node', 'onnxruntime-common']
    : ['@huggingface/tokenizers', 'onnxruntime-node', 'onnxruntime-common']
  for (const name of dependencies) {
    const dependencyRoot = packageRoot(name, requireFromWorker)
    hashTree(dependencyRoot, `node_modules/${name}`, path => {
      const file = relative(dependencyRoot, path).replaceAll('\\', '/')
      if (file === 'package.json') return true
      if (file.startsWith('dist/') && /\.(?:[cm]?js|json)$/u.test(file)) return true
      // E5 explicitly uses CPU. Other platforms and optional GPU libraries cannot
      // execute in this worker; hashing them on every story operation stalls hosts.
      const nativePrefix = `bin/napi-v6/${process.platform}/${process.arch}/`
      if (name !== 'onnxruntime-node' || !file.startsWith(nativePrefix)) return false
      const nativeFile = file.slice(nativePrefix.length)
      return (
        nativeFile === 'onnxruntime_binding.node' ||
        nativeFile === 'onnxruntime.dll' ||
        /^libonnxruntime\.(?:so(?:\.\d+)*|[\d.]+dylib)$/u.test(nativeFile)
      )
    })
  }

  return hash.digest('hex')
}
