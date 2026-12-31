import { publicationSegments, publicationSourceText } from '@perspectra/sdk/contracts'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import {
  canonicalizeWorldJson,
  compareWorldText,
  deterministicId,
  failWorld,
  hashWorldJson,
  worldAddressKey,
  type CognitiveEpistemicKind,
  type CognitiveMemoryKind,
  type CognitiveMemoryReceipt,
  type CognitiveMemoryWatermark,
  type CharacterId,
  type ContextSourceRef,
  type FaultInjector,
  type WorldAddress,
  type WorldHash,
  type WorldJsonObject,
  type WorldJsonValue,
} from '@perspectra/sdk/contracts'
import { openMemoryDatabase, MEMORY_APPLICATION_ID, MEMORY_SCHEMA_VERSION } from './memory-schema.ts'
import {
  CognitionProjectionRebuilder,
  CharacterViewBuilder,
  parseStoredExpressionSegments,
  parseWorldJson,
  rollbackAndThrow,
  readPragmaInteger,
  sqliteFilePath,
  type WorldStore,
  worldJsonText,
} from '@perspectra/core/store'

function namespace(address: WorldAddress, characterId: CharacterId): string {
  return `${worldAddressKey(address)}\u001f${characterId}`
}

function captureRow(db: DatabaseSync, address: WorldAddress, characterId: CharacterId) {
  return db
    .prepare(
      `
      SELECT verified_through_seq, captured_through_seq, memory_epoch, source_map_hash, captured_event_hash
      FROM cognitive_memory_v2_namespaces WHERE namespace_key = ?
    `,
    )
    .get(namespace(address, characterId)) as
    | {
        verified_through_seq: number
        captured_through_seq: number
        memory_epoch: number
        source_map_hash: WorldHash
        captured_event_hash: WorldHash | null
      }
    | undefined
}
function belongsToWorld(world: WorldStore, address: WorldAddress, row: NonNullable<ReturnType<typeof captureRow>>) {
  return (
    row.captured_through_seq === 0 || row.captured_event_hash === world.eventHashAt(address, row.captured_through_seq)
  )
}

interface CognitiveSourceCandidate {
  readonly sourceType: 'observation' | 'subjective_claim' | 'character_goal'
  readonly sourceRef: ContextSourceRef
  readonly memoryKind: CognitiveMemoryKind
  readonly epistemicKind: Exclude<CognitiveEpistemicKind, 'derived_summary'>
  readonly text: string
  readonly metadata: WorldJsonValue
}

const EPISODIC_OBSERVATION_KINDS = new Set<CognitiveEpistemicKind>([
  'direct_observation',
  'observed_action',
  'subjective_inference',
  'self_intention',
])

