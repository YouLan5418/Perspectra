import type { RulebookEvent } from '@perspectra/core/kernel'
import { type ActivityHooks, type GeneratedActivity } from '@perspectra/sdk'
import { isJsonObject, type WorldJsonObject } from '@perspectra/sdk/contracts'

// Internal experiment only. Neither World Pack scripts nor plugins supply an executable definition.
type Item = WorldJsonObject & { kind: 'append-entity'; key: string; name: string; locationId: string }
type Action = WorldJsonObject & {
  kind: 'compose-action'
  key: string
  title: string
  locationId: string
  effect: 'take' | 'put' | 'observe'
  item?: string
  focus?: 'held' | 'placed' | 'scene'
  after?: string
  choice?: string
  observation?: string
}
export type CompositionOperation = Item | Action
/** Host keeps admission private instead of changing the SDK's activity hook signature. */
export type DirectorActivity = GeneratedActivity & {
  readonly generator: string
  readonly admission: {
    canStart(world: WorldJsonObject, publicStatus: WorldJsonObject | null): boolean
    progressAllowed?(events: readonly RulebookEvent[]): boolean
  }
}
export class CompositionError extends TypeError {}

const short = (s: unknown): s is string => typeof s === 'string' && /^[a-z][a-z0-9-]{0,22}$/u.test(s)
const words = (s: unknown, limit: number) =>
  typeof s === 'string' && s.length > 0 && s.length <= limit && s === s.trim() && !/\p{Cc}/u.test(s)

export function checkComposition(value: Record<string, unknown>): CompositionOperation {
  const { kind, key, locationId, effect } = value
  if (kind === 'compose-action' && effect === undefined)
    throw new CompositionError('每个 compose-action 必填 effect。观察类也需明确填写 observe。')
  if (!short(key) || typeof locationId !== 'string' || !/^location:[A-Za-z0-9_.:/-]{1,119}$/u.test(locationId))
    throw new CompositionError('操作需要短名和有效地点。')
  if (kind === 'append-entity' && Object.keys(value).length === 4 && words(value.name, 48)) return value as Item
  if (
    kind === 'compose-action' &&
    words(value.title, 48) &&
    Object.keys(value).every(k =>
      ['kind', 'key', 'title', 'locationId', 'effect', 'item', 'focus', 'after', 'choice', 'observation'].includes(k),
    ) &&
    (!Object.hasOwn(value, 'after') || short(value.after)) &&
    (!Object.hasOwn(value, 'choice') || short(value.choice)) &&
    (effect === 'observe'
      ? words(value.observation, 240) &&
        (Object.hasOwn(value, 'item')
          ? short(value.item) && (value.focus === 'placed' || value.focus === 'held' || !Object.hasOwn(value, 'focus'))
          : value.focus === 'scene' || !Object.hasOwn(value, 'focus'))
      : (effect === 'take' || effect === 'put') &&
        short(value.item) &&
        !Object.hasOwn(value, 'observation') &&
        !Object.hasOwn(value, 'focus'))
  )
    return value as Action
  throw new CompositionError('物品只填名称与地点。拿取和放回需要 item，观察需要 observation。请检查短名、字段及长度。')
}

type DeclaredItem = { entityId: string; name: string; kind: string; locationId: string }
type Step = {
  key: string
  op: Action
  item: DeclaredItem | undefined
  after: string | undefined
  alternatives: string[]
}
const keyOf = (key: string) => 'director-' + key
const available = (step: Step, done: ReadonlySet<string>) =>
  !done.has(step.key) && (!step.after || done.has(step.after)) && !step.alternatives.some(key => done.has(key))
const reachable = (step: Step, place: string | null | undefined) =>
  !step.item ||
  (step.op.effect === 'take' || step.op.focus === 'placed' ? place === step.op.locationId : place === null)

// At most eight one-shot operations. Explore reachable orders, including mutually exclusive outcomes.
// An authorized site is assumed visitable. This is not a route planner for custom maps.
function checkOrder(steps: Step[], items: DeclaredItem[]) {
  const reached = new Set<string>()
  const seen = new Set<string>()
  const visit = (done: Set<string>, ground: Map<string, string | null>) => {
    if (reached.size === steps.length) return
    const state = JSON.stringify([[...done].sort(), [...ground.values()]])
    if (seen.has(state)) return
    seen.add(state)
    for (const step of steps) {
      if (!available(step, done) || !reachable(step, step.item && ground.get(step.item.entityId))) continue
      reached.add(step.key)
      const next = new Map(ground)
      if (step.item && step.op.effect !== 'observe')
        next.set(step.item.entityId, step.op.effect === 'take' ? null : step.op.locationId)
      visit(new Set(done).add(step.key), next)
    }
  }
  visit(new Set(), new Map(items.map(item => [item.entityId, item.locationId])))
  if (steps.some(step => !reached.has(step.key)))
    throw new CompositionError('有操作无法到达。请检查拿取地点、物品归属、前置和互斥关系。')
}

