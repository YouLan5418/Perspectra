import { randomBytes, randomUUID } from 'node:crypto'
import { runtimeCreationDefinition as definition } from './director-definition.ts'
import { isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'
import { batchIds, checkedDirectorBatch } from './runtime-director-batch.ts'
import { RuntimeDirector } from './runtime-director.ts'
import type { TailRoundRuntime } from './tail-runtime.ts'

/** Only explicitly selected, public pack locations are addressable. The agent never supplies a world ID. */
export interface DirectorAgentGrant {
  readonly token: string
  readonly brief: string
  readonly locations: readonly { id: string; name: string }[]
  /** Same-grant objects and their own approved designs only while placed on authorized ground. */
  readonly shareGroundItems?: boolean
  /** Publicly eligible titles may reveal that a one-shot interaction is no longer open. */
  readonly shareGroundActions?: boolean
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
    Object.keys(scope).some(k => !['brief', 'locationIds', 'shareGroundItems', 'shareGroundActions'].includes(k)) ||
    (Object.hasOwn(scope, 'shareGroundItems') && typeof scope.shareGroundItems !== 'boolean') ||
    (Object.hasOwn(scope, 'shareGroundActions') && typeof scope.shareGroundActions !== 'boolean') ||
    (scope.shareGroundActions === true && scope.shareGroundItems !== true) ||
    typeof scope.brief !== 'string' ||
    !scope.brief.trim() ||
    scope.brief.length > 1500 ||
    !Array.isArray(scope.locationIds) ||
    scope.locationIds.length > 32 ||
    new Set(scope.locationIds).size !== scope.locationIds.length ||
    !scope.locationIds.every((id: unknown) => typeof id === 'string' && id.startsWith('location:'))
  )
    throw invalid()
  return {
    token,
    brief: scope.brief,
    locationIds: scope.locationIds as string[],
    shareGroundItems: scope.shareGroundItems === true,
    shareGroundActions: scope.shareGroundActions === true,
  }
}

