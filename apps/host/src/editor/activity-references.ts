export {
  operationAccess,
  toolPresentations,
  toolNamePattern,
  ordinary as defaultOperationAccess,
} from '../gameplay/operation-options.ts'
export { OperationGrantResolver } from '../gameplay/operation-grants.ts'
export { kindLabels, sourceLabels, capabilityDestinations } from './capability-labels.ts'
import {
  acceptsVariableValue,
  conditionCatalog,
  rulingTargets,
  variableCandidates,
} from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from './project.ts'
import type { EditorGraph, EditorGraphV2, StagePort } from './activity-graph.ts'
import type { VariableUse } from '@perspectra/world-pack/editor-fields'
import { conditionReferences } from '../managed/state-uses.ts'
import type { ChoiceRuling } from './adjudication.ts'

// Shared with the browser. Keep Node-only graph parsing and compilation out of this entry.
interface ReferenceOwner extends StagePort {
  autoStart?: boolean
  canStart?: boolean
  nextActivity?: string
  ruling?: ChoiceRuling
  effect?: VariableUse
  effectIndex?: number
}
export function graphReferences(graph: EditorGraph | EditorGraphV2): ReferenceOwner[] {
  if (!('graphVersion' in graph)) return graph.choices
  const owners = graph.nodes.flatMap<ReferenceOwner>(n => {
    const base = { id: n.id, label: n.title, condition: { kind: 'always' } as const }
    if (n.kind === 'stage') return n.ports
    if (n.kind === 'ruling') return [{ ...base, ruling: n.ruling }]
    if (n.kind === 'end') return n.nextActivity ? [{ ...base, nextActivity: n.nextActivity }] : []
    return (n.effects ?? []).map((effect, effectIndex) => ({ ...base, effect, effectIndex }))
  })
  if (graph.canStart) owners.push({ id: graph.entryStageId, label: '入口', canStart: true, condition: graph.canStart })
  if (graph.autoStart)
    owners.push({ id: graph.entryStageId, label: '入口', autoStart: true, condition: graph.autoStart.condition })
  return owners
}
export function handoffTargets(
  project: EditorProject,
  key: string,
  graphs: (EditorGraph | EditorGraphV2)[] = project.graphs,
) {
  return graphs.filter(
    (g): g is EditorGraphV2 =>
      'graphVersion' in g && g.graphVersion === 2 && g.key !== key && !project.scripts.includes(g.key),
  )
}
export function effectField(owner: ReferenceOwner) {
  return owner.effectIndex === undefined ? 'effect' : 'effects/' + owner.effectIndex
}

export interface ActivityReference {
  activity: string
  choice: string
  source: string
  field: string
  fieldLabel: string
  kind: 'present' | 'location' | 'held' | 'world' | 'local' | 'script' | 'activity'
  id: string
  scope: string
  target: string
  valid: boolean
}

/** Addresses identify the owner of a local variable and the exact member of a compound condition. */
export function activityReferences(project: EditorProject, graphs: (EditorGraph | EditorGraphV2)[] = project.graphs) {
  const result: ActivityReference[] = []
  for (const graph of graphs) {
    if ('graphVersion' in graph && graph.graphVersion === 2) result.push(...outcomeReferences(project, graph))
    const locals = graph.variables ?? []
    const readers = variableCandidates(project.rules.variables, locals, graph.key, 'condition')
    const writers = variableCandidates(project.rules.variables, locals, graph.key, 'effect')
    const targets = rulingTargets(project.rules.variables, locals, graph.key)
    for (const choice of graphReferences(graph)) {
      function add(
        field: string,
        fieldLabel: string,
        kind: ActivityReference['kind'],
        id: string,
        label?: string,
        valid = !!label,
      ) {
        result.push({
          activity: graph.key,
          choice: choice.id,
          source: graph.title + ' › ' + choice.label,
          field,
          fieldLabel,
          kind,
          id,
          scope: kind === 'local' ? graph.key : '',
          target: label ?? id,
          valid,
        })
      }
      if (choice.nextActivity) {
        const target = handoffTargets(project, graph.key, graphs).find(g => g.key === choice.nextActivity)
        add('nextActivity', '结束后接力到活动', 'activity', choice.nextActivity, target?.title)
      }
      for (const { use: leaf, field, label } of conditionReferences(
        choice.condition,
        choice.autoStart,
        choice.canStart,
      )) {
        if (leaf.kind === 'always') continue
        if (leaf.kind === 'character') throw new TypeError('活动条件不能直接读取操作者个人状态，请绑定对应交互')
        if (leaf.kind === 'present' || leaf.kind === 'held' || leaf.kind === 'location' || leaf.kind === 'party') {
          const records = project[conditionCatalog[leaf.kind]]
          add(
            field,
            label,
            leaf.kind === 'party' ? 'present' : leaf.kind,
            leaf.ref,
            records.find(r => r.id === leaf.ref)?.name,
          )
        } else if ('value' in leaf) {
          const def = readers.find(v => v.kind === leaf.kind && v.key === leaf.ref)
          add(field, label, leaf.kind, leaf.ref, def?.label, !!def && acceptsVariableValue(def, leaf.value))
        }
      }
      if (choice.effect) {
        const e = choice.effect
        const def = writers.find(v => v.kind === e.kind && v.key === e.ref)
        add(effectField(choice), '结果赋值', e.kind, e.ref, def?.label, !!def && acceptsVariableValue(def, e.value))
      }
      if (choice.ruling) {
        const r = choice.ruling
        const def = targets.find(v => v.kind === r.target.kind && v.key === r.target.ref)
        const script =
          r.kind === 'script' ? project.adjudications.find(s => s.key === r.script)?.declaration : undefined
        add(
          'ruling',
          '裁定变量',
          r.target.kind,
          r.target.ref,
          def?.label,
          !!def && (r.kind === 'cost' ? def.type === 'number' : !script || script.type === def.type),
        )
        if (r.kind === 'script') {
          const valid =
            !!script &&
            script.parameters.length === Object.keys(r.parameters).length &&
            script.parameters.every(v => acceptsVariableValue(v, r.parameters[v.key]))
          add('script', '裁定脚本', 'script', r.script, script?.title, valid)
        }
      }
    }
  }
  return result
}

