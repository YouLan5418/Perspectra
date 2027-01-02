import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { GameplayRuntime } from '../gameplay/gameplay-runtime.ts'
import { assertGameplayServices, type GameplayService } from '../gameplay/required-services.ts'
import { WorldExecutionEngine, type WorldRoundSnapshot } from '@perspectra/core'
import { StatusState } from '../gameplay/status-state.ts'
import type { StatusSource, SeamProvider, StatusInstance, WorldReader } from '@perspectra/sdk'
import { createWorldCast } from './world-cast.ts'
import {
  createWorldInstanceScope,
  createPluginCallContext,
  callPluginOpen,
  callPluginForValue,
  hostCapability,
} from '@perspectra/core/runtime'
import { runtimeManifestFromStored } from '@perspectra/core/kernel'
import { worldAddressKey, brandId, type WorldHash, type WorldJsonObject } from '@perspectra/sdk/contracts'
import {
  sqliteFilePath,
  noticeCursorAt,
  noticeStorageEnabled,
  readStoredBranchIdentity,
  type StoredBranchIdentity,
} from '@perspectra/core/store'
import { readPluginSet, type PluginSetRecord } from './plugin-set.ts'
import { assertSavedPackContent, type PackContent } from './pack-content.ts'

/** Check gameplay services even for a new save. Existing saves also run the registered core against a read-only prefix. */
export async function preflightGameplay(
  directory: string,
  recordDirectory: string,
  content: PackContent | undefined,
  availableServices: readonly GameplayService[],
  options: { readonly skipHistory?: boolean; readonly allowUpgrade?: boolean } = {},
): Promise<WorldRoundSnapshot | undefined> {
  const saved = options.skipHistory ? undefined : readPluginSet(recordDirectory)
  assertSavedPackContent(saved, content?.compatibility ?? {})
  for (const definition of content?.gameplay ?? []) assertGameplayServices(definition, availableServices)
  if (options.skipHistory) return
  const file = join(directory, 'world.sqlite')
  if (!existsSync(file)) return
  if (!saved) throw new Error('已有世界缺少 plugin-set.json 插件数据兼容记录，当前版本不能自动迁移此实验存档。')
  const db = new DatabaseSync(sqliteFilePath(file), { readOnly: true })
  let snapshot: WorldRoundSnapshot
  try {
    db.exec('BEGIN')
    snapshot = readGameplaySnapshot(db, readStoredBranchIdentity(db))
  } finally {
    db.close()
  }
  assertOwnedData(snapshot, saved, content)
  // Cold upgrades validate the complete candidate prefix, including new holders, before committing.
  if (!options.allowUpgrade) await validateGameplaySnapshot(snapshot, content, availableServices)
  return snapshot
}

/** Caller holds a read transaction, so the active revision and prefix are from the same head. */
export function readGameplaySnapshot(db: DatabaseSync, identity: StoredBranchIdentity): WorldRoundSnapshot {
  const { address, headSeq, tick, activeManifestHash } = identity
  const key = worldAddressKey(address)
  if (noticeStorageEnabled(db)) noticeCursorAt(db, key, headSeq)
  const record = db.prepare('SELECT manifest_json FROM world_manifests WHERE manifest_hash=?').get(activeManifestHash)
  if (!record) throw new Error('已有世界缺少已激活的 Manifest。')
  const manifest = runtimeManifestFromStored(JSON.parse(String(record.manifest_json)))
  if (worldAddressKey(manifest.address) !== key) throw new Error('存档分支地址与生效清单不一致。')
  const events = db
    .prepare(
      'SELECT seq,tick,event_type,event_version,data_json,event_hash,previous_hash,transaction_id,event_ordinal FROM events WHERE address_key=? AND seq<=? ORDER BY seq',
    )
    .all(key, headSeq)
    .map(row => ({
      address,
      eventHash: row.event_hash as WorldHash,
      previousHash: row.previous_hash as WorldHash | 'genesis',
      transactionId: brandId(String(row.transaction_id), 'TransactionId'),
      eventOrdinal: Number(row.event_ordinal),
      seq: Number(row.seq),
      tick: Number(row.tick),
      eventType: String(row.event_type),
      eventVersion: Number(row.event_version),
      data: JSON.parse(String(row.data_json)),
    }))
  return {
    head: { headSeq, tick, eventHash: events.at(-1)?.eventHash ?? 'genesis' },
    manifest,
    manifestHash: activeManifestHash,
    events,
    prior: undefined,
  }
}

