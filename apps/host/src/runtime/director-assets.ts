import { createHash } from 'node:crypto'
import { crc32, inflateSync } from 'node:zlib'
import { isJsonObject, worldAddressKey, type WorldAddress, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { WorldRoundSnapshot } from '@perspectra/core'
import { currentCharacterLifecycle } from '@perspectra/core/kernel'
import type { ExternalActionEntry, WorldStore } from '@perspectra/core/store'

const maxBytes = 24 * 1024
const maxDimension = 256
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const slug = /^[a-z][a-z0-9-]{0,63}$/u
const digest = /^[a-f0-9]{64}$/u
const target = /^character:director-[a-z][a-z0-9-]{0,22}$/u
const version = /^[0-9]+\.[0-9]+\.[0-9]+$/u
const fixed = ['id', 'characterId', 'capabilityId', 'version', 'method', 'operation', 'sha256']
const token = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value)

export type DirectorAssetBinding = {
  id: string
  characterId: string
  capabilityId: string
  version: string
  method: string
  operation: string
  sha256: string
}
/** These are process-composition bytes. Neither a pack nor a runtime request may open a file, URL or registry. */
export type DirectorAssetInput = Readonly<{ id: string; png: Uint8Array }>
export type DirectorPortraitView = { readonly characterId: string; readonly png: string }

export function directorAssetBindings(raw: unknown): readonly DirectorAssetBinding[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 8) throw new TypeError('导演静态素材最多 8 种')
  const ids = new Set<string>(),
    characters = new Set<string>()
  return raw.map(row => {
    if (
      !isJsonObject(row) ||
      Object.keys(row).length !== fixed.length ||
      !fixed.every(field => Object.hasOwn(row, field)) ||
      !token(row.id, slug) ||
      !token(row.characterId, target) ||
      !token(row.capabilityId, slug) ||
      !token(row.version, version) ||
      !token(row.method, slug) ||
      !token(row.operation, slug) ||
      !token(row.sha256, digest) ||
      ids.has(row.id) ||
      characters.has(row.characterId)
    )
      throw new TypeError('静态立绘需唯一、锁定摘要，并精确声明 SCOPE 中的导演角色和回执方法')
    ids.add(row.id)
    characters.add(row.characterId)
    return row as DirectorAssetBinding
  })
}

/** Intentionally small PNG profile: only non-interlaced RGBA8 pixels, no text, metadata,
 * external references, animation or arbitrary chunks. The browser never decodes anything else. */
function validPng(png: Buffer): boolean {
  if (png.length < 45 || png.length > maxBytes || !png.subarray(0, 8).equals(pngSignature)) return false
  let row = 0,
    height = 0
  const blocks: Buffer[] = []
  for (let at = 8, count = 0; at + 12 <= png.length && count < 24; count++) {
    const length = png.readUInt32BE(at)
    const end = at + 8 + length
    if (end + 4 > png.length || png.readUInt32BE(end) !== crc32(png.subarray(at + 4, end))) return false
    const kind = png.toString('ascii', at + 4, at + 8),
      bytes = png.subarray(at + 8, end)
    if (count === 0) {
      if (kind !== 'IHDR' || length !== 13) return false
      const width = bytes.readUInt32BE(0)
      height = bytes.readUInt32BE(4)
      if (
        width < 1 ||
        width > maxDimension ||
        height < 1 ||
        height > maxDimension ||
        !bytes.subarray(8).equals(Buffer.from([8, 6, 0, 0, 0]))
      )
        return false
      row = width * 4 + 1
    } else if (kind === 'IDAT' && length > 0) {
      blocks.push(bytes)
    } else if (kind === 'IEND' && length === 0 && blocks.length && end + 4 === png.length) {
      try {
        const pixelData = inflateSync(Buffer.concat(blocks), { maxOutputLength: row * height })
        if (pixelData.length !== row * height) return false
        for (let y = 0; y < height; y++) if (pixelData[y * row]! > 4) return false
        return true
      } catch {
        return false
      }
    } else return false
    at = end + 4
  }
  return false
}

type Mounted = { rule: DirectorAssetBinding; data: string; publishedAt: number | undefined }
type Evidence = WorldJsonObject & {
  version: 1
  assetId: string
  characterId: string
  sha256: string
  scope: string
  actionId: string
}

/** Only stores scope+immutable reference in the existing committed authority. This class holds no writer,
 * fetch client, filesystem path, model context or ability to submit a request. */
