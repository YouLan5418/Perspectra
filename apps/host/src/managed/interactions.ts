import { createHash } from 'node:crypto'
import type { OperationAvailability, OperationToolProjection } from '@perspectra/sdk'
import type { StateReference } from '@perspectra/sdk/contracts'
import type { ChoiceCondition, Scalar, WorldVariableDefinition } from '@perspectra/world-pack/editor-fields'

/** Managed interactions may also own one private value per actor. Omission retains v1 public scope. */
export type InteractionVariable = WorldVariableDefinition & { owner?: 'character' }

// The editor and saved-data reader must agree on the exact bytes of a generated v1 module.
export const interactionModuleId = 'pack-interactions'
export const gameplayFile = 'scripts/gameplay.cjs'
const header = '// Perspectra generated gameplay v1\nconst plan = '
export type Effect =
  | { kind: 'set-world-var' | 'set-character-var'; ref: string; value: Scalar }
  | { kind: 'emit-observation'; audience: 'self' | 'scene'; text: string }
  | { kind: 'transfer-item'; entityId: string; to: 'self' | 'target' | 'ground' }
export interface Interaction {
  id: string
  label: string
  group?: string
  targetKind: 'self' | 'scene-character'
  allowNpc: boolean
  availability?: OperationAvailability
  tool?: OperationToolProjection
  npcHint?: string
  when: ChoiceCondition
  effects: Effect[]
  responders: 'scene' | 'none' | string[]
}
export interface TravelLock {
  id: string
  fromLocationId?: string
  toLocationId: string
  condition: ChoiceCondition
  rejectMessage: string
  showBlocked?: boolean
}
export interface InteractionsDraft {
  version: 1
  variables?: InteractionVariable[]
  interactions: Interaction[]
  travelLocks: TravelLock[]
}

export interface Bindings {
  playerId: string
  characters: string[]
  stateReferences?: readonly StateReference[]
}

export function renderInteractionSource(
  draft: InteractionsDraft,
  { playerId, characters, stateReferences = [] }: Bindings,
) {
  const plan = { draft, playerId, characters, ...(stateReferences.length ? { stateReferences } : {}) }
  // Existing generated v1 files are recognized by exact recompilation, including whitespace.
  const declared = draft.interactions.some(a => a.availability !== undefined || a.tool !== undefined)
  const body =
    header +
    JSON.stringify(plan) +
    '\n' +
    gameplayCode(declared, stateReferences.length > 0, !!draft.variables?.some(v => v.owner === 'character'))
  const source = body + '// sha256 ' + createHash('sha256').update(body).digest('hex') + '\n'
  if (Buffer.byteLength(source) > 1024 * 1024) throw new TypeError('玩法脚本超过 1 MiB')
  return source
}

export function readInteractionSource(
  source: string,
  render: typeof renderInteractionSource = renderInteractionSource,
) {
  const normalized = source.replaceAll('\r\n', '\n')
  if (!normalized.startsWith(header)) return
  try {
    const plan = JSON.parse(normalized.slice(header.length).split('\n', 1)[0]!)
    if (render(plan.draft, plan) === normalized) return plan as Bindings & { draft: InteractionsDraft }
  } catch {
    /* A damaged or changed signature is author-owned. */
  }
}

export function responders(draft: InteractionsDraft) {
  return Object.fromEntries(
    draft.interactions
      .filter(a => a.responders !== 'scene')
      .map(a => [a.id, Array.isArray(a.responders) ? a.responders : []]),
  )
}

// offer receives no physical view. Restrictions filter fixed targets and inventory against the
// authorized prefix, then resolve checks them again before proposing any changes.
const operationDeclarations = `    ...(a.availability?{availability:a.availability}:{}),
    ...(a.tool?{tool:a.tool}:{}),
`
const scopedInitializers = `    const initial=personal=>Object.fromEntries(variables.filter(v=>(v.owner==='character')===personal).map(v=>[v.key,v.initial]))
    return {public:initial(false),characters:Object.fromEntries(characterIds.map(id=>[id,initial(true)]))}`
const personalWrite = `        if(e.kind==='set-character-var')changes.push({holderId:actorId,key:e.ref,value:e.value})
`
const gameplayCode = (
  declared: boolean,
  linked: boolean,
  personal: boolean,
) => `const {interactions,travelLocks,variables=[]}=plan.draft
const empty=()=>({type:'object',properties:{},additionalProperties:false})
function matches(c,input){
  const {state,actorId,world}=input
  if(c.kind==='all')return c.conditions.every(p=>matches(p,input))
  if(c.kind==='any')return c.conditions.some(p=>matches(p,input))
  if(c.kind==='always')return true
  if(c.kind==='world'${personal ? "||c.kind==='character'" : ''})return Object.hasOwn(state,c.ref) && state[c.ref]===c.value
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
${declared ? operationDeclarations : ''}    ui:{label:a.label,group:a.group??'日常互动',targetKind:a.targetKind},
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
${personal ? personalWrite : ''}        if(e.kind==='emit-observation'){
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
  id:'${interactionModuleId}',version:'1',dataVersion:1,requiredServices:[],configSchema:empty(),
${linked ? '  stateReferences:plan.stateReferences,\n' : ''}  states:variables.map(v=>({key:v.key,label:v.label,type:v.type,${personal ? "owner:v.owner??'public',alwaysKnown:v.owner!=='character'" : "owner:'public',alwaysKnown:true"},
    ...(v.options?{schema:{type:'string',enum:v.options}}:{})})),
  initializeState({characterIds}){
${personal ? scopedInitializers : '    return {public:Object.fromEntries(variables.map(v=>[v.key,v.initial])),characters:Object.fromEntries(characterIds.map(id=>[id,{}]))}'}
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
