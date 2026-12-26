import { resolve } from 'node:path'
import type { SeamProvider } from '@perspectra/sdk'
import type { HostSeams } from '../official-bundle.ts'

type DirectoryOwner = Pick<SeamProvider<unknown>, 'id' | 'sharedDataDirectory'>

export function pluginDirectories(root: string, id: string) {
  return {
    dataDirectory: resolve(root, 'plugins', id),
    cacheDirectory: resolve(root, 'plugin-cache', id),
  }
}

/** One instance per world open. Reserve the configured directories before handing any provider a path. */
export class PluginStorageOwners {
  readonly #root: string
  readonly #owners = new Map<string, { service: string; owner: DirectoryOwner }>()

  constructor(root: string, seams: HostSeams, generated: readonly DirectoryOwner[] = []) {
    this.#root = root
    const {
      worldEventConsumers: _consumers,
      packPlugins: _plugins,
      content: _content,
      decisionOrder: _order,
      rules = [],
      decisions = [],
      wakeups = [],
      ...singletons
    } = seams
    for (const [service, provider] of Object.entries(singletons)) if (provider) this.reserve(service, provider)
    for (const provider of [...rules, ...generated]) this.reserve('rules', provider)
    for (const provider of decisions) this.reserve('decisions', provider)
    for (const provider of wakeups) this.reserve('wakeups', provider)
  }

  reserve(service: string, owner: DirectoryOwner): void {
    const directory = pluginDirectories(this.#root, owner.id).dataDirectory
    const key = process.platform === 'win32' ? directory.toLowerCase() : directory
    const other = this.#owners.get(key)
    if (!other) {
      this.#owners.set(key, { service, owner })
      return
    }
    if (other.owner.id === owner.id && other.owner.sharedDataDirectory === true && owner.sharedDataDirectory === true)
      return
    throw new TypeError(
      `插件目录冲突：${other.service} (${other.owner.id}) 与 ${service} (${owner.id}) 需要不同的 ID 或双方明确声明共享目录。`,
    )
  }
}
