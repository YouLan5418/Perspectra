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
}
const tokens = (value: unknown) => estimateRequestTokens(JSON.stringify(value))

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
  const messages = (payload.messages ?? payload.contents) as Record<string, unknown>[]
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
  ) {
    const { softLimitTokens } = this.options
    const original = messages[index]!.content
    const replace = contextSlot(payload, original)
    const { context, ...stage } = JSON.parse(original) as { context: WorldJsonObject }
    const { character, history, cognition, claims, goals, mindPolicies: _policies, ...current } = context
    if (!Array.isArray(history) || history.length !== seqs.length || objectValue(character)?.characterId !== actor)
      throw new TypeError('Invalid decision window')
    const rows = history as WorldJsonObject[]
    const previous = this.#epoch
    const view = this.options.read(actor, through, previous?.through ?? 0)
    const granted = new Set(view.sources.map(ref => ref.sourceSeq))
    if (!view.valid(view.sources) || seqs.some(seq => !granted.has(seq))) throw new TypeError('Expired decision window')
    const contract = JSON.stringify([messages.slice(0, index), payload.tools ?? objectValue(payload.config)?.tools])
    const state = { cognition: cognition ?? {}, claims: claims ?? [], goals: goals ?? [] }
    const lastState = JSON.stringify(state)
    let rotation: ContextSegments['rotation'] = !previous
      ? 'initial'
      : previous.scope !== view.scope || previous.through > through || view.invalidated || !view.valid(previous.sources)
        ? 'invalidated'
        : previous.contract !== contract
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
        history: rows.filter(row => notice(row) === undefined).slice(-12),
        mindPolicies: { activeHabits: view.activeHabits, activeSentinels: view.activeSentinels },
      },
      deltas: [],
      lastState,
    })
    let epoch: Epoch
    if (previous && rotation === 'append') {
      const suffix = [...view.changes]
      for (const [i, sourceSeq] of seqs.entries())
        if (sourceSeq > previous.through) suffix.push({ sourceSeq, value: rows[i]! })
      const additions = suffix.sort((a, b) => a.sourceSeq - b.sourceSeq).map(row => row.value)
      if (previous.lastState !== lastState) additions.push({ op: 'replaceState', ...state })
      epoch = {
        ...previous,
        through,
        lastState,
        deltas: [...previous.deltas, ...additions],
        sources: [...previous.sources, ...view.sources.filter(ref => ref.sourceSeq > previous.through)],
      }
    } else epoch = baseline()

    const write = () => {
      const content = JSON.stringify({
        context: { ...epoch.profile, ...epoch.state, deltas: epoch.deltas, ...current },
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
      requestTokens = write()
    }
    // Reduce optional historical material first. The live turn, tools, policies and
    // contract are mandatory even if the configured soft target is smaller.
    for (const list of [epoch.state.history, epoch.profile.criticalHistory]) {
      if (!Array.isArray(list)) continue
      while (requestTokens > softLimitTokens && list.length) {
        list.shift()
        requestTokens = write()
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
        S2: tokens(epoch.state),
        S3: tokens(epoch.deltas),
        S4: tokens([current, stage, messages.slice(index + 1)]),
      },
      requestTokens,
      softLimitTokens,
    }
    return segments
  }
}
