import type { WorldPackComposition } from '@perspectra/world-pack'
import type { OperationAvailability } from '@perspectra/sdk'

export type OperationGrants = NonNullable<WorldPackComposition['operationGrants']>
type Rule = NonNullable<OperationGrants['default']>
type Grants = { allow: Set<string>; deny: Set<string> }
const empty = (): Grants => ({ allow: new Set(), deny: new Set() })

/** Contributions are facts for one actor, never model/UI identities or a replacement for admission.
 * A future equipment/learning projection can supply another contribution from the same committed prefix. */
export interface GrantContribution {
  readonly allow?: ReadonlySet<string>
  readonly deny?: ReadonlySet<string>
}

export class OperationGrantResolver {
  readonly #defaults = empty()
  readonly #actors = new Map<string, Grants>()
  readonly #references = new Set<string>()

  constructor(source: OperationGrants = {}) {
    const add = (rule: Rule, actor?: string) => {
      const result = actor === undefined ? this.#defaults : (this.#actors.get(actor) ?? empty())
      if (actor !== undefined) this.#actors.set(actor, result)
      for (const field of ['allow', 'deny'] as const)
        for (const id of rule[field] ?? []) {
          result[field].add(id)
          this.#references.add(id)
        }
    }
    if (source.default) add(source.default)
    for (const group of Object.values(source.groups ?? {})) {
      // A group can be empty at authoring time. Its operation references still have to exist.
      if (!group.members.length)
        for (const key of ['allow', 'deny'] as const) for (const id of group[key] ?? []) this.#references.add(id)
      for (const actor of group.members) add(group, actor)
    }
    for (const [id, rule] of Object.entries(source.characters ?? {})) add(rule, id)
  }

  validate(known: (id: string) => boolean) {
    for (const id of this.#references) if (!known(id)) throw new TypeError('GAMEPLAY_GRANT_OPERATION_MISSING: ' + id)
  }

  #has(actor: string, id: string, key: 'allow' | 'deny', extra?: readonly GrantContribution[]) {
    return (
      this.#defaults[key].has(id) ||
      this.#actors.get(actor)?.[key].has(id) === true ||
      extra?.some(source => source[key]?.has(id)) === true
    )
  }
  #permitted(actor: string, id: string, access: OperationAvailability['access'], extra?: readonly GrantContribution[]) {
    return access !== 'assigned' || this.#has(actor, id, 'allow', extra)
  }
  /** Explicit vetoes win regardless of contribution order. Activity membership and target rules run separately. */
  allows(actor: string, id: string, access: OperationAvailability['access'], extra?: readonly GrantContribution[]) {
    return !this.#has(actor, id, 'deny', extra) && this.#permitted(actor, id, access, extra)
  }
  /** A projection of the current document, including unresolved grant references. */
  explain(actor: string, id: string, access: OperationAvailability['access'] | undefined) {
    return {
      allowed: this.#permitted(actor, id, access ?? 'assigned'),
      denied: this.#has(actor, id, 'deny'),
      granted: access !== undefined && this.allows(actor, id, access),
    }
  }
}
