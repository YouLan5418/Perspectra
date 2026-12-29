import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import {
  compileWorldPackSource,
  parseWorldPackCharactersSourceV3,
  parseWorldPackPlayerSlotsSource,
} from '@perspectra/world-pack'
import type { ConfigObject, ConfigValue } from '@perspectra/world-pack/editor-config'
import { PacingScript, REFLECTION_TRIGGER_KINDS, REFLECTION_CONVERSATION_CHANNELS } from '../official-pack-metadata.ts'
import { officialPolicies } from '../official-bundle.ts'
import { loadPacingSource } from '../runtime/pacing-source.ts'
import { packJsonAsset } from '../runtime/pack-json-asset.ts'
import { readProject, packPath, manifestFile, manifest, EditConflict } from './project.ts'
import { capabilityContent, statusChoices } from './capability-content.ts'
import { acquireSourceLock, writeAtomic } from './source-files.ts'
import { buildSource } from './export.ts'

const file = 'cognition-reflection.json'
const { parseReflectionConfig } = officialPolicies
type Kind = (typeof REFLECTION_TRIGGER_KINDS)[number]
export interface TriggerDraft {
  kind: Kind
  key?: string
  actors?: 'present' | 'witnesses' | string[]
  to?: ConfigValue
  minimumObservations?: number
  channels?: (typeof REFLECTION_CONVERSATION_CHANNELS)[number][]
}
export interface ReflectionDraft {
  triggers: TriggerDraft[]
  maxCallsPerCycle?: number
}
function sourceConfig(root: string, pack: Awaited<ReturnType<typeof compileWorldPackSource>>) {
  const raw = packJsonAsset(root, pack, file)
  const parsed = parseReflectionConfig(raw, pack.content)
  const base = raw === undefined ? null : (raw as ConfigObject)
  const legacy = !!base && !Array.isArray(base.triggers)
  const config: ReflectionDraft =
    base && !legacy
      ? JSON.parse(JSON.stringify(base))
      : { triggers: structuredClone([...parsed.triggers]) as TriggerDraft[] }
  return { pack, base, config, legacy }
}

export async function reflectionBook(source: string) {
  return (await optionsFor(realpathSync(source))).book
}
async function optionsFor(root: string) {
  const project = readProject(root)
  const content = await capabilityContent(root, { project })
  const {
    pack,
    registry,
    menus,
    status: { warning },
  } = content
  const { base, config, legacy } = sourceConfig(root, pack)
  const players = new Set(pack.content.playerSlots.map(slot => slot.characterId))
  const beats = new PacingScript(loadPacingSource(root, pack)).beats
  const book = {
    base,
    config,
    legacy,
    warning,
    unlisted: !base && existsSync(packPath(root, file)),
    kinds: REFLECTION_TRIGGER_KINDS,
    channels: REFLECTION_CONVERSATION_CHANNELS,
    actors: pack.content.characters
      .filter(c => !players.has(c.characterId))
      .map(c => ({ id: String(c.characterId), name: c.displayName })),
    options: {
      status: statusChoices(content).map(({ key, label, type, options }) => ({
        id: key,
        name: label,
        type,
        ...(options ? { choices: options } : {}),
      })),
      'world-event': registry.list('event').map(e => ({ id: e.key, name: e.valueType ?? e.title })),
      'activity-end': [...menus].map(([id, m]) => ({ id, name: m.title })),
      beat: beats.map(id => ({ id, name: id })),
    },
  }
  return { pack, book }
}
type Book = Awaited<ReturnType<typeof reflectionBook>>

function checkTargets(book: Book, config: ReflectionDraft) {
  for (const t of config.triggers) {
    if (t.kind === 'conversation') continue
    const previous = book.config.triggers.filter(old => old.kind === t.kind && old.key === t.key)
    if (!book.options[t.kind].some(o => o.id === t.key) && !previous.length)
      throw new TypeError('找不到反思触发目标：' + t.key)
    if (t.kind !== 'status' || t.to === undefined || previous.some(old => same(old.to, t.to))) continue
    const field = book.options.status.find(o => o.id === t.key)
    const type = t.to === null ? 'null' : Array.isArray(t.to) ? 'array' : typeof t.to
    if (field && (type !== field.type || (field.choices && !field.choices.includes(String(t.to)))))
      throw new TypeError('反思目标值与状态类型或选项不匹配：' + t.key)
  }
}

