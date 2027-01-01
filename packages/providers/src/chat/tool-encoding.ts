/* oxlint-disable unicorn/no-thenable -- JSON Schema conditionals */
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { actionContract, type ToolCatalog } from './tool-catalog.ts'
import { objectValue } from './value.ts'

/** Used only at a single-decision edge (including a targeted legacy repair). */
export function legacyBranch(
  catalog: ToolCatalog,
  decision: unknown,
  actionType?: unknown,
  input?: WorldJsonObject,
): WorldJsonObject | undefined {
  if (decision === 'perform') {
    if (actionType !== 'move' && actionType !== 'interact') return
    const parameters = actionContract(catalog, actionType, input)
    if (!parameters) return
    return {
      type: 'object',
      additionalProperties: false,
      required: ['decision', 'actionType', 'parameters'],
      properties: {
        decision: { const: decision },
        actionType: { type: 'string', const: actionType },
        parameters,
        ...(catalog.before ? { before: catalog.before } : {}),
      },
    }
  }
  const kind =
    decision === 'publish'
      ? 'express'
      : decision === 'retire_habit'
        ? 'mind_op'
        : decision === 'abstain'
          ? 'abstain'
          : undefined
  const entry = catalog.entries.find(e => e.kind === kind)
  if (!entry || typeof decision !== 'string') return
  const { schema } = entry
  return {
    ...schema,
    required: ['decision', ...((schema.required ?? []) as string[])],
    properties: { decision: { const: decision }, ...objectValue(schema.properties) },
  }
}

export function singleSchema(catalog: ToolCatalog, strict: boolean, batch: boolean): WorldJsonObject {
  if (strict)
    return {
      type: 'object',
      oneOf: [
        legacyBranch(catalog, 'abstain')!,
        legacyBranch(catalog, 'publish'),
        ...Object.keys(catalog.actions).map(action => legacyBranch(catalog, 'perform', action)),
        legacyBranch(catalog, 'retire_habit'),
      ].filter((b): b is WorldJsonObject => !!b),
    }
  const { before: beforeSchema, bindings: compact, parameters } = catalog
  const publish = catalog.entries.find(e => e.kind === 'express')?.schema
  const retire = catalog.entries.find(e => e.kind === 'mind_op')?.schema
  const queries = catalog.entries.filter(e => e.kind === 'query')
  const common: WorldJsonObject = {
    ...objectValue(publish?.properties),
    ...objectValue(retire?.properties),
    actionType: { type: 'string', enum: ['move', 'interact'] },
    parameters,
  }
  if (batch)
    return {
      type: 'object',
      additionalProperties: false,
      properties: {
        abstain: { type: 'boolean' },
        ops: {
          type: 'array',
          maxItems: catalog.singleDecision ? 1 : 16,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['kind'],
            properties: {
              ...common,
              kind: {
                type: 'string',
                enum: [
                  ...(publish ? ['express'] : []),
                  'world_action',
                  ...(retire ? ['mind_op'] : []),
                  ...(queries.length ? ['query'] : []),
                ],
              },
              ...(retire ? { op: { type: 'string', enum: ['retire_habit'] } } : {}),
              ...(queries.length
                ? { tool: { type: 'string', enum: queries.map(q => q.name) }, args: { type: 'object' } }
                : {}),
              callId: { type: 'string' },
            },
          },
        },
      },
    }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['decision'],
    allOf: [
      {
        if: { properties: { decision: { const: 'publish' } } },
        then: { required: ['segments'], allOf: publish?.allOf ?? [] },
      },
      {
        if: { properties: { decision: { const: 'perform' } } },
        then: {
          required: ['actionType', 'parameters'],
          allOf: [
            {
              if: { properties: { actionType: { const: 'move' } } },
              then: { properties: { parameters: { required: [compact ? 'choice' : 'locationId'] } } },
            },
            {
              if: { properties: { actionType: { const: 'interact' } } },
              then: {
                properties: {
                  parameters: {
                    required: compact
                      ? ['choice', 'arguments']
                      : ['targetRef', 'bindingId', 'definitionRef', 'arguments'],
                  },
                },
              },
            },
          ],
        },
      },
      ...(retire
        ? [{ if: { properties: { decision: { const: 'retire_habit' } } }, then: { required: ['habitId'] } }]
        : []),
      ...(beforeSchema === undefined
        ? []
        : [{ if: { required: ['before'] }, then: { properties: { decision: { const: 'perform' } } } }]),
    ],
    properties: {
      ...(beforeSchema === undefined ? {} : { before: beforeSchema }),

      decision: {
        type: 'string',
        enum: ['abstain', ...(publish ? ['publish'] : []), 'perform', ...(retire ? ['retire_habit'] : [])],
        description:
          '表达时填写 segments，可选 scope、addresseeIds 和 endTurn。行动时填写 actionType 和 parameters。沉默只填 decision。' +
          (retire ? '停用习惯时填写 habitId，可选 expectedVersion 和 reason。这些字段仅用于停用习惯。' : ''),
      },

      ...common,
    },
  }
}

/** Native wire names select registered entries. Keep business keys under arguments.
 * Unknown names and collisions invalidate the whole answer, including any valid prefix. */
export function decodeNativeCalls(
  calls: readonly { id: string; name: string; arguments: WorldJsonValue }[],
  catalog?: ToolCatalog,
): WorldJsonObject | null {
  const ops: WorldJsonObject[] = []
  for (const { id: callId, name, arguments: input } of calls) {
    const tool = catalog?.entries.find(t => t.kind !== 'abstain' && t.name === name)
    const args = objectValue(input)
    if (!tool || !args) return null
    const { kind } = tool
    if (kind === 'query') ops.push({ kind, tool: name, args, callId })
    else if (kind === 'world_action') {
      let parameters = args
      const bindings = catalog?.bindings
      if (bindings) {
        if (tool.actionType === 'move' && typeof args.locationId === 'string' && Object.keys(args).length === 1) {
          if (!objectValue(tool.schema.properties)?.locationId) return null
          const entry = Object.entries(bindings).find(
            ([, b]) => b.tool === name && b.parameters.locationId === args.locationId,
          )
          if (!entry) return null
          parameters = { choice: Number(entry[0]) }
        } else if (tool.actionType === 'interact') {
          parameters = {
            ...(tool.defaultChoice !== undefined && { choice: tool.defaultChoice }),
            arguments: {},
            ...args,
          }
        }
        if (typeof parameters.choice !== 'number' || bindings[parameters.choice]?.tool !== name) return null
      }
      ops.push({ kind, callId, actionType: tool.actionType, parameters })
    } else {
      if (['kind', 'callId', 'op'].some(k => Object.hasOwn(args, k))) return null
      ops.push({ kind, callId, ...(kind === 'mind_op' ? { op: name } : {}), ...args })
    }
  }
  return { abstain: false, ops }
}
