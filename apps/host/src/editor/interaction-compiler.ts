import { existsSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  acceptsVariableValue,
  requireVariableValue,
  conditionLeaves,
  parseWorldVariable,
  type WorldVariable,
  variableKey,
  type ChoiceCondition,
  type Scalar,
  type WorldVariableDefinition,
} from '@perspectra/world-pack/editor-fields'
import type { OperationAvailability, OperationToolProjection } from '@perspectra/sdk'
import { stateId, type StateReference } from '@perspectra/sdk/contracts'
import { parseStateReferences } from '../gameplay/state-bindings.ts'
import { operationOptions } from '../gameplay/operation-descriptor.ts'
import { interactionEffects, definitionOf, audiences, destinations } from './flow-definitions.ts'
import { readCondition } from './activity-graph.ts'
import { interactionStateUses, recordInteractionAccess } from '../managed/state-uses.ts'
export { interactionStateUses } from '../managed/state-uses.ts'
import {
  type Effect,
  type Interaction,
  type TravelLock,
  type InteractionVariable,
  type InteractionsDraft,
  type Bindings,
  renderInteractionSource,
  readInteractionSource,
  responders,
  interactionModuleId,
  gameplayFile,
} from '../managed/interactions.ts'
export { type InteractionsDraft, responders, interactionModuleId, gameplayFile } from '../managed/interactions.ts'
import { manifest, packPath } from '../pack-source.ts'
import type { EditorProject } from './project.ts'
import { writeAtomic } from './source-files.ts'
import { worldValues, checkInitialValues, type WorldValueCheck } from './world-values.ts'

