import { randomBytes, randomUUID } from 'node:crypto'
import { runtimeCreationDefinition as definition } from '@perspectra/sdk'
import { isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { batchIds, checkedDirectorBatch } from './runtime-director-batch.ts'
import { RuntimeDirector } from './runtime-director.ts'
import type { TailRoundRuntime } from './tail-runtime.ts'

/** Only explicitly selected, public pack locations are addressable. The agent never supplies a world ID. */
export interface DirectorAgentGrant {
  readonly token: string
  readonly brief: string
  readonly locations: readonly { id: string; name: string }[]
}

export function takeDirectorAgentSettings(env: NodeJS.ProcessEnv) {
  const token = env.PERSPECTRA_DIRECTOR_AGENT_TOKEN
  const raw = env.PERSPECTRA_DIRECTOR_AGENT_SCOPE
  delete env.PERSPECTRA_DIRECTOR_AGENT_TOKEN
  delete env.PERSPECTRA_DIRECTOR_AGENT_SCOPE
  if (token === undefined && raw === undefined) return
  const invalid = () => new TypeError('外部创作需要独立凭证、公开说明和明确的地点范围。')
  if (!token || !/^[a-f0-9]{64}$/u.test(token) || !raw || raw.length > 8192) throw invalid()
  let scope: unknown
  try {
    scope = JSON.parse(raw)
  } catch {
    throw invalid()
  }
  if (
    !isJsonObject(scope) ||
    Object.keys(scope).length !== 2 ||
    typeof scope.brief !== 'string' ||
    !scope.brief.trim() ||
    scope.brief.length > 1500 ||
    !Array.isArray(scope.locationIds) ||
    scope.locationIds.length > 32 ||
    new Set(scope.locationIds).size !== scope.locationIds.length ||
    !scope.locationIds.every((id: unknown) => typeof id === 'string' && id.startsWith('location:'))
  )
    throw invalid()
  return { token, brief: scope.brief, locationIds: scope.locationIds as string[] }
}

const shapes = {
  'append-location': ['key', 'name'],
  'append-character': ['key', 'locationId', 'name', 'portrayal'],
  'schedule-world-event': ['key', 'locationId', 'day', 'slot', 'observation'],
}
/** Only validation errors about the incoming request can be returned to the external client. */
export class DirectorInputError extends TypeError {}
const exact = (row: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(row).length === fields.length && fields.every(k => Object.hasOwn(row, k))

/** User-authored data only. Generate all persistent IDs here, resolving aliases in proposal order. */
function resolveBatch(raw: unknown, places: Map<string, string>) {
  if (!Array.isArray(raw) || !raw.length || raw.length > definition.maxOperations)
    throw new DirectorInputError('请提交 1–8 项操作。')
  const namespace = 'a' + randomBytes(8).toString('hex') + '-'
  const seen = new Set(places.keys())
  const additions: { id: string; name: string }[] = []
  const operations = raw.map((op, index) => {
    const label = '第 ' + (index + 1) + ' 项'
    if (
      !isJsonObject(op) ||
      typeof op.kind !== 'string' ||
      !Object.hasOwn(shapes, op.kind) ||
      !exact(op, ['kind', ...shapes[op.kind as keyof typeof shapes]])
    )
      throw new DirectorInputError(label + '种类或字段不在授权范围，请对照 inspect 返回的 fields。')
    if (typeof op.key !== 'string' || !/^[a-z][a-z0-9-]{0,22}$/u.test(op.key) || seen.has(op.key))
      throw new DirectorInputError(label + '需要唯一的短名，使用小写英文字母开头的 1–23 位字母、数字或连字符。')
    seen.add(op.key)
    const key = namespace + index
    if (op.kind === 'append-location') {
      const id = batchIds(key).location
      places.set(op.key, id)
      if (typeof op.name === 'string') additions.push({ id, name: op.name })
      return { ...op, key }
    }
    const locationId = typeof op.locationId === 'string' && places.get(op.locationId)
    if (!locationId) throw new DirectorInputError(label + '只允许引用公开地点别名或本批前面新增的地点短名。')
    return { ...op, key, locationId }
  })
  return { additions, proposal: checkedDirectorBatch({ version: 2, id: 'agent-' + randomUUID(), operations }) }
}

type Draft = {
  service: RuntimeDirector
  id: string
  ticket: string
  submitted: boolean
  request: string
  additions: { id: string; name: string }[]
  snapshot: string
}

/** A single grant, held only for this local review session. No review methods or ticket leave the Host. */
export function directorAgent(runtime: TailRoundRuntime, grant: DirectorAgentGrant) {
  const locations = [...grant.locations]
  let revision = '',
    snapshot = ''
  let draft: Draft | undefined
  let last: 'loaded' | 'closed' | 'stale' | undefined
  function discard(reason: 'closed' | 'stale') {
    if (draft) RuntimeDirector.withdraw(draft.service, draft.ticket)
    draft = undefined
    return (last = reason)
  }
  const state = () => {
    if (!draft) return last ?? 'idle'
    if (draft.submitted) {
      const publication = runtime.directorPublicationStatus(draft.request)
      if (publication) {
        if (publication.status === 'loaded') {
          locations.push(...draft.additions)
          draft = undefined
          last = 'loaded'
        }
        return publication.status
      }
    }
    if (!RuntimeDirector.hasDraft(draft.service, draft.ticket)) return discard('closed')
    return draft.submitted ? 'awaiting-owner' : 'prepared'
  }
  function call(action: string, input: Record<string, unknown>) {
    if (!runtime.carrierAvailable && action === 'status' && exact(input, [])) return { status: state() }
    if (!runtime.carrierAvailable) throw new DirectorInputError('当前世界正在重新加载。')
    state()
    const info = runtime.director.inspect()
    const current = JSON.stringify([runtime.presentationGeneration, info.headSeq, info.revision])
    if (revision !== current) {
      revision = current
      snapshot = randomUUID()
      if (draft) discard('stale')
    }
    if (action === 'status' && exact(input, [])) return { status: state() }
    if (action === 'inspect' && exact(input, [])) {
      return {
        snapshot,
        brief: grant.brief,
        currentTime: info.currentTime,
        slots: (info.calendar as WorldJsonObject).slots,
        locations: locations.map(({ name }, i) => ({ ref: 'site' + (i + 1), name })),
        fields: shapes,
        maxOperations: definition.maxOperations,
        remainingBatches: definition.maxBatches - (info.savedRequests as string[]).length,
        requiresOwnerConfirmation: true,
        status: state(),
      }
    }
    if (action === 'prepare' && exact(input, ['snapshot', 'operations'])) {
      if (input.snapshot !== snapshot) throw new DirectorInputError('世界已改变，请重新 inspect。')
      if (draft?.submitted) throw new DirectorInputError('已有提案等待宿主审阅。')
      const { proposal, additions } = resolveBatch(
        input.operations,
        new Map(locations.map(({ id }, i) => ['site' + (i + 1), id])),
      )
      const service = runtime.director
      const preview = service.prepare(proposal)
      if (!preview.ticket) throw new DirectorInputError('请重新预检。')
      if (draft) discard('closed')
      draft = {
        service,
        id: randomUUID(),
        ticket: preview.ticket,
        request: proposal.id,
        submitted: false,
        additions,
        snapshot,
      }
      return { draft: draft.id, status: 'prepared', operations: input.operations }
    }
    if (action === 'propose' && exact(input, ['draft'])) {
      if (!draft || draft.id !== input.draft || draft.snapshot !== snapshot)
        throw new DirectorInputError('草稿无效或已过期，请重新 inspect 和 prepare。')
      if (!draft.submitted) {
        runtime.director.propose(draft.ticket)
        draft.submitted = true
      }
      return { status: 'awaiting-owner' }
    }
    throw new DirectorInputError('不支持该操作或参数。')
  }
  return { call, close: () => discard('closed') }
}