export class DirectorAssets {
  readonly #mounted = new Map<string, Mounted>()
  readonly #bound = new Map<string, DirectorPortraitView>()
  readonly #scope: string
  #indexed = 0
  constructor(
    readonly address: WorldAddress,
    worldVersion: string,
    private readonly rules: readonly DirectorAssetBinding[],
    registry: readonly DirectorAssetInput[],
    published: ReadonlyMap<string, number>,
  ) {
    this.#scope = worldAddressKey(address) + ':' + worldVersion
    if (!Array.isArray(registry) || registry.length > 8) return
    for (const rule of rules) {
      const matches = registry.filter(asset => asset?.id === rule.id)
      const value = matches.length === 1 ? matches[0]?.png : undefined
      if (!(value instanceof Uint8Array) || value.byteLength > maxBytes) continue
      const png = Buffer.from(value)
      if (createHash('sha256').update(png).digest('hex') !== rule.sha256 || !validPng(png)) continue
      this.#mounted.set(rule.id, { rule, data: png.toString('base64'), publishedAt: published.get(rule.characterId) })
    }
  }
  get enabled() {
    return this.#mounted.size > 0
  }
  /** The dedicated receipt method cannot echo prose, paths, or ask to wake a role. */
  validateReceipt(entry: ExternalActionEntry, receipt: WorldJsonObject) {
    if (!this.rules.some(rule => this.#matches(rule, entry))) return
    if (
      receipt.text !== '' ||
      receipt.wakeCharacter !== false ||
      (receipt.outcome === 'applied' &&
        (!isJsonObject(receipt.data) ||
          Object.keys(receipt.data).length !== 1 ||
          !token(receipt.data.assetId, slug))) ||
      (receipt.outcome === 'not-executed' && receipt.data !== undefined)
    )
      throw new TypeError('静态素材回执只允许结果 ID，不接受文本、路径、唤醒或字节')
  }
  #matches(rule: DirectorAssetBinding, entry: ExternalActionEntry) {
    return (
      rule.capabilityId === entry.capability &&
      rule.version === entry.version &&
      rule.method === entry.method &&
      rule.operation === entry.operation
    )
  }
  receipt(
    snapshot: WorldRoundSnapshot,
    entry: ExternalActionEntry,
    receipt: WorldJsonObject,
    playerId: string,
  ): Evidence | undefined {
    if (
      entry.actorId !== playerId ||
      entry.activityId !== undefined ||
      entry.terminalSource !== 'provider' ||
      receipt.outcome !== 'applied' ||
      !isJsonObject(receipt.data) ||
      Object.keys(receipt.data).length !== 1 ||
      typeof receipt.data.assetId !== 'string'
    )
      return
    const mounted = this.#mounted.get(receipt.data.assetId)
    if (!mounted || mounted.publishedAt === undefined || entry.baseSeq < mounted.publishedAt) return
    const rule = mounted.rule
    if (
      !this.#matches(rule, entry) ||
      this.#bound.has(rule.characterId) ||
      currentCharacterLifecycle(snapshot.events, rule.characterId) !== 'active'
    )
      return
    return {
      version: 1,
      assetId: rule.id,
      characterId: rule.characterId,
      sha256: rule.sha256,
      scope: this.#scope,
      actionId: entry.actionId,
    }
  }
  read(
    store: WorldStore,
    packId: string,
    through: number,
    visible: readonly string[],
  ): DirectorPortraitView | undefined {
    if (!this.enabled) return
    if (through < this.#indexed) {
      this.#bound.clear()
      this.#indexed = 0
    }
    for (const event of store.readEventsRange(this.address, this.#indexed, through, ['world.tick-advanced'])) {
      const authority = store.readRoundAuthority(this.address, event.transactionId)?.authority
      if (
        authority?.source !== 'host.external-observation/v1' ||
        authority.packId !== packId ||
        !isJsonObject(authority.externalObservation) ||
        authority.externalObservation.type !== 'perspectra.action-receipt@1' ||
        authority.externalObservation.outcome !== 'applied'
      )
        continue
      const stamp = authority.directorAsset
      if (
        !isJsonObject(stamp) ||
        stamp.version !== 1 ||
        stamp.scope !== this.#scope ||
        typeof stamp.assetId !== 'string'
      )
        continue
      const asset = this.#mounted.get(stamp.assetId)
      if (
        !asset ||
        asset.publishedAt === undefined ||
        asset.publishedAt >= event.seq ||
        stamp.characterId !== asset.rule.characterId ||
        stamp.sha256 !== asset.rule.sha256 ||
        typeof stamp.actionId !== 'string'
      )
        continue
      const entry = store.externalAction(this.address, stamp.actionId)
      if (
        !entry ||
        entry.settlement !== 'settled' ||
        entry.terminalSource !== 'provider' ||
        entry.fingerprint !== authority.externalObservation.fingerprint ||
        !this.#matches(asset.rule, entry)
      )
        continue
      this.#bound.set(asset.rule.characterId, { characterId: asset.rule.characterId, png: asset.data })
    }
    this.#indexed = through
    // One small asset in the current exact player view, not a catalog or access to other scenes.
    for (const id of visible) {
      const item = this.#bound.get(id)
      if (item) return item
    }
  }
}
