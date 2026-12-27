import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  acceptsVariableValue,
  conditionLeaves,
  parseWorldVariable,
  variableKey,
  type ChoiceCondition,
  type Scalar,
  type WorldVariableDefinition,
} from '@perspectra/world-pack/editor-fields'
import { allowsCondition, interactionEffects, definitionOf, audiences, destinations } from './flow-definitions.ts'
import { graphReferences, readCondition } from './activity-graph.ts'
import { manifest, packPath, type EditorProject } from './project.ts'
import { worldRecords } from './world-records.ts'
import { writeAtomic } from './source-files.ts'
import { tableReferences } from './encounter-tables.ts'
import { ruleSources } from './rule-source.ts'

export const interactionsFile = 'creator-interactions.json'
export const gameplayFile = 'scripts/gameplay.cjs'
const header = '// Perspectra generated gameplay v1\nconst plan = '
type Effect =
  | { kind: 'set-world-var'; ref: string; value: Scalar }
  | { kind: 'emit-observation'; audience: 'self' | 'scene'; text: string }
  | { kind: 'transfer-item'; entityId: string; to: 'self' | 'target' | 'ground' }
interface Interaction {
  id: string
  label: string
  group?: string
  targetKind: 'self' | 'scene-character'
  allowNpc: boolean
  npcHint?: string
  when: ChoiceCondition
  effects: Effect[]
  responders: 'scene' | 'none' | string[]
}
interface TravelLock {
  id: string
  fromLocationId?: string
  toLocationId: string
  condition: ChoiceCondition
  rejectMessage: string
  showBlocked?: boolean
}
export interface InteractionsDraft {
  version: 1
  variables?: WorldVariableDefinition[]
  interactions: Interaction[]
  travelLocks: TravelLock[]
}
function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k)))
    throw new TypeError('交互草稿含无效字段')
  return value as Record<string, unknown>
}
function text(value: unknown, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError('交互文本或引用无效')
  return value
}
function condition(value: unknown, context: 'interaction' | 'travelLock') {
  const c = readCondition(value)
  for (const p of conditionLeaves(c)) {
    if (!allowsCondition(p.kind, context)) throw new TypeError('日常交互无法读取队伍或活动局部变量')
    if (
      p.kind === 'world' &&
      !acceptsVariableValue({ type: typeof p.value as WorldVariableDefinition['type'] }, p.value)
    )
      throw new TypeError('公共变量条件值无效')
  }
  return c
}
function effect(raw: unknown): Effect {
  const declaration = definitionOf(interactionEffects, (raw as { kind?: unknown } | null)?.kind)
  if (!declaration) throw new TypeError('不支持的交互效果')
  const e = fields(raw, ['kind', ...declaration.fields])
  if (e.kind === 'set-world-var') {
    if (
      !['number', 'boolean', 'string'].includes(typeof e.value) ||
      !acceptsVariableValue({ type: typeof e.value as WorldVariableDefinition['type'] }, e.value)
    )
      throw new TypeError('公共变量赋值无效')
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
  const variables = d.variables?.map(raw =>
    parseWorldVariable(fields(raw, ['key', 'label', 'type', 'initial', 'alwaysKnown', 'options'])),
  )
  if (
    variables &&
    (new Set(variables.map(v => v.key)).size !== variables.length || variables.some(v => v.alwaysKnown === false))
  )
    throw new TypeError('日常交互只支持唯一且公开的变量')
  const interactions = d.interactions.map((raw): Interaction => {
    const a = fields(raw, [
      'id',
      'label',
      'group',
      'targetKind',
      'allowNpc',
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
      const key = e.kind === 'transfer-item' ? 'item/' + e.entityId : 'world/' + e.ref
      if (writes.has(key)) throw new TypeError('同一交互不能重复写入：' + key)
      writes.add(key)
    }
    return {
      id: id(a.id, true),
      label: text(a.label, 80),
      ...(a.group === undefined ? {} : { group: text(a.group, 80) }),
      targetKind: a.targetKind,
      allowNpc: a.allowNpc,
      ...(a.npcHint === undefined ? {} : { npcHint: text(a.npcHint, 2000) }),
      when: condition(a.when, 'interaction'),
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
      condition: condition(l.condition, 'travelLock'),
      rejectMessage: text(l.rejectMessage, 2000),
      ...(l.showBlocked === undefined ? {} : { showBlocked: l.showBlocked }),
    }
  })
  return { version: 1, ...(variables ? { variables } : {}), interactions, travelLocks }
}
interface Bindings {
  playerId: string
  characters: string[]
}
export function compileInteractionsScript(
  input: InteractionsDraft,
  bindings: Bindings = { playerId: 'character:player', characters: [] },
) {
  const draft = parseInteractionsDraft(input)
  const plan = { draft, playerId: text(bindings.playerId), characters: bindings.characters.map(id => text(id)) }
  const body = header + JSON.stringify(plan) + '\n' + gameplayCode
  const source = body + '// sha256 ' + createHash('sha256').update(body).digest('hex') + '\n'
  if (Buffer.byteLength(source) > 1024 * 1024) throw new TypeError('玩法脚本超过 1 MiB')
  return source
}
function generatedPlan(source: string) {
  const normalized = source.replaceAll('\r\n', '\n')
  if (!normalized.startsWith(header)) return
  try {
    const plan = JSON.parse(normalized.slice(header.length).split('\n', 1)[0]!)
    if (compileInteractionsScript(plan.draft, plan) === normalized)
      return plan as Bindings & { draft: InteractionsDraft }
  } catch {
    /* A damaged or changed signature is author-owned. */
  }
}
export function isGeneratedGameplayScript(source: string) {
  return !!generatedPlan(source)
}
export function responders(draft: InteractionsDraft) {
  return Object.fromEntries(
    draft.interactions
      .filter(a => a.responders !== 'scene')
      .map(a => [a.id, Array.isArray(a.responders) ? a.responders : []]),
  )
}
export function interactionSource(root: string) {
  const declaration = manifest(root).scripts?.gameplay
  const file = packPath(root, gameplayFile)
  const source = existsSync(file) ? readFileSync(file, 'utf8') : null
  const generated = source === null ? undefined : generatedPlan(source)
  const custom =
    declaration &&
    (declaration.entry !== gameplayFile ||
      Object.keys(declaration.config ?? {}).length ||
      !generated ||
      !isDeepStrictEqual(declaration.responders ?? {}, responders(generated.draft)))
  const mode = custom || (source !== null && !generated) ? ('handwritten' as const) : ('managed' as const)
  const path = packPath(root, interactionsFile)
  const draft = existsSync(path)
    ? parseInteractionsDraft(JSON.parse(readFileSync(path, 'utf8')))
    : mode === 'managed'
      ? generated?.draft
      : undefined
  return { mode, source, draft, generated }
}

export function materializeInteractions(
  root: string,
  target: string,
  raw: { scripts?: unknown },
  assets: Set<string>,
  project: EditorProject,
  override?: InteractionsDraft,
) {
  const current = interactionSource(root)
  const draft = override ?? current.draft
  if (!draft) return new Set<string>()
  if (current.mode === 'handwritten')
    throw new TypeError('日常交互存在手写脚本或手改配置，已保留原件，请先处理草稿冲突')
  const { records } = worldRecords(root)
  const playerId = records.find(r => r.kind === 'slot')?.values.characterId
  if (typeof playerId !== 'string' || !playerId) throw new TypeError('日常交互需要玩家槽')
  const characters = project.characters.map(c => c.id)
  function requireRef(kind: 'locations' | 'items' | 'characters', id: string) {
    if (!project[kind].some(r => r.id === id)) throw new TypeError('交互引用不存在：' + id)
  }
  const variables = new Map(draft.variables?.map(v => [v.key, v]))
  const claimed = new Set<string>()
  function variable(key: string, value: Scalar) {
    const def = project.rules.variables.find(v => v.key === key)
    if (def) {
      if (!def.editable || !def.readable || !def.writable) throw new TypeError('交互不能接管手写或隐藏状态：' + key)
      const managed = parseWorldVariable(def)
      if (variables.has(key) && !isDeepStrictEqual(variables.get(key), managed))
        throw new TypeError('公共变量定义冲突：' + key)
      variables.set(key, managed)
      claimed.add(key)
    }
    const v = variables.get(key)
    if (!v || !acceptsVariableValue(v, value)) throw new TypeError('未声明的交互公共变量或值类型无效：' + key)
  }
  function validate(c: ChoiceCondition) {
    for (const p of conditionLeaves(c)) {
      if (p.kind === 'world') variable(p.ref, p.value)
      if (p.kind === 'location') requireRef('locations', p.ref)
      if (p.kind === 'held') requireRef('items', p.ref)
      if (p.kind === 'present') requireRef('characters', p.ref)
    }
  }
  for (const a of draft.interactions) {
    validate(a.when)
    for (const e of a.effects) {
      if (e.kind === 'set-world-var') variable(e.ref, e.value)
      if (e.kind === 'transfer-item') requireRef('items', e.entityId)
    }
  }
  for (const l of draft.travelLocks) {
    validate(l.condition)
    requireRef('locations', l.toLocationId)
    if (l.fromLocationId) requireRef('locations', l.fromLocationId)
  }
  const grants = claimed.size ? ruleSources(root).eventBook.grants : undefined
  for (const key of variables.keys()) {
    if (!claimed.has(key) && project.rules.variables.some(v => v.key === key))
      throw new TypeError('公共变量定义重复：' + key)
    if (
      grants?.some(g => g.effect?.key === key) ||
      tableReferences(root, 'world', key).length ||
      project.rules.events.some(
        e => e.set.key === key || e.when?.crossesPackTime.dayKey === key || e.when?.crossesPackTime.slotKey === key,
      ) ||
      project.graphs.some(g =>
        graphReferences(g).some(c =>
          [...conditionLeaves(c.condition), c.effect, c.ruling?.target].some(p => p?.kind === 'world' && p.ref === key),
        ),
      )
    )
      throw new TypeError('活动、候选表或事件已使用该变量，无法交由独立玩法模块管理：' + key)
  }
  const output = compileInteractionsScript({ ...draft, variables: [...variables.values()] }, { playerId, characters })
  writeAtomic(target, gameplayFile, output)
  raw.scripts = { gameplay: { entry: gameplayFile, responders: responders(draft) } }
  assets.add(gameplayFile)
  // Reserve draft-owned keys too, so generated activity status never shadows gameplay state.
  return new Set(variables.keys())
}

// offer receives no physical view. Restrictions filter fixed targets and inventory against the
// authorized prefix, then resolve checks them again before proposing any changes.
const gameplayCode = `const {interactions,travelLocks,variables=[]}=plan.draft
const empty=()=>({type:'object',properties:{},additionalProperties:false})
function matches(c,input){
  const {state,actorId,world}=input
  if(c.kind==='all')return c.conditions.every(p=>matches(p,input))
  if(c.kind==='any')return c.conditions.some(p=>matches(p,input))
  if(c.kind==='always')return true
  if(c.kind==='world')return Object.hasOwn(state,c.ref) && state[c.ref]===c.value
  if(c.kind==='location')return typeof world.locationId==='string' && (world.locationId===c.ref)!==!!c.negate
  if(c.kind==='alone')return world.characterIds.every(id=>id===actorId)
  if(c.kind==='present')return (c.ref===actorId||world.characterIds.includes(c.ref))!==!!c.negate
  return world.items.current.some(i=>i.entityId===c.ref && i.holderId===actorId)
}
function blocked(a,input){
  const {actorId,parameters,world}=input
  if((!a.allowNpc && actorId!==plan.playerId) || !matches(a.when,input) ||
     (a.targetKind==='scene-character' && (parameters.recipientId===actorId || !world.characterIds.includes(parameters.recipientId))))
    return {code:'INTERACTION_UNAVAILABLE',message:'当前无法进行这项交互。'}
  for(const e of a.effects)if(e.kind==='transfer-item'){
    const item=world.items.current.find(i=>i.entityId===e.entityId)
    if(!item || (e.to==='self' ? item.holderId!==null || item.locationId!==world.locationId : item.holderId!==actorId))
      return {code:'ITEM_UNAVAILABLE',message:'无法转移这件物品。'}
  }
}
function operation(a){
  const self=a.targetKind==='self'
  return {
    id:a.id,argumentSchema:self?empty():{...empty(),properties:{recipientId:{type:'string'}},required:['recipientId']},
    resultSchema:empty(),
    ui:{label:a.label,group:a.group??'日常互动',targetKind:a.targetKind},
    ...(a.allowNpc?{npc:{whenToUse:a.npcHint??a.label,formatResult:()=>a.label}}:{}),
    offer({actorId}){
      if(!a.allowNpc && actorId!==plan.playerId)return []
      return (self?[actorId]:plan.characters.filter(id=>id!==actorId)).map(targetId=>({
        id:a.id,label:a.label,targetId,parameters:self?{}:{recipientId:targetId}
      }))
    },
    resolve(input){
      const rejection=blocked(a,input)
      if(rejection)return {status:'rejected',rejection}
      const {actorId,world,targetId}=input
      const effects=[],changes=[]
      function event(eventType,data){effects.push({kind:'event',event:{eventType,eventVersion:1,data}})}
      for(const e of a.effects){
        if(e.kind==='set-world-var')changes.push({holderId:null,key:e.ref,value:e.value})
        if(e.kind==='emit-observation'){
          const audience=e.audience==='scene'?new Set([actorId,...world.characterIds]):[actorId]
          for(const observerId of audience)event('observation.upsert',{value:{observerId,content:{resultDescription:e.text}}})
        }
        if(e.kind==='transfer-item'){
          const item=world.items.current.find(i=>i.entityId===e.entityId)
          event('entity.transferred',{entityId:e.entityId,characterId:actorId,interactionId:a.id,
            fromHolderId:item.holderId,fromLocationId:item.locationId,
            toHolderId:e.to==='ground'?null:e.to==='self'?actorId:targetId,
            toLocationId:e.to==='ground'?world.locationId:null})
        }
      }
      if(changes.length)effects.push({kind:'status',changes,reveals:[]})
      return {status:'accepted',outcome:{},effects}
    }
  }
}
module.exports={
  id:'pack-interactions',version:'1',dataVersion:1,requiredServices:[],configSchema:empty(),
  states:variables.map(v=>({key:v.key,label:v.label,type:v.type,owner:'public',alwaysKnown:true,
    ...(v.options?{schema:{type:'string',enum:v.options}}:{})})),
  initializeState({characterIds}){
    return {public:Object.fromEntries(variables.map(v=>[v.key,v.initial])),characters:Object.fromEntries(characterIds.map(id=>[id,{}]))}
  },
  operations:interactions.map(operation),
  restrictions:[
    ...interactions.map((a,i)=>({id:'daily:condition-'+i,operations:[a.id],check:input=>blocked(a,input)})),
    ...travelLocks.map(l=>({
      id:l.id,operations:['move'],showBlocked:l.showBlocked??true,
      check(input){
        if(input.parameters.locationId!==l.toLocationId || (l.fromLocationId && input.world.locationId!==l.fromLocationId))return
        if(!matches(l.condition,input))return {code:'TRAVEL_LOCKED',message:l.rejectMessage}
      }
    }))
  ]
}
`