export const interactionsFile = 'creator-interactions.json'
function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k)))
    throw new TypeError('交互草稿含无效字段')
  return value as Record<string, unknown>
}
function text(value: unknown, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError('交互文本或引用无效')
  return value
}
export function validateInteractionReference(
  definition: WorldVariable | undefined,
  key: string,
  value: Scalar,
  access: 'read' | 'propose',
  check: WorldValueCheck,
): asserts definition is WorldVariable {
  const id = stateId({ scope: 'world', key })
  if (!definition || definition.key !== key) throw new TypeError('未声明的交互公共变量：' + id)
  if (!definition.readable) throw new TypeError('日常交互不能读取隐藏状态：' + id)
  if (access === 'propose' && (!definition.editable || !definition.writable || definition.activities))
    throw new TypeError('日常交互未获该状态的变更权限：' + id)
  check(definition, value, '日常交互 › ' + id)
}
function effect(raw: unknown): Effect {
  const declaration = definitionOf(interactionEffects, (raw as { kind?: unknown } | null)?.kind)
  if (!declaration) throw new TypeError('不支持的交互效果')
  const e = fields(raw, ['kind', ...declaration.fields])
  if (e.kind === 'set-world-var' || e.kind === 'set-character-var') {
    if (
      !['number', 'boolean', 'string'].includes(typeof e.value) ||
      !acceptsVariableValue({ type: typeof e.value as WorldVariableDefinition['type'] }, e.value)
    )
      throw new TypeError(e.kind === 'set-character-var' ? '操作者个人状态赋值无效' : '公共变量赋值无效')
    return { kind: e.kind, ref: variableKey(e.ref), value: e.value }
  }
  if (e.kind === 'emit-observation') {
    if (typeof e.audience !== 'string' || !Object.hasOwn(audiences, e.audience)) throw new TypeError('观察受众无效')
    return { kind: e.kind, audience: e.audience as keyof typeof audiences, text: text(e.text, 2000) }
  }
  if (e.kind === 'transfer-item') {
    if (typeof e.to !== 'string' || !Object.hasOwn(destinations, e.to)) throw new TypeError('物品去向无效')
    return { kind: e.kind, entityId: text(e.entityId), to: e.to as keyof typeof destinations }
  }
  throw new TypeError('不支持的交互效果')
}
export function parseInteractionsDraft(value: unknown): InteractionsDraft {
  const d = fields(value, ['version', 'interactions', 'travelLocks', 'variables'])
  if (
    d.version !== 1 ||
    !Array.isArray(d.interactions) ||
    !Array.isArray(d.travelLocks) ||
    (d.variables !== undefined && !Array.isArray(d.variables))
  )
    throw new TypeError('交互草稿版本或列表无效')
  const ids = new Set<string>()
  function id(raw: unknown, operation: boolean) {
    const id = text(raw, 160)
    if (!/^[a-z][a-z0-9.:-]*$/.test(id) || (operation && !/[.:]/.test(id)) || ids.has(id))
      throw new TypeError('交互或通行锁标识重复、无效或缺少命名空间：' + id)
    ids.add(id)
    return id
  }
  const variables = d.variables?.map((raw, i): InteractionVariable => {
    const input = fields(raw, [
      'key',
      'label',
      'type',
      'initial',
      'alwaysKnown',
      'options',
      'bar',
      'playerTruth',
      'owner',
    ])
    const v = parseWorldVariable(input)
    if (input.owner === 'character') {
      if (v.alwaysKnown || v.bar || v.playerTruth)
        throw new TypeError('variables/' + i + ' › 操作者个人状态只能由各自持有人读取')
      return { ...v, owner: 'character' }
    }
    if (input.owner !== undefined) throw new TypeError('variables/' + i + '/owner › 仅允许 character，公共变量请省略')
    if (v.alwaysKnown === false || v.bar || v.playerTruth)
      throw new TypeError('日常交互只支持唯一且公开的变量，请选择操作者个人状态或在世界规则中配置')
    return v
  })
  const declarations = new Map(variables?.map(v => [v.key, v]))
  if (variables && declarations.size !== variables.length) throw new TypeError('日常交互的变量键须唯一')
  const interactions = d.interactions.map((raw): Interaction => {
    const a = fields(raw, [
      'id',
      'label',
      'group',
      'targetKind',
      'allowNpc',
      'availability',
      'tool',
      'npcHint',
      'when',
      'effects',
      'responders',
    ])
    if (
      (a.targetKind !== 'self' && a.targetKind !== 'scene-character') ||
      typeof a.allowNpc !== 'boolean' ||
      !Array.isArray(a.effects)
    )
      throw new TypeError('交互目标、NPC 权限或效果列表无效')
    const r = a.responders
    if (r !== 'none' && r !== 'scene' && (!Array.isArray(r) || r.length !== new Set(r).size))
      throw new TypeError('回应范围无效')
    const effects = a.effects.map(effect)
    const writes = new Set<string>()
    for (const e of effects) {
      if (e.kind === 'emit-observation') continue
      if (e.kind === 'transfer-item' && e.to === 'target' && a.targetKind !== 'scene-character')
        throw new TypeError('交付物品须选择同场角色')
      const key =
        e.kind === 'transfer-item'
          ? 'item/' + e.entityId
          : (e.kind === 'set-character-var' ? 'character/' : 'world/') + e.ref
      if (writes.has(key)) throw new TypeError('同一交互不能重复写入：' + key)
      writes.add(key)
    }
    const operationId = id(a.id, true)
    // Check the closed draft shape here. The operation descriptor validates and normalizes values.
    const { availability, tool } = operationOptions({
      id: operationId,
      ...(a.availability === undefined
        ? {}
        : { availability: fields(a.availability, ['scope', 'access']) as unknown as OperationAvailability }),
      ...(a.tool === undefined
        ? {}
        : { tool: fields(a.tool, ['presentation', 'name', 'description']) as unknown as OperationToolProjection }),
    })
    return {
      id: operationId,
      label: text(a.label, 80),
      ...(a.group === undefined ? {} : { group: text(a.group, 80) }),
      targetKind: a.targetKind,
      allowNpc: a.allowNpc,
      ...(a.availability === undefined ? {} : { availability }),
      ...(tool ? { tool } : {}),
      ...(a.npcHint === undefined ? {} : { npcHint: text(a.npcHint, 2000) }),
      when: readCondition(a.when, 'interaction'),
      effects,
      responders: Array.isArray(r) ? r.map(v => text(v)) : r,
    }
  })
  const travelLocks = d.travelLocks.map((raw): TravelLock => {
    const l = fields(raw, ['id', 'fromLocationId', 'toLocationId', 'condition', 'rejectMessage', 'showBlocked'])
    if (l.showBlocked !== undefined && typeof l.showBlocked !== 'boolean') throw new TypeError('通行锁显示设置无效')
    return {
      id: id(l.id, false),
      ...(l.fromLocationId === undefined ? {} : { fromLocationId: text(l.fromLocationId) }),
      toLocationId: text(l.toLocationId),
      condition: readCondition(l.condition, 'travelLock'),
      rejectMessage: text(l.rejectMessage, 2000),
      ...(l.showBlocked === undefined ? {} : { showBlocked: l.showBlocked }),
    }
  })
  const draft: InteractionsDraft = { version: 1, ...(variables ? { variables } : {}), interactions, travelLocks }
  // An actor reference must bind here, never to an identically named external/public field.
  for (const use of interactionStateUses(draft)) {
    const declaration = declarations.get(use.key)
    if (use.scope === 'character' || declaration?.owner === 'character')
      requireVariableValue(
        use.scope === 'character' && declaration?.owner === 'character' ? declaration : undefined,
        use.value,
        use.path + ' › ' + stateId({ scope: use.scope, key: use.key }),
      )
  }
  return draft
}
export function compileInteractionsScript(
  input: InteractionsDraft,
  bindings: Bindings = { playerId: 'character:player', characters: [] },
) {
  const draft = parseInteractionsDraft(input)
  const stateReferences =
    bindings.stateReferences === undefined ? [] : parseStateReferences(interactionModuleId, bindings.stateReferences)
  return renderInteractionSource(draft, {
    playerId: text(bindings.playerId),
    characters: bindings.characters.map(id => text(id)),
    stateReferences,
  })
}
function generatedPlan(source: string) {
  return readInteractionSource(source, compileInteractionsScript)
}
export function isGeneratedGameplayScript(source: string) {
  return !!generatedPlan(source)
}
/** Inspect only the exact script bytes the caller selected. Used by the locked flow scanner too. */
export function inspectInteractionSource(
  declaration: { entry?: string; config?: unknown; responders?: unknown } | undefined,
  source: string | null,
) {
  const generated = source === null ? undefined : generatedPlan(source)
  const custom =
    declaration &&
    (declaration.entry !== gameplayFile ||
      Object.keys(declaration.config ?? {}).length ||
      !generated ||
      !isDeepStrictEqual(declaration.responders ?? {}, responders(generated.draft)))
  const mode = custom || (source !== null && !generated) ? ('handwritten' as const) : ('managed' as const)
  return { mode, generated }
}
export function publishedInteractionSource(root: string) {
  const declaration = manifest(root).scripts?.gameplay
  const file = packPath(root, gameplayFile)
  const source = existsSync(file) ? readFileSync(file, 'utf8') : null
  return { ...inspectInteractionSource(declaration, source), source, declared: !!declaration }
}
export function interactionSource(root: string) {
  const { mode, source, generated, declared } = publishedInteractionSource(root)
  const path = packPath(root, interactionsFile)
  const explicit = existsSync(path)
  const draft = explicit
    ? parseInteractionsDraft(JSON.parse(readFileSync(path, 'utf8')))
    : mode === 'managed'
      ? generated?.draft
      : undefined
  // A signed asset can be opened even when the manifest has no gameplay entry.
  // Only a declaration or a saved draft should claim state and enroll an operation.
  return { mode, source, draft, generated, activeDraft: declared || explicit ? draft : undefined }
}

