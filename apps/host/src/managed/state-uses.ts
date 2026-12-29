import type { StateReference } from '@perspectra/sdk/contracts'
import { conditionLeaves, type ChoiceCondition, type Scalar } from '@perspectra/world-pack/editor-fields'
import type { InteractionsDraft } from './interactions.ts'

export function conditionReferences(condition: ChoiceCondition, autoStart = false, canStart = false) {
  const field = canStart ? 'canStart' : autoStart ? 'autoStart' : 'condition'
  const label = canStart ? '开始资格' : autoStart ? '自动开始条件' : '出现条件'
  return conditionLeaves(condition).map((use, i) => ({
    use,
    field: 'conditions' in condition ? field + '/' + i : field,
    label: 'conditions' in condition ? label + ' ' + (i + 1) : label,
  }))
}

interface InteractionStateUse {
  section: 'interaction' | 'travelLock'
  id: string
  field: string
  path: string
  access: 'read' | 'propose'
  scope: 'character' | 'world'
  key: string
  value: Scalar
}

/** One structured walk for compilation, catalog dependencies, and change-impact diagnostics. */
export function interactionStateUses(draft: InteractionsDraft) {
  const uses: InteractionStateUse[] = []
  function condition(section: InteractionStateUse['section'], index: number, id: string, when: ChoiceCondition) {
    const root = section === 'interaction' ? 'interactions/' + index + '/when' : 'travelLocks/' + index + '/condition'
    for (const { use, field } of conditionReferences(when)) {
      if (use.kind !== 'world' && use.kind !== 'character') continue
      const suffix = field.slice('condition'.length).replace('/', '/conditions/')
      uses.push({
        section,
        id,
        field: section === 'interaction' ? field.replace('condition', 'when') : field,
        path: root + suffix + '/ref',
        access: 'read',
        scope: use.kind,
        key: use.ref,
        value: use.value,
      })
    }
  }
  for (const [i, action] of draft.interactions.entries()) {
    condition('interaction', i, action.id, action.when)
    for (const [j, e] of action.effects.entries()) {
      if (e.kind !== 'set-world-var' && e.kind !== 'set-character-var') continue
      uses.push({
        section: 'interaction',
        id: action.id,
        field: 'effects/' + j,
        path: 'interactions/' + i + '/effects/' + j + '/ref',
        access: 'propose',
        scope: e.kind === 'set-character-var' ? 'character' : 'world',
        key: e.ref,
        value: e.value,
      })
    }
  }
  for (const [i, lock] of draft.travelLocks.entries()) condition('travelLock', i, lock.id, lock.condition)
  return uses
}

/** Encounter order determines v1 declaration order. Public references are sorted separately. */
export function recordInteractionAccess(
  imports: Map<string, StateReference>,
  key: string,
  type: StateReference['type'],
  access: 'read' | 'propose',
) {
  const previous = imports.get(key)
  imports.set(key, {
    scope: 'world',
    key,
    version: 1,
    type,
    access: !previous || previous.access === access ? access : 'read-write',
  })
}