// Browser-safe flow controls share declarations with the authoring catalog and compiler.
export {
  nodeDefinitions,
  flowOutputs,
  boundContinuations,
  quietSegments,
  conditionGroups,
  conditionChoices,
  conditionValueKey,
  assignmentDefinitions,
  interactionEffects,
  audiences,
  flowAudiences,
  isOutcomeField,
  destinations,
  rulings,
} from './flow-definitions.ts'

/** Ownership, information delivery and physical results are distinct from eligibility and conditional reads. */
export function outcomeReferences(project: EditorProject, graph: EditorGraphV2) {
  const result: ActivityReference[] = []
  const members = new Set([project.playerId, ...(graph.npcIds ?? [])])
  let choice = graph.entryStageId,
    title = '参与者'
  function add(
    field: string,
    fieldLabel: string,
    kind: ActivityReference['kind'],
    id: string,
    target: string | undefined,
    allowed = true,
  ) {
    result.push({
      activity: graph.key,
      choice,
      source: graph.title + ' › ' + title,
      field,
      fieldLabel,
      kind,
      id,
      scope: kind === 'local' ? graph.key : '',
      target: target ?? id,
      valid: target !== undefined && allowed,
    })
  }
  function person(field: string, label: string, id: string, allowed = true) {
    add(field, label, 'present', id, project.characters.find(r => r.id === id)?.name, allowed)
  }
  function place(field: string, label: string, id: string) {
    add(field, label, 'location', id, project.locations.find(r => r.id === id)?.name)
  }
  graph.npcIds?.forEach((id, i) =>
    person('npcIds/' + i, '固定参与者', id, !!project.playerId && id !== project.playerId),
  )
  graph.privateInitial?.forEach((initial, i) => {
    const path = 'privateInitial/' + i + '/'
    person(path + 'characterId', '个人初值的参与者', initial.characterId, members.has(initial.characterId))
    const v = graph.variables?.find(v => v.scope === 'private' && v.key === initial.key)
    add(path + 'key', '个人初值', 'local', initial.key, v?.label, !!v && acceptsVariableValue(v, initial.value))
  })
  for (const n of graph.nodes) {
    if (n.kind !== 'effect' && n.kind !== 'auto') continue
    choice = n.id
    title = n.title
    n.reveals?.forEach((r, i) => {
      person('reveals/' + i + '/observerId', '状态告知对象', r.observerId)
      add(
        'reveals/' + i + '/key',
        '告知状态',
        'world',
        r.key,
        project.rules.variables.find(v => v.key === r.key)?.label,
      )
    })
    n.moves?.forEach((r, i) => {
      person('moves/' + i + '/characterId', '移动的参与者', r.characterId, members.has(r.characterId))
      place('moves/' + i + '/locationId', '移动目的地', r.locationId)
    })
    n.items?.forEach((r, i) => {
      add(
        'items/' + i + '/entityId',
        '变化物品',
        'held',
        r.entityId,
        project.items.find(item => item.id === r.entityId)?.name,
      )
      if (!r.to) return
      if ('holderId' in r.to) person('items/' + i + '/holderId', '物品接收者', r.to.holderId)
      else place('items/' + i + '/locationId', '物品去向', r.to.locationId)
    })
    n.privateNotes?.forEach((r, i) =>
      person('privateNotes/' + i + '/characterId', '个人记录的参与者', r.characterId, members.has(r.characterId)),
    )
  }
  return result
}