function objectValue(value: WorldJsonValue, path: string): WorldJsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${path} must be an object`)
  return value as WorldJsonObject
}

function canonicalText(value: WorldJsonValue): string {
  return typeof value === 'string' ? value : Buffer.from(canonicalizeWorldJson(value)).toString('utf8')
}

function observedManifestation(
  value: WorldJsonValue | undefined,
  path: string,
): { readonly characterId: string; readonly text: string; readonly value: WorldJsonObject } | undefined {
  if (value === undefined) return undefined
  const manifestation = objectValue(value, path)
  if (typeof manifestation.characterId !== 'string' || manifestation.characterId.length === 0) {
    throw new Error('manifestation observation requires characterId')
  }
  if (
    manifestation.description !== null &&
    manifestation.description !== undefined &&
    typeof manifestation.description !== 'string'
  ) {
    throw new Error('manifestation observation description must be string or null')
  }
  if (!Array.isArray(manifestation.cues) || manifestation.cues.length === 0) {
    throw new Error('manifestation observation requires accepted cues')
  }
  const cueDescriptions = manifestation.cues.map((entry, index) => {
    const cue = objectValue(entry, `${path}.cues[${index}]`)
    if (typeof cue.description !== 'string' || cue.description.length === 0) {
      throw new Error('manifestation observation cue requires description')
    }
    return cue.description
  })
  return {
    characterId: manifestation.characterId,
    text: typeof manifestation.description === 'string' ? manifestation.description : cueDescriptions.join('；'),
    value: manifestation,
  }
}

function prepareCapture(address: WorldAddress, characterId: CharacterId, candidate: CognitiveSourceCandidate) {
  const memoryId = deterministicId('cognitive-memory-entry/v2', {
    address,
    characterId,
    sourceType: candidate.sourceType,
    sourceRef: candidate.sourceRef,
  })
  const captureHash = hashWorldJson('cognitive-memory-capture/v2', {
    memoryId,
    memoryKind: candidate.memoryKind,
    epistemicKind: candidate.epistemicKind,
    text: candidate.text,
    metadata: candidate.metadata,
    sourceRef: candidate.sourceRef,
  })
  return { candidate, memoryId, captureHash }
}

function orderedSources(values: readonly CognitiveSourceCandidate[]): CognitiveSourceCandidate[] {
  // One authoritative World Event can produce multiple cognitive operations; tie-break by sourceId for determinism.
  return [...values].sort(
    (left, right) =>
      left.sourceRef.sourceSeq - right.sourceRef.sourceSeq ||
      compareWorldText(left.sourceRef.sourceId, right.sourceRef.sourceId),
  )
}

/**
 * The FTS5 MATCH expression for one Recall query. Recall and its diagnostics share this so the counted
 * candidate set can never drift from the set a real Recall ranks.
 */
export function goalObjectiveText(value: WorldJsonValue): string {
  return canonicalText(objectValue(value, 'CharacterGoal').objective as WorldJsonValue)
}

/** One character's authorized experience, as a long-term memory implementation reads it. */
export interface AuthorizedSource extends WorldJsonObject {
  readonly sourceId: string
  readonly sourceHash: string
  readonly epistemicKind: string
  readonly sourceSeq: number
  readonly text: string
}

/**
 * What each character was allowed to experience, captured from committed events. It decides nothing about
 * remembering: that belongs to the memory implementation. The rows stay derivable from the world.
 */
export class AuthorizedSourceStore {
  readonly #db: DatabaseSync
  readonly #viewBuilder: CharacterViewBuilder
  readonly #worldStore: WorldStore

  constructor(
    path: string,
    worldStore: WorldStore,
    private readonly faultInjector?: FaultInjector,
  ) {
    this.#db = openMemoryDatabase(path)
    this.#worldStore = worldStore
    this.#viewBuilder = new CharacterViewBuilder(worldStore)
  }

  /** An inspection cannot migrate a v9 file or trust a height unbound to this World. */
  static capturedThrough(path: string, world: WorldStore, address: WorldAddress, characterId: CharacterId): number {
    return this.captureStatus(path, world, address, characterId)?.capturedThroughSeq ?? 0
  }

  static captureStatus(path: string, world: WorldStore, address: WorldAddress, characterId: CharacterId) {
    if (!existsSync(path)) return undefined
    const db = new DatabaseSync(sqliteFilePath(path), { readOnly: true })
    try {
      const kind = readPragmaInteger(db, 'application_id'),
        version = readPragmaInteger(db, 'user_version')
      if (!kind && !version && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) return undefined
      if (kind !== MEMORY_APPLICATION_ID) throw new Error('SQLite memory application_id mismatch')
      if (version < 10) return undefined
      if (version > MEMORY_SCHEMA_VERSION) throw new Error('SQLite memory user_version mismatch')
      const row = captureRow(db, address, characterId)
      return row && belongsToWorld(world, address, row)
        ? { capturedThroughSeq: row.captured_through_seq, memoryEpoch: row.memory_epoch }
        : undefined
    } finally {
      db.close()
    }
  }

  /** Recompute capture identities from stored content, including metadata, without changing the watermark. */
  verifyIntegrity(address: WorldAddress, characterId: CharacterId): void {
    const rows = this.#db.prepare('SELECT * FROM cognitive_memory_v2_sources WHERE namespace_key = ?')
    for (const row of rows.iterate(namespace(address, characterId))) {
      const capture = prepareCapture(address, characterId, {
        sourceType: row.source_type as CognitiveSourceCandidate['sourceType'],
        sourceRef: {
          sourceKind: 'world_event',
          sourceId: row.source_id as string,
          sourceSeq: row.source_seq as number,
          sourceHash: row.source_hash as WorldHash,
        },
        memoryKind: row.memory_kind as CognitiveMemoryKind,
        epistemicKind: row.epistemic_kind as CognitiveSourceCandidate['epistemicKind'],
        text: row.text_value as string,
        metadata: parseWorldJson(row.metadata_json as string),
      })
      if (row.memory_id !== capture.memoryId || row.capture_hash !== capture.captureHash) {
        this.#unverifiedV2(address, 'memory:audit', 'Cognitive Memory source identity is bound to divergent content')
      }
    }
  }

  /**
   * Append only this observer's new sources. The last full verification and its hashes stay together.
   * A retry after the memory commit can acknowledge the World job without issuing another receipt.
   */
  synchronize(
    address: WorldAddress,
    characterId: CharacterId,
    throughSeq: number,
    correlationId: string,
    heartbeat?: () => void,
  ): void {
    const eventHash = this.#worldStore.eventHashAt(address, throughSeq)
    if (eventHash === undefined) throw new RangeError('invalid cognitive memory prefix')
    const previous = this.watermark(address, characterId)
    const afterSeq = previous?.capturedThroughSeq ?? 0
    if (throughSeq < afterSeq)
      this.#unverifiedV2(address, correlationId, 'Cognitive Memory watermark cannot move backward')
    if (previous && throughSeq === afterSeq) return
    this.faultInjector?.hit('memory.before-catchup')
    // Resolve creation and ownership on the first capture, also after a namespace reset.
    if (!afterSeq) this.#viewBuilder.readFieldsAt(address, characterId, throughSeq, heartbeat)
    const { candidates } = this.#candidates(address, characterId, afterSeq, throughSeq, correlationId, heartbeat)
    const captures = candidates.map(candidate => prepareCapture(address, characterId, candidate))
    const key = namespace(address, characterId)
    const emptyHash =
      previous === undefined
        ? hashWorldJson('cognitive-memory-source-map/v2', { address, characterId, sourceRefs: [] })
        : undefined
    heartbeat?.()
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.watermark(address, characterId)
      if (
        current?.memoryEpoch !== previous?.memoryEpoch ||
        current?.capturedThroughSeq !== previous?.capturedThroughSeq
      )
        this.#unverifiedV2(address, correlationId, 'Cognitive Memory watermark changed during capture')
      // Rebind stale sources only inside the transaction that replaces them. Before this
      // point a fault or lost lease must leave the previous data and epoch untouched.
      const bound = current ?? this.#readWatermark(address, characterId, true)
      this.#prune(key, address, throughSeq)
      this.#captureV2Candidates(key, address, captures, correlationId)
      if (bound === undefined && emptyHash !== undefined) {
        this.#db
          .prepare(
            `
          INSERT INTO cognitive_memory_v2_namespaces(
            namespace_key, verified_through_seq, captured_through_seq, memory_epoch, source_map_hash, source_bundle_hash, captured_event_hash
          ) VALUES (?, 0, ?, 1, ?, ?, ?)
        `,
          )
          .run(key, throughSeq, emptyHash, emptyHash, eventHash)
      } else {
        this.#db
          .prepare(
            'UPDATE cognitive_memory_v2_namespaces SET captured_through_seq = ?, captured_event_hash = ? WHERE namespace_key = ?',
          )
          .run(throughSeq, eventHash, key)
      }
      this.#db.exec('COMMIT')
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
    this.faultInjector?.hit('memory.after-catchup-commit')
    heartbeat?.()
  }

  /**
   * Rebuild, verify, capture, and receipt one character namespace at an exact World prefix.
   */
  catchUp(
    address: WorldAddress,
    characterId: CharacterId,
    requiredAsOfSeq: number,
    correlationId = `memory-catchup:${characterId}:${requiredAsOfSeq}`,
    heartbeat?: () => void,
  ): CognitiveMemoryReceipt {
    if (!Number.isSafeInteger(requiredAsOfSeq) || requiredAsOfSeq < 0) {
      throw new RangeError('requiredAsOfSeq must be a non-negative safe integer')
    }
    const eventHash = this.#worldStore.eventHashAt(address, requiredAsOfSeq)
    if (eventHash === undefined) throw new RangeError('invalid cognitive memory prefix')
    this.faultInjector?.hit('memory.before-catchup')
    const characterView = this.#viewBuilder.rebuildAt(address, characterId, requiredAsOfSeq, heartbeat)
    const { candidates, cognitionHistory } = this.#candidates(
      address,
      characterId,
      0,
      requiredAsOfSeq,
      correlationId,
      heartbeat,
    )
    const sourceRefs = candidates.map(candidate => candidate.sourceRef)
    const sourceMapHash = hashWorldJson('cognitive-memory-source-map/v2', { address, characterId, sourceRefs })
    const sourceBundleHash = hashWorldJson('cognitive-memory-source-bundle/v2', {
      characterViewHash: characterView.bundleHash,
      cognitionHistoryHash: hashWorldJson('cognitive-memory-cognition-history/v2', cognitionHistory),
      sourceMapHash,
    })
    // Hash only this observer's committed sources, before taking the memory writer lock.
    const captures = candidates.map(candidate => prepareCapture(address, characterId, candidate))
    const key = namespace(address, characterId)
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.#readWatermark(address, characterId, true)
      if (current !== undefined && Math.max(current.verifiedThroughSeq, current.capturedThroughSeq) > requiredAsOfSeq) {
        this.#unverifiedV2(address, correlationId, 'Cognitive Memory watermark cannot move backward')
      }
      if (current?.verifiedThroughSeq === requiredAsOfSeq && current.sourceMapHash !== sourceMapHash) {
        this.#unverifiedV2(address, correlationId, 'Cognitive Memory source map diverged at one watermark')
      }
      const memoryEpoch = (current?.memoryEpoch ?? 1) + Number(this.#prune(key, address, requiredAsOfSeq))
      this.#captureV2Candidates(key, address, captures, correlationId)
      const capturedMemoryIds = this.#readV2Ids(key, requiredAsOfSeq)
      const watermark: CognitiveMemoryWatermark = {
        schemaVersion: 'cognitive-memory-watermark/v2',
        address,
        characterId,
        verifiedThroughSeq: requiredAsOfSeq,
        capturedThroughSeq: requiredAsOfSeq,
        memoryEpoch,
        sourceMapHash,
      }
      this.#db
        .prepare(
          `
        INSERT INTO cognitive_memory_v2_namespaces(
          namespace_key, verified_through_seq, captured_through_seq, memory_epoch, source_map_hash, source_bundle_hash, captured_event_hash
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(namespace_key) DO UPDATE SET
          verified_through_seq = excluded.verified_through_seq,
          captured_through_seq = excluded.captured_through_seq,
          source_map_hash = excluded.source_map_hash,
          source_bundle_hash = excluded.source_bundle_hash, captured_event_hash = excluded.captured_event_hash
      `,
        )
        .run(key, requiredAsOfSeq, requiredAsOfSeq, memoryEpoch, sourceMapHash, sourceBundleHash, eventHash)
      const receiptId = deterministicId('cognitive-memory-receipt/v2', {
        address,
        characterId,
        requiredAsOfSeq,
        memoryEpoch,
      })
      const receiptInput = {
        schemaVersion: 'cognitive-memory-receipt/v2' as const,
        receiptId,
        address,
        characterId,
        requiredAsOfSeq,
        watermark,
        sourceBundleHash,
        capturedMemoryIds,
        summaryIds: [],
      }
      const receipt: CognitiveMemoryReceipt = {
        ...receiptInput,
        receiptHash: hashWorldJson('cognitive-memory-receipt/v2', receiptInput),
      }
      const existing = this.#db
        .prepare(
          `
        SELECT receipt_hash FROM cognitive_memory_v2_receipts WHERE receipt_id = ?
      `,
        )
        .get(receiptId) as { receipt_hash: WorldHash } | undefined
      if (existing !== undefined && existing.receipt_hash !== receipt.receiptHash) {
        this.#unverifiedV2(address, correlationId, 'Cognitive Memory receipt diverged for one identity')
      }
      this.#db
        .prepare(
          `
        INSERT OR IGNORE INTO cognitive_memory_v2_receipts(
          receipt_id, namespace_key, required_as_of_seq, receipt_hash, receipt_json
        ) VALUES (?, ?, ?, ?, ?)
      `,
        )
        .run(receiptId, key, requiredAsOfSeq, receipt.receiptHash, worldJsonText(receipt))
      this.#db.exec('COMMIT')
      this.faultInjector?.hit('memory.after-catchup-commit')
      heartbeat?.()
      return receipt
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  watermark(address: WorldAddress, characterId: CharacterId): CognitiveMemoryWatermark | undefined {
    return this.#readWatermark(address, characterId, false)
  }

  #readWatermark(
    address: WorldAddress,
    characterId: CharacterId,
    rebind: boolean,
  ): CognitiveMemoryWatermark | undefined {
    const row = captureRow(this.#db, address, characterId)
    // Never expose unbound rows to a cached reader. Only a capture may discard and regenerate them.
    if (row && !belongsToWorld(this.#worldStore, address, row)) {
      if (!rebind) return undefined
      this.#resetNamespace(address, characterId)
      return this.watermark(address, characterId)
    }
    return row === undefined
      ? undefined
      : {
          schemaVersion: 'cognitive-memory-watermark/v2',
          address,
          characterId,
          verifiedThroughSeq: row.verified_through_seq,
          capturedThroughSeq: row.captured_through_seq,
          memoryEpoch: row.memory_epoch,
          sourceMapHash: row.source_map_hash,
        }
  }

  /** Delete only the v2 derived namespace and advance its epoch before deterministic rebuild. */
  reset(address: WorldAddress, characterId: CharacterId): number {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const nextEpoch = this.#resetNamespace(address, characterId)
      this.#db.exec('COMMIT')
      return nextEpoch
    } catch (error: unknown) {
      rollbackAndThrow(this.#db, error)
    }
  }

  #resetNamespace(address: WorldAddress, characterId: CharacterId) {
    const key = namespace(address, characterId)
    const emptyHash = hashWorldJson('cognitive-memory-source-map/v2', { address, characterId, sourceRefs: [] })
    this.#db.prepare(`DELETE FROM cognitive_memory_v2_sources WHERE namespace_key = ?`).run(key)
    this.#db.prepare(`DELETE FROM cognitive_memory_v2_receipts WHERE namespace_key = ?`).run(key)
    const row = this.#db
      .prepare(
        `
        INSERT INTO cognitive_memory_v2_namespaces(
          namespace_key, verified_through_seq, captured_through_seq, memory_epoch, source_map_hash, source_bundle_hash
        ) VALUES (?, 0, 0, 1, ?, ?)
        ON CONFLICT(namespace_key) DO UPDATE SET
          verified_through_seq = 0, captured_through_seq = 0, memory_epoch = memory_epoch+1, captured_event_hash=NULL,
          source_map_hash = excluded.source_map_hash, source_bundle_hash = excluded.source_bundle_hash,
          terms_tokenizer_id = NULL RETURNING memory_epoch
      `,
      )
      .get(key, emptyHash, emptyHash) as { memory_epoch: number }
    return row.memory_epoch
  }

  #candidates(
    address: WorldAddress,
    characterId: CharacterId,
    afterSeq: number,
    requiredAsOfSeq: number,
    correlationId: string,
    heartbeat?: () => void,
  ) {
    const cognitionHistory = new CognitionProjectionRebuilder(this.#worldStore)
      .historySince(address, afterSeq, requiredAsOfSeq, heartbeat)
      .filter(record => record.characterId === characterId)
    const candidates = orderedSources([
      ...this.#observationCandidates(address, characterId, afterSeq, requiredAsOfSeq, correlationId, heartbeat),
      ...cognitionHistory
        .filter(record => record.kind === 'subjective-claim')
        .map(record => ({
          sourceType: 'subjective_claim' as const,
          sourceRef: record.sourceRef,
          memoryKind: 'belief' as const,
          epistemicKind: 'subjective_inference' as const,
          text: canonicalText(objectValue(record.value, 'SubjectiveClaim').proposition as WorldJsonValue),
          metadata: {
            projectionId: record.id,
            stance: objectValue(record.value, 'SubjectiveClaim').stance as WorldJsonValue,
          },
        })),
      ...cognitionHistory
        .filter(record => record.kind === 'character-goal')
        .map(record => ({
          sourceType: 'character_goal' as const,
          sourceRef: record.sourceRef,
          memoryKind: 'intention' as const,
          epistemicKind: 'self_intention' as const,
          text: goalObjectiveText(record.value),
          metadata: {
            projectionId: record.id,
            status: objectValue(record.value, 'CharacterGoal').status as WorldJsonValue,
          },
        })),
    ])
    return { candidates, cognitionHistory }
  }

  // Invalidate Host delta caches in the same transaction that drops the rows.
  #prune(key: string, address: WorldAddress, through: number) {
    const revoked = this.#worldStore.revokedSources(address, through)
    if (!revoked.size) return false
    const result = this.#db
      .prepare(
        'DELETE FROM cognitive_memory_v2_sources WHERE namespace_key=? AND source_seq IN (SELECT value FROM json_each(?))',
      )
      .run(key, JSON.stringify([...revoked]))
    if (!result.changes) return false
    this.#db
      .prepare('UPDATE cognitive_memory_v2_namespaces SET memory_epoch=memory_epoch+1 WHERE namespace_key=?')
      .run(key)
    return true
  }

  #observationCandidates(
    address: WorldAddress,
    characterId: CharacterId,
    afterSeq: number,
    asOfWorldSeq: number,
    correlationId: string,
    heartbeat?: () => void,
  ): CognitiveSourceCandidate[] {
    const candidates: CognitiveSourceCandidate[] = []
    const revoked = this.#worldStore.revokedSources(address, asOfWorldSeq)
    for (const [index, event] of this.#worldStore
      .readEventsRange(address, afterSeq, asOfWorldSeq, ['observation.upsert'])
      .entries()) {
      if (index % 128 === 0) heartbeat?.()
      if (revoked.has(event.seq)) continue
      try {
        const data = objectValue(event.data, `observation.upsert@${event.seq}`)
        if (typeof data.id !== 'string' || data.id.length === 0)
          throw new Error('observation id must be a non-empty string')
        const value = objectValue(data.value as WorldJsonValue, `observation.upsert@${event.seq}.value`)
        if (value.observerId !== characterId) continue
        const content = value.content ?? value
        const contentObject =
          typeof content === 'object' && content !== null && !Array.isArray(content)
            ? (content as WorldJsonObject)
            : undefined
        const speechValue = contentObject?.speech
        const manifestation = observedManifestation(
          contentObject?.manifestation,
          `observation.upsert@${event.seq}.value.content.manifestation`,
        )
        let memoryKind: CognitiveMemoryKind = 'episodic'
        let epistemicKind: Exclude<CognitiveEpistemicKind, 'derived_summary'>
        let text = canonicalText(content)
        let metadata: WorldJsonValue = { observationId: data.id }
        if (speechValue !== undefined) {
          const speech = objectValue(speechValue, `observation.upsert@${event.seq}.value.content.speech`)
          if (typeof speech.characterId !== 'string') throw new Error('communication observation requires characterId')
          const segments =
            speech.segments === undefined ? publicationSegments(speech) : parseStoredExpressionSegments(speech.segments)
          memoryKind = 'communication'
          epistemicKind = 'reported_speech'
          text =
            publicationSourceText(speech) +
            (manifestation === undefined ? '' : `; ${manifestation.characterId} appeared: ${manifestation.text}`)
          metadata = {
            observationId: data.id,
            speakerId: speech.characterId,
            ...(typeof speech.medium === 'string'
              ? { medium: speech.medium, addresseeIds: speech.addresseeIds ?? [] }
              : {}),
            ...(speech.segments === undefined ? {} : { segments }),
            ...(speech.narration === undefined ? {} : { narration: speech.narration }),
            ...(manifestation === undefined ? {} : { manifestation: manifestation.value }),
          }
        } else if (manifestation !== undefined) {
          epistemicKind = 'direct_observation'
          text = `${manifestation.characterId} appeared: ${manifestation.text}`
          metadata = { observationId: data.id, manifestation: manifestation.value }
        } else {
          const declared = value.epistemicKind
          if (declared !== undefined && !EPISODIC_OBSERVATION_KINDS.has(declared as CognitiveEpistemicKind)) {
            throw new Error('observation epistemicKind is unsupported for episodic capture')
          }
          epistemicKind =
            (declared as Exclude<CognitiveEpistemicKind, 'derived_summary'> | undefined) ??
            (contentObject?.actionType === undefined ? 'direct_observation' : 'observed_action')
        }
        if (contentObject?.playerInput !== undefined) {
          const input = objectValue(contentObject.playerInput, `observation.upsert@${event.seq}.playerInput`)
          if (
            typeof input.actorId !== 'string' ||
            typeof input.sourceText !== 'string' ||
            !Array.isArray(input.sourceSpans)
          )
            throw new Error('player input evidence is malformed')
          // Observations already gate access. Preserve the source when a speech-specific renderer
          // replaces the generic content; it stays a player report, never a committed effect.
          if (speechValue !== undefined)
            text += `; original player input (interpretation evidence, not an adjudicated outcome): ${input.sourceText}`
          metadata = { ...(metadata as WorldJsonObject), playerInput: input }
        }
        candidates.push({
          sourceType: 'observation',
          sourceRef: {
            sourceKind: 'world_event',
            sourceId: `event:${event.seq}`,
            sourceSeq: event.seq,
            sourceHash: event.eventHash,
          },
          memoryKind,
          epistemicKind,
          text,
          metadata,
        })
      } catch (error: unknown) {
        this.#unverifiedV2(address, correlationId, `Observation source is malformed: ${String(error)}`)
      }
    }
    return candidates
  }

  #captureV2Candidates(
    key: string,
    address: WorldAddress,
    captures: readonly ReturnType<typeof prepareCapture>[],
    correlationId: string,
  ): void {
    if (!captures.length) return
    const lookup = this.#db.prepare(`
      SELECT memory_id, source_seq, source_hash, capture_hash, metadata_json FROM cognitive_memory_v2_sources
      WHERE namespace_key = ? AND source_id = ?
    `)
    const insert = this.#db.prepare(`
      INSERT INTO cognitive_memory_v2_sources(
        namespace_key, memory_id, source_type, source_id, source_seq, source_hash,
        memory_kind, epistemic_kind, text_value, metadata_json, capture_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(namespace_key, memory_id) DO NOTHING
    `)
    for (const { candidate, memoryId, captureHash } of captures) {
      const existing = lookup.get(key, candidate.sourceRef.sourceId)
      if (existing) {
        if (
          existing.memory_id !== memoryId ||
          existing.source_seq !== candidate.sourceRef.sourceSeq ||
          existing.source_hash !== candidate.sourceRef.sourceHash ||
          existing.capture_hash !== captureHash ||
          worldJsonText(parseWorldJson(existing.metadata_json as string)) !== worldJsonText(candidate.metadata)
        ) {
          this.#unverifiedV2(address, correlationId, 'Cognitive Memory source identity is bound to divergent content')
        }
        continue
      }
      const inserted = insert.run(
        key,
        memoryId,
        candidate.sourceType,
        candidate.sourceRef.sourceId,
        candidate.sourceRef.sourceSeq,
        candidate.sourceRef.sourceHash,
        candidate.memoryKind,
        candidate.epistemicKind,
        candidate.text,
        worldJsonText(candidate.metadata),
        captureHash,
      )
      if (inserted.changes !== 1) {
        this.#unverifiedV2(address, correlationId, 'Cognitive Memory ID is bound to divergent content')
      }
    }
  }

  #readV2Ids(key: string, asOfWorldSeq: number): string[] {
    const rows = this.#db
      .prepare(
        `
      SELECT memory_id
      FROM cognitive_memory_v2_sources
      WHERE namespace_key = ? AND source_seq <= ?
      ORDER BY source_seq, source_type, source_id
    `,
      )
      .all(key, asOfWorldSeq) as Array<{ memory_id: string }>
    return rows.map(row => row.memory_id)
  }

  sources(
    address: WorldAddress,
    characterId: CharacterId,
    throughSeq: number,
    afterSeq = 0,
  ): readonly AuthorizedSource[] {
    if (!this.watermark(address, characterId)) return []
    const rows = this.#db
      .prepare(
        `SELECT source_id,source_hash,epistemic_kind,source_seq,text_value,memory_kind,
          CASE WHEN source_type IN ('subjective_claim','character_goal') THEN metadata_json END AS cognition
          FROM cognitive_memory_v2_sources WHERE namespace_key=? AND source_seq>? AND source_seq<=?
          ORDER BY source_seq,source_id`,
      )
      .all(namespace(address, characterId), afterSeq, throughSeq) as {
      source_id: string
      source_hash: string
      epistemic_kind: string
      source_seq: number
      text_value: string
      memory_kind: string
      cognition: string | null
    }[]
    const revoked = this.#worldStore.revokedSources(address)
    const visible = rows.filter(row => !revoked.has(row.source_seq))
    // Speech scope was not part of the v2 capture. Read only the requested delta of
    // observation events and bind each authorized row to its original event, never to prose.
    const messages = visible.filter(row => row.memory_kind === 'communication')
    const publications = new Map<number, WorldJsonObject>()
    if (messages.length) {
      const bySeq = new Map(messages.map(row => [row.source_seq, row.source_hash]))
      for (const event of this.#worldStore.readEventsRange(
        address,
        messages[0]!.source_seq - 1,
        messages.at(-1)!.source_seq,
        ['observation.upsert'],
      )) {
        if (bySeq.get(event.seq) !== event.eventHash) continue
        const value = objectValue(objectValue(event.data, 'observation').value!, 'observation value')
        const content = objectValue(value.content ?? value, 'observation content')
        if (value.observerId !== characterId || content.contentVisibility === 'occurrence_only') continue
        const speech = objectValue(content.speech!, 'communication speech')
        const appearance = observedManifestation(content.manifestation, 'communication manifestation')
        const player = content.playerInput === undefined ? undefined : objectValue(content.playerInput, 'player input')
        publications.set(event.seq, {
          speakerId: speech.characterId!,
          segments: publicationSegments(speech).map(({ type, text }) => ({ type, text })),
          ...(typeof speech.scope === 'string' ? { scope: speech.scope } : {}),
          ...(typeof speech.medium === 'string' ? { medium: speech.medium } : {}),
          ...(Array.isArray(speech.addresseeIds)
            ? { addresseeIds: speech.addresseeIds.filter(id => typeof id === 'string') }
            : {}),
          ...(appearance ? { appearance: { actorId: appearance.characterId, text: appearance.text } } : {}),
          ...(player && typeof player.sourceText === 'string' ? { playerInput: player.sourceText } : {}),
        })
      }
    }
    return visible.flatMap(row => {
      const attribution = row.cognition
        ? objectValue(parseWorldJson(row.cognition), 'cognition source')
        : publications.get(row.source_seq)
      if (row.memory_kind === 'communication' && !attribution) return []
      return [
        {
          sourceId: row.source_id,
          sourceHash: row.source_hash,
          epistemicKind: row.epistemic_kind,
          sourceSeq: row.source_seq,
          text: row.text_value,
          ...(attribution ? { attribution } : {}),
        },
      ]
    })
  }

  /** Consume World-transaction jobs idempotently; a crash before the receipt simply repeats derived work. */
  processPending(
    address: WorldAddress,
    ownerId: string,
    fencingToken: number,
    heartbeat: () => void,
  ): {
    readonly completed: number
    readonly failed: readonly { readonly characterId: CharacterId; readonly error: string }[]
  } {
    let completed = 0
    const failed: Array<{ characterId: CharacterId; error: string }> = []
    for (const job of this.#worldStore.readCognitiveJobs(address)) {
      try {
        const watermark = this.watermark(address, job.characterId)
        if (watermark === undefined || watermark.capturedThroughSeq < job.asOfWorldSeq) {
          this.synchronize(address, job.characterId, job.asOfWorldSeq, `cognitive-job:${job.jobId}`, heartbeat)
        }
        heartbeat()
        this.#worldStore.recordCognitiveJobResult(
          address,
          job.jobId,
          ownerId,
          fencingToken,
          'completed',
          null,
          `cognitive-job:${job.jobId}`,
        )
        completed += 1
      } catch (error: unknown) {
        const message = String(error)
        this.#worldStore.recordCognitiveJobResult(
          address,
          job.jobId,
          ownerId,
          fencingToken,
          'failed',
          message,
          `cognitive-job:${job.jobId}`,
        )
        failed.push({ characterId: job.characterId, error: message })
        if (
          error instanceof Error &&
          'envelope' in error &&
          (error as { envelope?: { category?: string } }).envelope?.category === 'integrity'
        )
          throw error
      }
    }
    return { completed, failed }
  }

  /** Repair the derived rows during quarantine Maintenance from a verified World prefix. */
  rebuildBranch(
    address: WorldAddress,
    characterIds: readonly CharacterId[],
    asOfWorldSeq: number,
    correlationId: string,
  ): WorldHash {
    const views = [...new Set(characterIds)].sort(compareWorldText).map(characterId => {
      this.reset(address, characterId)
      this.catchUp(address, characterId, asOfWorldSeq, `${correlationId}:${characterId}`)
      return this.#viewBuilder.rebuildAt(address, characterId, asOfWorldSeq).bundleHash
    })
    return hashWorldJson('cognitive-memory-branch-rebuild', { address, asOfWorldSeq, views })
  }

  close(): void {
    this.#db.close()
  }

  #unverifiedV2(address: WorldAddress, correlationId: string, message: string): never {
    failWorld({
      errorCode: 'MEMORY_SOURCE_UNVERIFIED',
      category: 'integrity',
      message,
      retryable: false,
      correlationId,
      address,
    })
  }
}
