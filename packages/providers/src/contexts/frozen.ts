import { createHash } from 'node:crypto'
import type { ContextSourceRef, WorldJsonObject } from '@perspectra/sdk/contracts'
import { estimateRequestTokens, type ContextSegments } from '../chat/request-inspector.ts'
import type { CommittedTurn } from '../chat/turn-proposal.ts'
import { objectValue } from '../chat/value.ts'
import { renderRequest, type RenderedRequest, type ChatMessage } from '../chat/wire.ts'
import { dialogueHistory, type DialogueHistory, type DialogueTurn } from './dialogue.ts'

type Change = { sourceSeq: number; value: WorldJsonObject }
export interface EpochOptions {
  softLimitTokens: number
  automatic?: (actor: string) => boolean
  read(
    actor: string,
    through: number,
    after: number,
  ): {
    scope: string
    shortTermAfterSeq?: number | undefined
    dialogue?: DialogueTurn
    sources: readonly ContextSourceRef[]
    activeHabits: readonly WorldJsonObject[]
    activeSentinels: readonly WorldJsonObject[]
    changes: Change[]
    invalidated: boolean
    valid: (refs: readonly ContextSourceRef[]) => boolean
  }
}
type Epoch = {
  dialogue?: DialogueHistory
  inventoryEnd?: number | undefined
  number: number
  scope: string
  contract: string
  through: number
  baseline: number
  layout?: { reference: string; beforeReference: number; longerHistory: boolean; stable: (string | undefined)[] }
  sources: readonly ContextSourceRef[]
  history: Map<number, WorldJsonObject>
  excerpts: { seq: number; text: string; row: WorldJsonObject }[]
  hadUnderstandings: boolean
}
const tokens = (value: unknown) => estimateRequestTokens(JSON.stringify(value))
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Keep object properties with the inventory. Frequently changing groups come
// last. The short actionIndex always stays near the stimulus, even for stable menus.
const sceneGroups = [
  ['knownComponents', 'items'],
  ['cognition', 'claims', 'goals', 'understandings', 'memories', 'mindPolicies'],
  ['knownStatus', 'statusChanges'],
  ['locationId', 'scene'],
  ['turnQueries'],
  ['expressionPolicy', 'actionRules'],
  ['affordances', 'actionExplanations'],
  ['activity'],
]

function sceneSignature(keys: string[], context: WorldJsonObject) {
  const visible = keys.filter(key => context[key] !== undefined)
  return visible.length ? digest(visible.map(key => [key, context[key]])) : undefined
}

function notice(row: WorldJsonObject) {
  const value = objectValue(objectValue(row.content)?.content)?.eventNotice
  return typeof value === 'string' ? value : undefined
}

// Newest two notices get up to 512 code points each, four older ones 128.
// Also cap the serialized collection so escaped content cannot defeat the quota.
function excerpts(history: Map<number, WorldJsonObject>) {
  const result: Epoch['excerpts'] = []
  for (const [seq, row] of [...history].reverse()) {
    const text = notice(row)
    if (!text) continue
    const cap = result.length < 2 ? 512 : 128
    const chars = [...text]
    const excerpt = chars.length <= cap ? text : chars.slice(0, cap - 1).join('') + '…'
    if (tokens([excerpt, ...result.map(entry => entry.text)]) <= 1600) result.unshift({ seq, text: excerpt, row })
    if (result.length === 6) break
  }
  return result
}

// Measure escaped strings in thirds of a token. Rounding individual fields before
// subtracting would change the capacity decision at the exact model boundary.
function weight(value: unknown) {
  let n = 0
  for (const char of JSON.stringify(value)) n += char.codePointAt(0)! < 128 ? 1 : 3
  return n
}

// A replay starts with system instructions and one user window. The SDK can split
// an assistant into several calls or merge their results. Measure up to the first
// reply on the serialized request, keeping every protocol and cache wrapper.
function openingWeight(wire: Record<string, unknown>) {
  for (const key of ['messages', 'input', 'contents']) {
    const items = wire[key]
    if (!Array.isArray(items)) continue
    const end = items.findIndex(
      item => item.role === 'assistant' || item.role === 'model' || item.type === 'function_call',
    )
    if (end > 0) return weight({ ...wire, [key]: items.slice(0, end) })
  }
  throw new TypeError('Missing replay boundary')
}