export function planComposition(operations: readonly WorldJsonObject[], enabled: boolean) {
  const items = new Map<string, DeclaredItem>()
  const steps: Step[] = []
  if (operations.some(op => op.kind === 'append-entity' || op.kind === 'compose-action')) {
    if (!enabled) throw new CompositionError('此包没有启用组合创作实验。')
    if (operations.some(op => op.kind === 'update-location-access' || op.kind === 'retire-entity'))
      throw new CompositionError('请将关闭和退场操作单独送审。')
    if (new Set(operations.map(op => op.key)).size !== operations.length)
      throw new CompositionError('同一批短名不能重复。')
    for (const raw of operations) {
      if (raw.kind !== 'append-entity' && raw.kind !== 'compose-action') continue
      const op = checkComposition(raw)
      if (op.kind === 'append-entity') {
        items.set(op.key, {
          entityId: 'entity:' + keyOf(op.key),
          name: op.name,
          kind: '普通物品',
          locationId: op.locationId,
        })
        continue
      }
      const item = op.item ? items.get(op.item) : undefined
      if (op.item && !item) throw new CompositionError('物品只能引用本批先前创建的物品短名。')
      if (op.after && !steps.some(step => step.op.key === op.after))
        throw new CompositionError('前置只能引用本批更早的操作短名。')
      const alternatives = op.choice ? steps.filter(step => step.op.choice === op.choice) : []
      const key = keyOf(op.key)
      for (const other of alternatives) other.alternatives.push(key)
      steps.push({ key, op, item, after: op.after && keyOf(op.after), alternatives: alternatives.map(s => s.key) })
    }
  }
  const entities = [...items.values()]
  checkOrder(steps, entities)
  return { entities, steps }
}

function completed(events: readonly RulebookEvent[]) {
  const done = new Set<string>()
  for (const event of events) {
    if (event.eventType !== 'activity.updated') continue
    const data = event.data
    if (
      !isJsonObject(data) ||
      data.operation !== 'complete' ||
      typeof data.activityKey !== 'string' ||
      !isJsonObject(data.state) ||
      !isJsonObject(data.state.game) ||
      !isJsonObject(data.state.game.internal)
    )
      continue
    const proof = data.state.game.internal.directorResult
    if (isJsonObject(proof) && proof.version === 1 && proof.point === data.activityKey) done.add(data.activityKey)
  }
  return done
}

const empty = { type: 'object', properties: {}, additionalProperties: false }

export function mountComposedAction(step: Step, player: string): DirectorActivity {
  const { key, op, item } = step
  const eligible = (world: WorldJsonObject) => {
    if (world.locationId !== op.locationId || world.directorLocationClosed === true) return false
    if (!item) return true
    const visible = isJsonObject(world.items) ? world.items.current : undefined
    if (!Array.isArray(visible)) return false
    return visible.some(
      row =>
        isJsonObject(row) &&
        row.entityId === item.entityId &&
        (row.holderId === player
          ? reachable(step, null)
          : row.holderId === null && typeof row.locationId === 'string' && reachable(step, row.locationId)),
    )
  }
  const activity: ActivityHooks = {
    phases: ['choice', 'ended'],
    definition: {
      title: op.title,
      npcIds: [],
      operations: [
        { id: 'complete', label: op.title, quick: true, requiresTurn: true, schema: empty },
        { id: 'leave', label: '离开（不结算）', requiresTurn: true, schema: empty },
      ],
    },
    initialize: () => ({
      active: true,
      turn: player,
      phase: 'choice',
      round: 1,
      public: {},
      private: { [player]: {} },
      internal: {},
    }),
    policy: (_state, actor) => ({
      speech: 'none',
      speechChoices: [],
      narration: false,
      move: false,
      interactions: [],
      operations: actor === player ? ['complete', 'leave'] : [],
    }),
    resolve(state, actor, operation, _args, world) {
      if (actor !== player || !state.game.active || (operation !== 'complete' && operation !== 'leave'))
        return { rejectReason: '该操作不可用。' }
      const game = { ...state.game, active: false, turn: null, phase: 'ended', round: state.game.round + 1 }
      if (operation === 'leave') return { game, description: '已离开，未完成操作。', audience: 'self' }
      if (!eligible(world)) return { rejectReason: '地点或物品归属已变化。' }
      const result = { game: { ...game, internal: { directorResult: { version: 1, point: key } } }, audience: 'self' }
      if (op.effect === 'observe') return { ...result, description: op.observation! }
      const take = op.effect === 'take'
      return {
        ...result,
        description: (take ? '拿起了' : '放下了') + '「' + item!.name + '」。',
        items: [{ entityId: item!.entityId, to: take ? { holderId: player } : { locationId: op.locationId } }],
      }
    },
    schedule: () => ({ kind: 'wait' }),
    onOutcome: () => ({ kind: 'wait' }),
  }
  return {
    key,
    generator: 'runtime-director',
    activity,
    admission: { canStart: eligible, progressAllowed: events => available(step, completed(events)) },
  }
}
