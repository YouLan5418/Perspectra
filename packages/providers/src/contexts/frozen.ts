import { createHash } from 'node:crypto'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { estimateRequestTokens, type ContextSegments } from '../chat/request-inspector.ts'
import { objectValue } from '../chat/value.ts'
import type { ChatMessage } from '../chat/wire.ts'

type Change = { sourceSeq: number; value: WorldJsonObject }
export interface EpochOptions {
  softLimitTokens: number
  read(
    actor: string,
    through: number,
    after: number,
  ): {
    scope: string
    sources: readonly ContextSourceRef[]
    activeHabits: readonly WorldJsonObject[]
    activeSentinels: readonly WorldJsonObject[]
    changes: Change[]
    invalidated: boolean
    valid: (refs: readonly ContextSourceRef[]) => boolean
  }
}
type Epoch = {
  number: number
  scope: string
  contract: string
  through: number
  baseline: number
  sources: readonly ContextSourceRef[]
  profile: WorldJsonObject
  state: WorldJsonObject
  deltas: WorldJsonObject[]
  lastState: string
  rendered: Map<number, WorldJsonObject>
  referenceHash: string
  gameplayHash: string
  rulesHash: string
  targetsHash: string
  targetsAtEnd: boolean
  listRuns: [number, number][]
  priorCount: number
}
const tokens = (value: unknown) => estimateRequestTokens(JSON.stringify(value))
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Remember boundaries only. Re-read every slice from this grant, including edits and
// deletions. Appending to one list leaves the other lists' existing bytes in place.
function appendLists(value: WorldJsonObject[], previous: Epoch['listRuns']) {
  const offsets = value.map(() => 0)
  const runs: Epoch['listRuns'] = []
  const lists: WorldJsonObject[] = []
  function take(index: number, end: number) {
    const list = value[index]
    if (!list || !Array.isArray(list.entries)) return
    const start = offsets[index]!
    const stop = Math.min(end, list.entries.length)
    if (stop <= start && end !== 0) return
    lists.push({ ...list, entries: list.entries.slice(start, stop) })
    runs.push([index, stop])
    offsets[index] = stop
  }
  for (const [index, end] of previous) take(index, end)
  const represented = new Set(runs.map(([index]) => index))
  for (const [index, list] of value.entries()) {
    if (!Array.isArray(list.entries)) continue
    if (!represented.has(index) || list.entries.length > offsets[index]!) take(index, list.entries.length)
  }
  return { lists, runs }
}

function notice(row: WorldJsonObject) {
  const value = objectValue(objectValue(row.content)?.content)?.eventNotice
  return typeof value === 'string' ? value : undefined
}

// Newest two notices get up to 512 code points each, four older ones 128.
// Also cap the serialized collection so escaped content cannot defeat the quota.
function excerpts(history: WorldJsonObject[]) {
  const result: string[] = []
  for (const row of history.toReversed()) {
    const text = notice(row)
    if (!text) continue
    const cap = result.length < 2 ? 512 : 128
    const chars = [...text]
    const excerpt = chars.length <= cap ? text : chars.slice(0, cap - 1).join('') + '…'
    if (tokens([excerpt, ...result]) <= 1600) result.unshift(excerpt)
    if (result.length === 6) break
  }
  return result
}

// pi-ai has already applied protocol-specific wrappers. Replace only the exact current
// user block, never tool results, assistant reasoning, schema literals or preset text.
function contextSlot(payload: Record<string, unknown>, content: string) {
  const messages = (payload.messages ?? payload.input ?? payload.contents) as Record<string, unknown>[]
  for (const message of messages.toReversed()) {
    if (message.role !== 'user') continue
    if (message.content === content)
      return (text: string) => {
        message.content = text
      }
    const blocks = message.content ?? message.parts
    if (Array.isArray(blocks)) {
      const block = blocks.findLast(item => item.text === content)
      if (block)
        return (text: string) => {
          block.text = text
        }
    }
  }
  throw new TypeError('Missing authorized context block')
}

/** Owned by one role provider in one mounted instance. Nothing here is persisted. */
export class FrozenContext {
  #epoch?: Epoch
  constructor(private readonly options: EpochOptions) {
    if (!Number.isSafeInteger(options.softLimitTokens) || options.softLimitTokens <= 0)
      throw new RangeError('invalid context token limit')
  }