// 只在已授权投影内排序。优先保留直接持有物和可展开的容器，再放其他现场物品与上次所见。
function itemSummary(context: WorldJsonObject, actor: string, limit: number) {
  const items = objectValue(context.items)
  if (!items) return
  const current = Array.isArray(items.current) ? items.current : []
  const past = Array.isArray(items.lastObserved) ? items.lastObserved : []
  if (current.length + past.length <= limit) return
  const held = current.filter(row => objectValue(row)?.holderId === actor)
  const others = current.filter(row => objectValue(row)?.holderId !== actor)
  const visible = [
    ...held,
    ...others.filter(row => objectValue(row)?.access),
    ...others.filter(row => !objectValue(row)?.access),
  ].slice(0, limit)
  const inspect =
    Array.isArray(context.turnQueries) &&
    context.turnQueries.some(row => objectValue(row)?.name === 'inspect_container')
  return {
    ...items,
    current: visible,
    lastObserved: past.slice(0, limit - visible.length),
    summary: `物品清单已截断，当前直接持有 ${held.length} 件。${inspect ? '可用 inspect_container 查看打开或透明容器内的物品。' : ''}`,
  }
}

type Frame = {
  messages: readonly ChatMessage[]
  rendered: RenderedRequest
  weight: number
  epoch: Epoch
  rotation: ContextSegments['rotation']
}

export class FrozenContext {
  #epoch?: Epoch
  constructor(private readonly options: EpochOptions) {
    if (!Number.isSafeInteger(options.softLimitTokens) || options.softLimitTokens <= 0)
      throw new RangeError('invalid context token limit')
  }