export function assertOwnedData(
  snapshot: WorldRoundSnapshot,
  saved: PluginSetRecord,
  content: PackContent | undefined,
) {
  for (const [id, { record }] of Object.entries(content?.compatibility ?? {})) {
    if (saved.gameplayData?.[id]) continue
    const hasOwnedData = snapshot.events.some(({ eventType, data }) => {
      const value = data as WorldJsonObject
      if (eventType === 'activity.updated') return record.activities.some(item => item.key === value.activityKey)
      return (
        eventType === 'status.updated' &&
        Array.isArray(value.changes) &&
        value.changes.some(change => record.statuses.some(item => item.key === change.key))
      )
    })
    if (hasOwnedData) throw new Error(id + ' 插件已有持久状态，但 plugin-set.json 缺少必要的数据兼容记录。')
  }
}

export async function validateGameplaySnapshot(
  snapshot: WorldRoundSnapshot,
  content: PackContent | undefined,
  availableServices: readonly GameplayService[],
) {
  if (!content?.gameplay.length) return
  const scope = await createWorldInstanceScope(new Context())
  const engine = new WorldExecutionEngine({
    scope,
    characters: snapshot.manifest.characters.map(row => row.characterId),
    settle: async () => undefined,
  })
  const runtime = new GameplayRuntime({
    scope,
    manifest: snapshot.manifest,
    engine,
    availableServices,
    read: async () => snapshot,
    execute: async (_owner, _actor, adjudicate) => {
      adjudicate(snapshot)
      return undefined
    },
  })
  try {
    for (const definition of content.gameplay) runtime.register(definition, content.configs.get(definition) ?? {})
    await runtime.preflightRecovery()
  } finally {
    runtime.close()
    engine.close()
    await scope.close()
  }
}

/** Schema inspection uses the selected capability and a prefix reader, without opening a writable store. */
export async function preflightStatus(
  snapshot: WorldRoundSnapshot | undefined,
  source: StatusSource | undefined,
  provider: SeamProvider<StatusInstance> | undefined,
  directory: string,
  inspect?: (state: StatusState, initialize: () => unknown) => void,
): Promise<void> {
  if (!snapshot || !source) return
  if (!provider) throw new TypeError('状态存档需要所选状态机制')
  const scope = await createWorldInstanceScope(new Context())
  const context = createPluginCallContext(scope)
  const prefix = snapshot.events
  const world: WorldReader = {
    head: () => ({ headSeq: snapshot.head.headSeq, tick: snapshot.head.tick }),
    readEvents: (after, through, types) =>
      structuredClone(
        prefix.filter(
          event => event.seq > after && event.seq <= through && (!types || types.includes(event.eventType)),
        ),
      ) as unknown as WorldJsonObject[],
    eventTicks: through =>
      prefix.filter(event => event.seq <= through).map(event => ({ seq: event.seq, tick: event.tick })),
    characterObservations: (id, through) =>
      structuredClone(
        prefix
          .filter(
            event =>
              event.seq <= through &&
              event.eventType === 'observation.upsert' &&
              (event.data as WorldJsonObject).value &&
              ((event.data as WorldJsonObject).value as WorldJsonObject).observerId === id,
          )
          .map(event => (event.data as WorldJsonObject).value as WorldJsonObject),
      ),
    authorizedSources: () => {
      throw new TypeError('Persistent memory sources are unavailable during pure status-schema preflight')
    },
  }
  const player = snapshot.manifest.playerBindings[0]!.characterId
  const reader = Object.fromEntries(
    Object.entries(world).map(([name, work]) => [name, hostCapability(context, work)]),
  ) as unknown as WorldReader
  try {
    const instance = await callPluginOpen(
      context,
      'preflight:status',
      provider.id,
      provider,
      {
        address: snapshot.manifest.address,
        worldVersion: 'status-schema-preflight',
        candidate: true,
        dataDirectory: join(directory, 'plugins', provider.id),
        instanceDirectory: directory,
        cast: createWorldCast(
          snapshot.manifest,
          player,
          snapshot.manifest.characters.filter(row => row.characterId !== player).map(row => row.characterId),
        ),
        world: reader,
        statusSource: source,
      },
      scope.signal,
    )
    const definition = callPluginForValue(context, provider.id, 'definition', () => instance.definition)
    const state = new StatusState(
      definition,
      snapshot.manifest.characters.map(row => row.characterId),
      snapshot.manifest.entities,
      snapshot.manifest.locations.map(row => row.locationId),
    )
    if (inspect)
      inspect(state, () =>
        callPluginForValue(context, provider.id, 'initialize', () =>
          instance.initialize(snapshot.manifest.characters.map(row => row.characterId)),
        ),
      )
    else state.validateSnapshot(prefix)
  } finally {
    await scope.close()
  }
}
