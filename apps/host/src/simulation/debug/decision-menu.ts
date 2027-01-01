import { isDeepStrictEqual as same } from 'node:util'
import { hashWorldJson, isJsonObject, type WorldJsonValue, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { CaseReply, CaseProposalCall, CasePoint, RunCandidate, RunPrepared, RunRef } from '@perspectra/sdk/debug'
import type { ScriptedDispatch, ScriptedReply } from '@perspectra/providers/scripted-model'
import { captured } from './evidence.ts'
import { recordMessages } from './request-recording.ts'
import { requestKnowledge } from '../knowledge-delivery.ts'
import { pickCandidate } from './selector.ts'
import { object, stableAssignment, inputError, type Opened } from './player-menu.ts'
import { DebugFault } from './validate.ts'

type Binding = {
  parameters: WorldJsonObject
  actionType: string
  schema?: WorldJsonObject
  label?: string
  activityBinding?: WorldJsonObject
}
type Candidate = RunCandidate & { binding: Binding }
const list = (items: unknown): WorldJsonObject[] =>
  Array.isArray(items) ? (items.filter(isJsonObject) as WorldJsonObject[]) : []
const none: WorldJsonObject = { type: 'object', properties: {}, additionalProperties: false }
function projected(input: ScriptedDispatch, opened: Opened) {
  const { authorized, prepared } = input
  const rows: Candidate[] = []
  const supplied: Binding[] = []
  for (const offer of list(authorized.affordances)) {
    if (offer.actionType === 'move') {
      for (const dest of list(offer.destinations)) {
        if (typeof dest.locationId === 'string')
          supplied.push({
            actionType: 'move',
            label: String(dest.name ?? dest.locationId),
            parameters: { locationId: dest.locationId },
          })
      }
    }
    if (offer.actionType === 'interact') {
      for (const item of list(offer.interactions)) {
        const { bindingId, definitionRef, targetRef } = item
        if (!bindingId || !definitionRef || !targetRef) continue
        supplied.push({
          actionType: 'interact',
          parameters: { bindingId, definitionRef, targetRef, arguments: item.arguments ?? {} },
          schema: object(item.argumentSchema),
          label: String(item.label ?? object(definitionRef).id),
          activityBinding: object(item.activityBinding),
        })
      }
    }
  }
  function add(binding: Binding, choice?: number) {
    const { actionType, parameters: p } = binding
    const selected = choice === undefined ? {} : { choice }
    const actualTool = choice !== undefined ? (prepared.catalog?.bindings?.[choice]?.tool ?? actionType) : actionType
    if (input.protocol === 'native_multi' && !prepared.tools?.some(t => t.name === actualTool)) return
    if (actionType === 'move' && typeof p.locationId === 'string') {
      rows.push({
        ...selected,
        binding,
        selector: { move: p.locationId },
        actualTool,
        label: binding.label ?? p.locationId,
        argumentSchema: none,
      })
      return
    }
    const def = object(p.definitionRef),
      target = object(p.targetRef)
    if (
      typeof def.id !== 'string' ||
      typeof def.version !== 'number' ||
      typeof target.id !== 'string' ||
      typeof target.kind !== 'string'
    )
      return
    const source = supplied.find(
      o =>
        o.parameters.bindingId === p.bindingId &&
        same(o.parameters.targetRef, p.targetRef) &&
        same(o.parameters.definitionRef, p.definitionRef) &&
        same(object(o.parameters.arguments), object(p.arguments)),
    )
    const b = source?.activityBinding
    const view = object(authorized.activity),
      game = object(view.game)
    const bound = typeof b?.key === 'string' && typeof b.id === 'string'
    const phase = game.phase ?? view.phase
    if (bound && typeof phase !== 'string') return
    const fixed = stableAssignment(object(p.arguments))
    const params = binding.schema ?? source?.schema ?? none
    const properties = Object.fromEntries(
      Object.entries(object(params.properties)).filter(([key]) => !Object.hasOwn(object(p.arguments), key)),
    )
    const argumentSchema: WorldJsonObject = {
      ...params,
      properties,
      ...(Array.isArray(params.required)
        ? { required: params.required.filter(k => Object.hasOwn(properties, String(k))) }
        : {}),
    }
    const selector = {
      interact: def.id,
      target: target.id,
      select: {
        version: def.version,
        targetKind: target.kind,
        ...(Object.keys(fixed).length ? { fixed } : {}),
        ...(bound
          ? {
              activity: {
                key: String(b.key),
                phase: String(phase),
                port: String(b.id),
                ...opened(String(b.key), String(view.id)),
              },
            }
          : {}),
      },
    }
    rows.push({ ...selected, binding, selector, actualTool, argumentSchema, label: source?.label ?? def.id })
  }
  if (prepared.catalog?.bindings) {
    for (const [key, binding] of Object.entries(prepared.catalog?.bindings)) add(binding, Number(key))
  } else if (!input.authorized.turnLimits || object(input.authorized.turnLimits).worldActions !== 0) {
    for (const binding of supplied) add(binding)
  }
  return rows
}

export function decisionMenu(
  input: ScriptedDispatch,
  at: CasePoint,
  step: RunRef,
  asOfWorldSeq: number,
  opened: Opened,
  record = false,
) {
  const { protocol, authorized, prepared } = input
  const rows = projected(input, opened)
  const candidates = rows.map(({ selector, actualTool, label, choice, argumentSchema }) => ({
    selector,
    actualTool,
    label,
    argumentSchema,
    ...(choice === undefined ? {} : { choice }),
  }))
  function category(name: string) {
    const kind = prepared.catalog?.entries.find(entry => entry.name === name && entry.kind !== 'abstain')?.kind
    return kind === 'world_action' ? ('candidate' as const) : kind === 'query' ? ('query' as const) : ('tool' as const)
  }
  const inner = prepared.tools ?? input.tools
  const batch = protocol === 'batch_single'
  const tools = input.tools.map(({ name, description, schema }) => ({
    name,
    description,
    parameters: schema,
    proposal: batch ? ('envelope' as const) : category(name),
  }))
  const members = batch
    ? inner.map(({ name, description, schema }) => ({
        name,
        description,
        parameters: schema,
        proposal: category(name),
      }))
    : undefined
  const people = list(object(authorized.scene).people).flatMap(({ characterId: id, name }) =>
    typeof id === 'string' && id && id !== at.actorId ? [{ id, name: typeof name === 'string' ? name : id }] : [],
  )
  const singleDecision = !!prepared.catalog?.singleDecision || protocol === 'legacy_single'
  const menu = { protocol, tools, candidates, people, singleDecision, ...(members ? { members } : {}) }
  const limits = object(authorized.turnLimits)
  const { worldActions, mindOps } = limits,
    readSteps = authorized.remainingReadSteps
  const remaining =
    typeof worldActions === 'number' && typeof mindOps === 'number' && typeof readSteps === 'number'
      ? { worldActions, mindOps, readSteps }
      : undefined
  const selected =
    Array.isArray(input.messages) && input.contextIndex !== undefined ? input.messages[input.contextIndex] : undefined
  const knowledgeDocumentIds = isJsonObject(selected)
    ? requestKnowledge([{ ...selected, rendered: input.rendered }], at.actorId)
    : undefined
  const request: RunPrepared = {
    ...(knowledgeDocumentIds ? { knowledgeDocumentIds } : {}),
    step,
    at,
    asOfWorldSeq,
    ...menu,
    context: captured(record ? recordMessages(input.messages, input.contextIndex, input.rendered) : input.messages),
    schemaDigest: hashWorldJson('perspectra/dispatch/v1', menu as WorldJsonValue),
    ...(remaining ? { remaining } : {}),
  }

  function call(proposal: CaseProposalCall, negative: boolean, path: string) {
    if (proposal.kind === 'operation' || proposal.kind === 'move') {
      const row = pickCandidate(proposal.kind === 'operation' ? proposal : { move: proposal.locationId }, rows, path)
      const values = proposal.kind === 'operation' ? (proposal.arguments ?? {}) : {}
      const fixed = object(row.binding.parameters.arguments)
      for (const key of Object.keys(fixed))
        if (Object.hasOwn(values, key))
          throw new DebugFault('selection', 'FIXED_ARGUMENT', path + '/arguments', '不能改写已绑定的值。')
      const validate = inputError(
        row.binding.schema ?? row.argumentSchema,
        { ...fixed, ...values },
        path + '/arguments',
      )
      if (validate && !negative) throw validate
      const args: WorldJsonObject =
        row.choice !== undefined
          ? { choice: row.choice, ...(proposal.kind === 'operation' ? { arguments: values } : {}) }
          : {
              ...row.binding.parameters,
              ...(proposal.kind === 'operation' ? { arguments: { ...fixed, ...values } } : {}),
            }
      return { name: row.actualTool, arguments: args }
    }
    const tool = inner.find(t => t.name === proposal.name)
    if (
      !tool ||
      category(proposal.name) !== proposal.kind ||
      (protocol === 'legacy_single' && proposal.arguments.decision === 'perform')
    )
      throw new DebugFault(
        'tool-protocol',
        'UNKNOWN_TOOL',
        path + '/name',
        '此窗口没有这个工具。操作请从当前候选中选择。',
      )
    if (!negative) {
      const error = inputError(tool.schema, proposal.arguments, path + '/arguments')
      if (error) throw error
    }
    return { name: proposal.name, arguments: proposal.arguments }
  }
  return {
    request,
    resolve(reply: CaseReply, negative: boolean, pointer: string): NonNullable<ScriptedReply['calls']> {
      if (reply.protocol !== protocol)
        throw new DebugFault(
          'tool-protocol',
          'PROTOCOL_MISMATCH',
          pointer + '/protocol',
          '这次真实窗口使用 ' + protocol + '。',
        )
      if ('abstain' in reply) return []
      if (request.singleDecision && reply.calls.length !== 1 && !negative)
        throw new DebugFault('tool-protocol', 'SINGLE_DECISION', pointer + '/calls', '本窗口只允许一项决策。')
      return reply.calls.map((p, i) => call(p, negative, pointer + '/calls/' + i))
    },
  }
}