  prepare(
    messages: readonly ChatMessage[],
    rendered: RenderedRequest,
    index: number,
    actor: string,
    through: number,
    seqs: readonly number[],
    tools: unknown,
    outcome?: CommittedTurn,
  ) {
    const { input } = rendered
    const { character, history, understandings } = input.context
    if (
      !Array.isArray(history) ||
      history.length !== seqs.length ||
      objectValue(character)?.characterId !== actor ||
      messages[index]?.role !== 'user'
    )
      throw new TypeError('Invalid decision window')
    const previous = this.#epoch
    const view = this.options.read(actor, through, previous?.through ?? 0)
    const granted = new Set(view.sources.map(ref => ref.sourceSeq))
    if (!view.valid(view.sources) || seqs.some(seq => !granted.has(seq))) throw new TypeError('Expired decision window')
    const contract = digest([messages.slice(0, index), tools, character])
    const current = new Map(seqs.map((seq, i) => [seq, history[i] as WorldJsonObject]))
    const hadUnderstandings = Array.isArray(understandings) && understandings.length > 0
    const archived = view.shortTermAfterSeq ?? 0
    // Archive advancement only invalidates records that left the authorized overlap.
    // Excerpts are evidence too, including when only their original preset rendering changed.
    const expired = (seq: number) => !granted.has(seq) || (seq <= archived && !current.has(seq))
    const rewritten = (seq: number, row: WorldJsonObject) =>
      current.has(seq) && JSON.stringify(row) !== JSON.stringify(current.get(seq))
    const rotation: ContextSegments['rotation'] = !previous
      ? 'initial'
      : previous.scope !== view.scope ||
          previous.through > through ||
          view.invalidated ||
          !view.valid(previous.sources) ||
          (previous.hadUnderstandings && !hadUnderstandings) ||
          [...previous.history.keys()].some(expired) ||
          previous.excerpts.some(e => expired(e.seq))
        ? 'invalidated'
        : previous.contract !== contract ||
            previous.excerpts.some(e => rewritten(e.seq, e.row)) ||
            seqs.some(seq => previous.history.has(seq) && rewritten(seq, previous.history.get(seq)!))
          ? 'contract'
          : 'append'
    const last = rotation === 'append' ? previous : undefined
    const { softLimitTokens } = this.options
    const fresh: Epoch = {
      number: (previous?.number ?? 0) + 1,
      scope: view.scope,
      through,
      baseline: through,
      contract,
      sources: view.sources,
      hadUnderstandings,
      history: current,
      excerpts: this.options.automatic ? [] : excerpts(current),
    }
    if (!this.options.automatic) fresh.history = new Map([...current].filter(([, row]) => notice(row) === undefined))
    const additions = [...current].filter(([seq]) => seq > (last?.through ?? through))
    const live: WorldJsonObject = {
      ...input.context,
      mindPolicies: { activeHabits: [...view.activeHabits], activeSentinels: [...view.activeSentinels] },
    }
    // All budget candidates share this grant. Compare once, without retaining the old view.
    const scene = sceneGroups.map(keys => sceneSignature(keys, live))
    const make = (
      epoch: Epoch,
      reason: Frame['rotation'],
      beforeReference = epoch.history.size,
      items?: WorldJsonObject,
    ): Frame => {
      const entries = [...epoch.history]
      const context: WorldJsonObject = {
        ...live,
        ...(items && { items }),
        history: entries.map(([, row]) => row),
        ...(epoch.excerpts.length ? { criticalHistory: epoch.excerpts.map(e => e.text) } : {}),
      }
      const notes = (rendered.notes ?? []).flatMap(([i, note]): [number, string][] => {
        const at = entries.findIndex(([seq]) => seq === seqs[i])
        return at < 0 ? [] : [[at, note]]
      })
      // Once changed or withdrawn, a group stays after the growing history until rotation.
      // Compare item summaries as actually displayed, independently of the full candidate.
      const stable = sceneGroups.map((keys, i) => {
        const signature = items && keys.includes('items') ? sceneSignature(keys, context) : scene[i]
        return reason !== 'append' || signature === last?.layout?.stable[i] ? signature : undefined
      })
      const beforeDelta = sceneGroups.filter((_, i) => stable[i]).flat()
      const block = renderRequest({ ...input, context }, notes, false, beforeReference, beforeDelta)
      const boundaries = block.rendered.boundaries!
      const reference = block.content.slice(boundaries[2], boundaries[3])
      const delta = block.rendered.sections.find(section => section.name === 'historyDelta')
      const layout = {
        stable,
        reference: digest(reference),
        beforeReference,
        longerHistory: !!delta && delta.end - delta.start > reference.length,
      }
      const logical = Object.freeze(
        messages.map((m, i) => Object.freeze(i === index ? { role: 'user', content: block.content } : { ...m })),
      )
      const dialogue =
        outcome &&
        dialogueHistory(
          outcome,
          view.dialogue,
          reason === 'append' ? last?.dialogue : undefined,
          logical,
          index,
          actor,
          digest,
          block.rendered.input,
          additions.map(([, row]) => row),
        )
      return {
        weight: weight(block.content),
        epoch: { ...epoch, layout, ...(dialogue ? { dialogue } : {}) },
        messages: logical,
        rendered: block.rendered,
        rotation: reason,
      }
    }
    const compact = make(fresh, last ? 'budget' : rotation)
    const normal = last
      ? make(
          {
            ...fresh,
            number: last.number,
            baseline: last.baseline,
            excerpts: last.excerpts,
            history: new Map([...last.history, ...additions]),
            sources: [...last.sources, ...view.sources.filter(ref => ref.sourceSeq > last.through)],
          },
          'append',
          // Only advance the split if the reference changed and prior additions
          // are the larger reusable block. Never retain former reference text.
          last.layout?.longerHistory && last.layout.reference !== compact.epoch.layout?.reference
            ? last.history.size
            : last.layout?.beforeReference,
        )
      : compact
    const replay = normal.epoch.dialogue?.tail.length ? normal.epoch.dialogue : undefined
    // A replay must reuse the original message boundary, even when the current
    // logical window contains a different number of history rows.
    const transportFor = (frame: Frame, previousDialogue?: DialogueHistory) =>
      Object.freeze({
        messages: previousDialogue?.messages ?? frame.messages,
        tail: previousDialogue?.tail,
        inventoryEnd: previousDialogue
          ? last?.inventoryEnd
          : frame.rendered.sections.find(section => section.name === 'items')?.end,
      })
    const initial = transportFor(normal, replay)
    const preflight = (
      wire: Record<string, unknown>,
      capacity?: number,
      select?: (input: number, current?: () => number) => number,
    ) => {
      if (!view.valid(normal.epoch.sources)) throw new TypeError('Expired decision window')
      const limit = Math.min(softLimitTokens, capacity ?? Infinity)
      const total = weight(wire)
      const overhead = replay ? openingWeight(wire) - weight(replay.messages[index]!.content) : total - normal.weight
      const logical = overhead + normal.weight
      const size = (f: Frame) => Math.ceil((overhead + f.weight) / 3)
      let frame = normal
      let appended = !!replay && Math.ceil(total / 3) <= limit
      // 切换到新窗口也会丢失已冻结的经历，先在原窗口缩减物品，再考虑换窗和裁剪历史。
      if (!appended && Math.ceil(logical / 3) > limit) {
        let items: WorldJsonObject | undefined
        for (const count of [32, 4]) {
          if (size(frame) <= softLimitTokens) break
          const summary = itemSummary(live, actor, count)
          if (!summary) continue
          const candidate = make(normal.epoch, normal.rotation, normal.epoch.layout?.beforeReference, summary)
          if (candidate.weight < frame.weight) {
            frame = candidate
            items = summary
          }
        }
        if (size(frame) > limit) frame = items ? make(fresh, compact.rotation, undefined, items) : compact
        let excess = size(frame) - softLimitTokens
        while (excess > 0 && (frame.epoch.history.size || frame.epoch.excerpts.length)) {
          const epoch = frame.epoch
          const entries = [...epoch.history]
          let skip = 0
          while (skip < entries.length && excess > 0) excess -= tokens(entries[skip++]![1])
          frame = make(
            {
              ...fresh,
              history: new Map(entries.slice(skip)),
              excerpts: skip ? epoch.excerpts : epoch.excerpts.slice(1),
            },
            compact.rotation,
            undefined,
            items,
          )
          excess = size(frame) - softLimitTokens
        }
      }
      const proposed = appended ? Math.ceil(total / 3) : size(frame)
      const alternative = frame === normal && size(compact) < size(normal) ? compact : frame
      const smaller = size(alternative)
      const requestTokens = select ? select(proposed, smaller < proposed ? () => smaller : undefined) : proposed
      if (requestTokens !== proposed) {
        frame = alternative
        appended = false
      }
      const { epoch } = frame
      const content = frame.messages[index]!.content
      const boundaries = frame.rendered.boundaries!
      const part = (i: number) => estimateRequestTokens(content.slice(boundaries[i], boundaries[i + 1]))
      const segments: ContextSegments = {
        epoch: epoch.number,
        rotation: frame.rotation,
        ...(appended ? { wireAppended: true } : {}),
        baselineSeq: epoch.baseline,
        throughSeq: through,
        deltaCount: [...epoch.history.keys()].filter(seq => seq > epoch.baseline).length,
        estimatedTokens: {
          S0: tokens([messages.slice(0, index), tools]),
          S1: part(0),
          S2: part(1),
          S3: part(2),
          S4: part(3) + tokens(messages.slice(index + 1)),
        },
        requestTokens,
        softLimitTokens,
      }
      const transport = appended ? initial : transportFor(frame)
      return {
        segments,
        transport,
        rendered: frame.rendered,
        messages: frame.messages,
        reassemble: transport.messages !== initial.messages || transport.tail !== initial.tail,
        assertGranted: () => {
          if (!view.valid(epoch.sources)) throw new TypeError('Expired decision window')
        },
        commit: (actualTokens = requestTokens) => {
          const { dialogue, ...base } = epoch
          this.#epoch =
            dialogue && actualTokens <= softLimitTokens
              ? {
                  ...base,
                  inventoryEnd: transport.inventoryEnd,
                  dialogue: appended ? dialogue : { ...dialogue, messages: frame.messages, tail: [] },
                }
              : base
        },
      }
    }
    return { initial, preflight }
  }
}