export function assertDistinctStateOwners(draft: InteractionsDraft, world: { has(key: string): boolean }) {
  for (const { key } of draft.variables ?? [])
    if (world.has(key))
      throw new TypeError('公共变量定义重复：world.' + key + '（世界规则、日常交互）。请保留一处定义。')
}

export function interactionStatePlan(
  root: string,
  draft: InteractionsDraft,
  definitions: readonly WorldVariable[],
  check = worldValues(root, definitions),
) {
  // Explicit v1 declarations still belong to their gameplay module. A reference to a rule
  // never copies its initializer into this module, even when it is also an effect target.
  const variables = new Map(draft.variables?.map(v => [v.key, v]))
  const world = new Map(definitions.map(v => [v.key, v]))
  const imports = new Map<string, StateReference>()
  assertDistinctStateOwners(draft, world)
  const owned = draft.variables ?? []
  const checkOwn = worldValues(root, owned)
  checkInitialValues(owned, checkOwn)
  function variable(key: string, value: Scalar, access: 'read' | 'propose', source: string) {
    const own = variables.get(key)
    if (own) {
      checkOwn(own, value, source + ' › ' + stateId({ scope: own.owner ?? 'world', key }))
      return
    }
    const definition = world.get(key)
    try {
      validateInteractionReference(definition, key, value, access, check)
    } catch (cause) {
      throw new TypeError([source, (cause as Error).message].join(' › '), { cause })
    }
    recordInteractionAccess(imports, key, definition.type, access)
  }

  for (const use of interactionStateUses(draft)) variable(use.key, use.value, use.access, use.id + ' › ' + use.path)
  return { variables, stateReferences: parseStateReferences(interactionModuleId, [...imports.values()]) }
}