// Leave existing beat maps in their original form whenever the edited rules still fit it.
function encode(config: ReflectionDraft, legacy: boolean) {
  if (
    legacy &&
    Object.keys(config).length === 1 &&
    config.triggers.every(
      t =>
        t?.kind === 'beat' &&
        typeof t.key === 'string' &&
        t.key !== 'triggers' &&
        Array.isArray(t.actors) &&
        Object.keys(t).length === 3,
    ) &&
    new Set(config.triggers.map(t => t.key)).size === config.triggers.length
  )
    return Object.fromEntries(config.triggers.map(t => [t.key!, t.actors]))
  return config
}
const print = (o: unknown) => JSON.stringify(o, null, 2) + '\n'
function register(root: string) {
  const m = JSON.parse(readFileSync(packPath(root, manifestFile), 'utf8'))
  m.assetFiles = [...(m.assetFiles ?? []), file]
  writeAtomic(root, manifestFile, print(m))
}

export async function saveReflection(source: string, body: Record<string, unknown>) {
  const root = realpathSync(source),
    release = acquireSourceLock(root)
  try {
    const { pack, book } = await optionsFor(root)
    if (book.unlisted) throw new TypeError('发现未登记的 ' + file + '，请先核对源清单')
    if (!same(book.base, body.base)) throw new EditConflict(file, body.base, book.base, body.config)
    const config = body.config as ReflectionDraft
    if (!Array.isArray(config?.triggers)) throw new TypeError('反思配置需要触发列表')
    const value = encode(config, book.legacy)
    parseReflectionConfig(value, pack.content)
    checkTargets(book, config)
    if (same(book.base, value)) return book
    let data = print(value)
    if (Buffer.byteLength(data) > 65536) data = JSON.stringify(value)
    const stage = mkdtempSync(join(tmpdir(), 'perspectra-reflection-'))
    try {
      await buildSource(root, stage, undefined, target => {
        writeAtomic(target, file, data)
        if (!book.base) register(target)
      })
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
    const latest = sourceConfig(root, await compileWorldPackSource(root, []))
    if (
      latest.pack.packHash !== pack.packHash ||
      !same(latest.base, book.base) ||
      (!book.base && existsSync(packPath(root, file)))
    )
      throw new EditConflict(file, book.base, latest.base, config)
    writeAtomic(root, file, data)
    if (!book.base) {
      try {
        register(root)
      } catch (err) {
        rmSync(packPath(root, file))
        throw err
      }
    }
    return reflectionBook(root)
  } finally {
    release()
  }
}

export function reflectionReferences(source: string, kind: unknown, id: unknown) {
  if (typeof id !== 'string' || !id) throw new TypeError('请选择反思引用对象')
  const root = realpathSync(source)
  // A selection in the editor only needs declared actors and the reflection asset.
  const m = manifest(root)
  if (!m.assetFiles.includes(file)) return []
  const asset = statSync(packPath(root, file))
  if (!asset.isFile() || asset.size > 65536) throw new TypeError('反思配置必须是包内不超过 64 KiB 的普通文件')
  const read = (name: string) => JSON.parse(readFileSync(packPath(root, name), 'utf8'))
  const config = parseReflectionConfig(read(file), {
    characters: m.characterFiles.flatMap(f => parseWorldPackCharactersSourceV3(read(f), f).characters),
    playerSlots: m.playerSlotFiles.flatMap(f => parseWorldPackPlayerSlotsSource(read(f), f).playerSlots),
  })
  const target =
    kind === 'activity' ? 'activity-end' : kind === 'world' ? 'status' : kind === 'event' ? 'world-event' : kind
  return config.triggers.flatMap((t, i) => {
    const match =
      kind === 'character' ? Array.isArray(t.actors) && t.actors.includes(id) : t.kind === target && t.key === id
    return match
      ? [{ section: 'reflection' as const, id: String(i), label: '反思触发 ' + (i + 1) + ' · ' + (t.key ?? '对话') }]
      : []
  })
}