const shapes = {
  'append-location': ['key', 'name'],
  'append-character': ['key', 'locationId', 'name', 'portrayal'],
  'schedule-world-event': ['key', 'locationId', 'day', 'slot', 'observation'],
}
const compositionFields = {
  'append-entity': ['key', 'name', 'locationId'],
  'compose-action': ['key', 'title', 'locationId', 'effect', 'item?', 'focus?', 'after?', 'choice?', 'observation?'],
}
const actionRules = {
  effect: {
    take: '在 item 所在地拿起它。',
    put: '在此地放下当前持有的 item。',
    observe: '显示 observation。涉及物品必须填写 item 和观察条件。',
  },
  item: '只引用本批更早的 append-entity 短名，take 与 put 必填。',
  focus:
    '仅用于 observe。placed 要求物品仍在指定地点，held 要求玩家持有（有 item 时默认）。无关物品的纯环境观察填 scene 并省略 item。后续批次实际转移物品后，旧批次的原地观察和拿取入口失效。',
  after: '只引用本批先前的 compose-action 短名，完成该项后才出现。',
  choice: '同批同组短名互斥。每个操作至多完成一次，玩家可不参与。',
  observation: '操作中仅 observe 必填，描述可观察信息，不产生实物效果或安排人物行为。',
  timing: '所有操作发布后立即按地点和条件开放。预约的公告不会给其他操作加时间锁。',
}
/** Only validation errors about the incoming request can be returned to the external client. */
export class DirectorInputError extends TypeError {}
const exact = (row: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(row).length === fields.length && fields.every(k => Object.hasOwn(row, k))

/** User-authored data only. Generate all persistent IDs here, resolving aliases in proposal order. */
function resolveBatch(
  raw: unknown,
  places: Map<string, string>,
  composition: boolean,
  visible: ReadonlyMap<string, string>,
) {
  if (!Array.isArray(raw) || !raw.length || raw.length > definition.maxOperations)
    throw new DirectorInputError('请提交 1–8 项操作。')
  const namespace = 'a' + randomBytes(8).toString('hex') + '-'
  const seen = new Set([...places.keys(), ...visible.keys()])
  const earlier = new Map<string, { kind: string; key: string }>()
  for (const [alias, key] of visible) earlier.set(alias, { kind: 'append-entity', key })
  const additions: { id: string; name: string }[] = []
  const objects: { key: string; name: string }[] = []
  const operations = raw.map((op, index) => {
    const label = '第 ' + (index + 1) + ' 项'
    if (
      !isJsonObject(op) ||
      typeof op.kind !== 'string' ||
      !(
        (Object.hasOwn(shapes, op.kind) && exact(op, ['kind', ...shapes[op.kind as keyof typeof shapes]])) ||
        (composition && Object.hasOwn(compositionFields, op.kind))
      )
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
    const mapped: Record<string, unknown> = { ...op, key, locationId }
    if (op.kind === 'append-entity' && typeof op.name === 'string') objects.push({ key, name: op.name })
    if (op.kind === 'compose-action') {
      for (const [field, kind] of [
        ['item', 'append-entity'],
        ['after', 'compose-action'],
      ] as const) {
        if (!Object.hasOwn(op, field)) continue
        const ref = typeof op[field] === 'string' ? earlier.get(op[field]) : undefined
        if (ref?.kind !== kind && field === 'item' && visible.size)
          throw new DirectorInputError(label + '的 item 需要公开物品的 ref 或本批前面 append-entity 的短名。')
        if (ref?.kind !== kind)
          throw new DirectorInputError(label + '的 ' + field + ' 需要本批前面 ' + kind + ' 的短名。')
        mapped[field] = ref.key
      }
    }
    earlier.set(op.key, { kind: op.kind, key })
    return mapped
  })
  return { additions, objects, proposal: checkedDirectorBatch({ version: 2, id: 'agent-' + randomUUID(), operations }) }
}

type Draft = {
  service: RuntimeDirector
  id: string
  ticket: string
  submitted: boolean
  request: string
  additions: { id: string; name: string }[]
  objects: { key: string; name: string }[]
  designs: { key: string; ground: boolean; item: string; title: string; locationId: string; description?: string }[]
  snapshot: string
}

/** A single grant, held only for this local review session. No review methods or ticket leave the Host. */
export function directorAgent(runtime: TailRoundRuntime, grant: DirectorAgentGrant) {
  const locations = [...grant.locations]
  const objects: Draft['objects'] = []
  const designs: Draft['designs'] = []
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
          if (grant.shareGroundItems) {
            objects.push(...draft.objects)
            designs.push(...draft.designs)
          }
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
    const sites = new Map(locations.map(({ id }, i) => [id, 'site' + (i + 1)]))
    const info = grant.shareGroundItems
      ? runtime.directorAgentInspection({
          keys: objects.map(row => row.key),
          locations: new Set(sites.keys()),
          entrances: grant.shareGroundActions && action === 'inspect' ? designs.filter(d => d.ground) : [],
        })
      : runtime.director.inspect()
    const current = JSON.stringify([runtime.presentationGeneration, info.headSeq, info.revision])
    if (revision !== current) {
      revision = current
      snapshot = randomUUID()
      if (draft) discard('stale')
    }
    if (action === 'status' && exact(input, [])) return { status: state() }
    const visible = new Map<string, string>()
    const placed = info.placed
    const publicItems = objects.flatMap(({ key, name }, i) => {
      const site = isJsonObject(placed) && placed[key]
      const locationId = typeof site === 'string' && sites.get(site)
      if (!locationId) return []
      const ref = 'object' + (i + 1)
      visible.set(ref, key)
      return [{ ref, name, locationId }]
    })
    if (action === 'inspect' && exact(input, [])) {
      const openKeys = new Set(Array.isArray(info.openKeys) ? info.openKeys : [])
      const openAtItem = publicItems.flatMap(({ ref }) =>
        designs
          .filter(row => row.item === visible.get(ref) && openKeys.has(row.key))
          .map(row => ({ item: ref, title: row.title })),
      )
      // Previously supplied authoring data only. Never attach a completion flag or a player observation.
      const ownDesigns = publicItems.flatMap(({ ref }) =>
        designs
          .filter(row => row.item === visible.get(ref) && sites.has(row.locationId))
          .map(({ title, locationId, description }) => ({
            item: ref,
            title,
            locationId: sites.get(locationId),
            ...(description ? { description } : {}),
          })),
      )
      return {
        snapshot,
        brief: grant.brief,
        currentTime: info.currentTime,
        slots: (info.calendar as WorldJsonObject).slots,
        locations: locations.map(({ name }, i) => ({ ref: 'site' + (i + 1), name })),
        fields: info.composition === true ? { ...shapes, ...compositionFields } : shapes,
        ...(info.composition === true ? { actionRules } : {}),
        ...(publicItems.length
          ? {
              publicItems,
              ...(grant.shareGroundActions
                ? {
                    openAtItem,
                    openNote:
                      '同一授权的物品目前可在其所在地进行的拿取和原地观察。其他旧设计不能视为现在可用。此处不列持有者、角色或执行历史。',
                  }
                : {}),
              ...(ownDesigns.length
                ? {
                    ownDesigns,
                    designNote: '同一授权已经发布过的设计。尊重原有细节，避免重复相同玩法。它们不代表玩家已经执行。',
                  }
                : {}),
              actionRules: {
                ...actionRules,
                item: '引用本批更早的 append-entity 短名，或 publicItems 中的 ref。不要重新创建已有物品。首次引用旧物必须在其当前 locationId 拿取或用 placed 观察。take 和 put 必填 item。',
              },
            }
          : {}),
        maxOperations: definition.maxOperations,
        remainingBatches: definition.maxBatches - (info.savedRequests as string[]).length,
        requiresOwnerConfirmation: true,
        status: state(),
      }
    }
    if (action === 'prepare' && exact(input, ['snapshot', 'operations'])) {
      if (input.snapshot !== snapshot) throw new DirectorInputError('世界已改变，请重新 inspect。')
      if (draft?.submitted) throw new DirectorInputError('已有提案等待宿主审阅。')
      const {
        proposal,
        additions,
        objects: created,
      } = resolveBatch(
        input.operations,
        new Map(locations.map(({ id }, i) => ['site' + (i + 1), id])),
        info.composition === true,
        visible,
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
        objects: created,
        designs: proposal.operations.flatMap(op =>
          op.kind === 'compose-action' && op.item && (op.effect !== 'observe' || op.focus === 'placed')
            ? [
                {
                  key: op.key,
                  ground: op.effect === 'take' || op.focus === 'placed',
                  item: op.item,
                  title: op.title,
                  locationId: op.locationId,
                  ...(op.observation ? { description: op.observation } : {}),
                },
              ]
            : [],
        ),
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