export function materializeInteractions(
  root: string,
  target: string,
  raw: { scripts?: unknown },
  assets: Set<string>,
  project: EditorProject,
  check: WorldValueCheck,
  override?: InteractionsDraft,
) {
  const current = interactionSource(root)
  const draft = override ?? current.activeDraft
  if (!draft) return { owned: new Set<string>(), stateReferences: undefined }
  if (current.mode === 'handwritten')
    throw new TypeError('日常交互存在手写脚本或手改配置，已保留原件，请先处理草稿冲突')
  const playerId = project.playerId
  if (typeof playerId !== 'string' || !playerId) throw new TypeError('日常交互需要玩家槽')
  const characters = project.characters.map(c => c.id)
  function requireRef(kind: 'locations' | 'items' | 'characters', id: string) {
    if (!project[kind].some(r => r.id === id)) throw new TypeError('交互引用不存在：' + id)
  }
  function validate(c: ChoiceCondition) {
    for (const p of conditionLeaves(c)) {
      if (p.kind === 'location') requireRef('locations', p.ref)
      if (p.kind === 'held') requireRef('items', p.ref)
      if (p.kind === 'present') requireRef('characters', p.ref)
    }
  }
  for (const a of draft.interactions) {
    validate(a.when)
    for (const e of a.effects) if (e.kind === 'transfer-item') requireRef('items', e.entityId)
  }
  for (const l of draft.travelLocks) {
    validate(l.condition)
    requireRef('locations', l.toLocationId)
    if (l.fromLocationId) requireRef('locations', l.fromLocationId)
  }
  const { variables, stateReferences } = interactionStatePlan(root, draft, project.rules.variables, check)
  const output = compileInteractionsScript(
    { ...draft, variables: [...variables.values()] },
    { playerId, characters, stateReferences },
  )
  const result = { owned: new Set(variables.keys()), stateReferences }
  if (raw.scripts && assets.has(gameplayFile) && current.source?.replaceAll('\r\n', '\n') === output) return result
  writeAtomic(target, gameplayFile, output)
  raw.scripts = { gameplay: { entry: gameplayFile, responders: responders(draft) } }
  assets.add(gameplayFile)
  // Reserve draft-owned keys too, so generated activity status never shadows gameplay state.
  return result
}
