export { kindLabels, sourceLabels, capabilityDestinations } from './capability-labels.ts'
import {
  acceptsVariableValue,
  conditionLeaves,
  conditionCatalog,
  rulingTargets,
  variableCandidates,
} from '@perspectra/world-pack/editor-fields'
import type { EditorProject } from './project.ts'
import type { EditorGraph, EditorGraphV2, StagePort } from './activity-graph.ts'
import type { VariableUse } from '@perspectra/world-pack/editor-fields'
import type { ChoiceRuling } from './adjudication.ts'

// Shared with the browser. Keep Node-only graph parsing and compilation out of this entry.
interface ReferenceOwner extends StagePort {
  autoStart?: boolean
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
      for (const [i, leaf] of conditionLeaves(choice.condition).entries()) {
        if (leaf.kind === 'always') continue
        const group = 'conditions' in choice.condition
        const field = (choice.autoStart ? 'autoStart' : 'condition') + (group ? '/' + i : '')
        const label = (choice.autoStart ? '自动开始条件' : '出现条件') + (group ? ' ' + (i + 1) : '')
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
  conditionGroups,
  conditionChoices,
  conditionValueKey,
  assignmentDefinitions,
  interactionEffects,
  audiences,
  destinations,
  rulings,
} from './flow-definitions.ts'