  render(
    payload: Record<string, unknown>,
    messages: ChatMessage[],
    index: number,
    actor: string,
    through: number,
    seqs: readonly number[],
    stimuli: readonly (number | null)[] = [],
  ) {
    const { softLimitTokens } = this.options
    const original = messages[index]!.content
    const replace = contextSlot(payload, original)
    const { context, ...stage } = JSON.parse(original) as { context: WorldJsonObject }
    const { character, history, cognition, claims, goals, mindPolicies: _policies, stimulus, ...dynamic } = context
    if (!Array.isArray(history) || history.length !== seqs.length || objectValue(character)?.characterId !== actor)
      throw new TypeError('Invalid decision window')
    const rows = history as WorldJsonObject[]
    const previous = this.#epoch
    const view = this.options.read(actor, through, previous?.through ?? 0)
    const granted = new Set(view.sources.map(ref => ref.sourceSeq))
    if (!view.valid(view.sources) || seqs.some(seq => !granted.has(seq))) throw new TypeError('Expired decision window')
    const contract = JSON.stringify([messages.slice(0, index), payload.tools ?? objectValue(payload.config)?.tools])
    // The same granted event can be rendered differently when a preset moves it from input to history.
    const rewritten =
      previous &&
      seqs.some((seq, i) => {
        const old = previous.rendered.get(seq)
        return old && JSON.stringify(old) !== JSON.stringify(rows[i])
      })
    // Always recompute these fields from the CURRENT grant. Never carry old lore, a former menu,
    // or a location-limited gameplay projection forward as a memory or through an access change.
    const {
      publicationCharacters,
      knownStatusNote,
      communicationInstruction,
      autonomy,
      expressions,
      turnQueries,
      actionRules,
      gameplay,
      gameplayLists,
      knowledge,
      affordances,
      items,
      ...live
    } = dynamic
    const itemView = objectValue(items)
    const { narrativeBoundaryNote, ...itemRows } = itemView ?? {}
    const reference = {
      publicationCharacters,
      knownStatusNote,
      communicationInstruction,
      autonomy,
      expressions,
      turnQueries,
      narrativeBoundaryNote,
      knowledge,
    }
    const referenceHash = digest(reference)
    const gameplayHash = digest({ gameplay })
    const rulesHash = digest({ actionRules })
    const targetsHash = digest({ affordances })
    const state = { cognition: cognition ?? {}, claims: claims ?? [], goals: goals ?? [] }
    const lastState = JSON.stringify(state)
    let rotation: ContextSegments['rotation'] = !previous
      ? 'initial'
      : previous.scope !== view.scope ||
          previous.through > through ||
          view.invalidated ||
          !view.valid(previous.sources) ||
          [...previous.rendered.keys()].some(seq => !granted.has(seq))
        ? 'invalidated'
        : previous.contract !== contract ||
            rewritten ||
            JSON.stringify(previous.profile.character) !== JSON.stringify(character)
          ? 'contract'
          : 'append'
    const baseline = (): Epoch => ({
      number: (previous?.number ?? 0) + 1,
      scope: view.scope,
      contract,
      through,
      baseline: through,
      sources: view.sources,
      profile: { character: character!, criticalHistory: excerpts(rows) },
      state: {
        ...state,
        history: rows.filter(row => notice(row) === undefined).slice(rotation === 'budget' ? -12 : 0),
        mindPolicies: { activeHabits: view.activeHabits, activeSentinels: view.activeSentinels },
      },
      deltas: [],
      referenceHash,
      gameplayHash,
      rulesHash,
      targetsHash,
      targetsAtEnd: false,
      listRuns: [],
      priorCount: 0,
      rendered: new Map(seqs.map((seq, i) => [seq, rows[i]!])),
      lastState,
    })
    let epoch: Epoch
    if (previous && rotation === 'append') {
      const suffix = [...view.changes]
      const rendered = new Map(previous.rendered)
      for (const [i, sourceSeq] of seqs.entries()) {
        if (sourceSeq > previous.through) {
          suffix.push({ sourceSeq, value: rows[i]! })
          rendered.set(sourceSeq, rows[i]!)
        }
      }
      const additions = suffix.sort((a, b) => a.sourceSeq - b.sourceSeq).map(row => row.value)
      if (previous.lastState !== lastState) additions.push({ op: 'replaceState', ...state })
      // When a later block changes, only move prior additions ahead of the reference if
      // they outweigh its still reusable part. A relationship tick should not invalidate
      // the unchanged lore, nor should an action-only change displace all gameplay.
      const advance =
        previous.referenceHash !== referenceHash ||
        (previous.gameplayHash !== gameplayHash
          ? tokens(previous.deltas.slice(previous.priorCount)) > tokens(reference)
          : previous.rulesHash !== rulesHash &&
            tokens(previous.deltas.slice(previous.priorCount)) > tokens({ ...reference, gameplay }))
      epoch = {
        ...previous,
        rendered,
        referenceHash,
        gameplayHash,
        rulesHash,
        targetsHash,
        // Keep a stationary menu reusable. Once the targets change, let the
        // observation log grow ahead of them for the rest of this epoch.
        targetsAtEnd: previous.targetsAtEnd || previous.targetsHash !== targetsHash,
        priorCount: advance ? previous.deltas.length : previous.priorCount,
        through,
        lastState,
        deltas: [...previous.deltas, ...additions],
        sources: [...previous.sources, ...view.sources.filter(ref => ref.sourceSeq > previous.through)],
      }
    } else epoch = baseline()

    let current: WorldJsonObject
    const layoutLists = () => {
      if (!Array.isArray(gameplayLists) || !gameplayLists.every(row => Array.isArray(objectValue(row)?.entries)))
        return gameplayLists
      const split = appendLists(gameplayLists as WorldJsonObject[], epoch.listRuns)
      epoch.listRuns = split.runs
      return split.lists
    }
    let lists = layoutLists()
    const write = () => {
      const priorDeltas = epoch.deltas.slice(0, epoch.priorCount)
      const deltas = epoch.deltas.slice(epoch.priorCount)
      const trigger = Array.isArray(stimulus)
        ? stimulus.map((item, i) => {
            const seq = stimuli[i]
            const row = seq == null ? undefined : epoch.rendered.get(seq)
            const event = objectValue(item)
            if (!event || row?.kind !== 'observed') return item
            const { audienceHint, ...body } = event
            if (JSON.stringify(body) !== JSON.stringify(row.content)) return item
            for (const [name, list] of [
              ['history', epoch.state.history],
              ['priorDeltas', priorDeltas],
              ['deltas', deltas],
            ] as const) {
              const at = Array.isArray(list) ? list.indexOf(row) : -1
              if (at >= 0)
                return {
                  observation: 'context.' + name + '[' + at + ']',
                  ...(audienceHint === undefined ? {} : { audienceHint }),
                }
            }
            return item
          })
        : stimulus
      current = {
        ...(epoch.targetsAtEnd && affordances !== undefined ? { affordances } : {}),
        ...live,
        ...(items === undefined ? {} : { items: itemView ? itemRows : items }),
        ...(trigger === undefined ? {} : { stimulus: trigger }),
      }
      const content = JSON.stringify({
        context: {
          ...epoch.profile,
          ...epoch.state,
          priorDeltas,
          ...reference,
          gameplay,
          actionRules,
          gameplayLists: lists,
          ...(!epoch.targetsAtEnd ? { affordances } : {}),
          deltas,
          ...current,
        },
        ...stage,
      })
      replace(content)
      messages[index] = { role: 'user', content }
      return tokens(payload)
    }
    let requestTokens = write()
    if (requestTokens > softLimitTokens && rotation === 'append') {
      rotation = 'budget'
      epoch = baseline()
      lists = layoutLists()
      requestTokens = write()
    }
    // Reduce optional historical material first. The live turn, tools, policies and
    // contract are mandatory even if the configured soft target is smaller.
    for (const list of [epoch.state.history, epoch.profile.criticalHistory]) {
      if (!Array.isArray(list)) continue
      while (requestTokens > softLimitTokens && list.length) {
        // A large first window may exceed the target by just a single observation.
        let excess = requestTokens - softLimitTokens
        let count = 0
        while (count < list.length && excess > 0) excess -= tokens(list[count++])
        list.splice(0, count)
        requestTokens = write()
      }
    }
    if (rotation !== 'append') {
      const kept = new Set(epoch.state.history as WorldJsonObject[])
      for (const [seq, row] of epoch.rendered) {
        // A notice can still be represented by an excerpt in the profile.
        if (!kept.has(row) && notice(row) === undefined) epoch.rendered.delete(seq)
      }
    }
    this.#epoch = epoch
    const segments: ContextSegments = {
      epoch: epoch.number,
      rotation,
      baselineSeq: epoch.baseline,
      throughSeq: through,
      deltaCount: epoch.deltas.length,
      estimatedTokens: {
        S0: estimateRequestTokens(contract),
        S1: tokens(epoch.profile),
        S2: tokens({
          ...epoch.state,
          ...reference,
          gameplay,
          actionRules,
          gameplayLists: lists,
          ...(!epoch.targetsAtEnd ? { affordances } : {}),
        }),
        S3: tokens(epoch.deltas),
        S4: tokens([current!, stage, messages.slice(index + 1)]),
      },
      requestTokens,
      softLimitTokens,
    }
    return segments
  }
}
