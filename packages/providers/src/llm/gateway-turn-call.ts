// JSON Schema conditionals use a data property named `then`, not a Promise method.
/* oxlint-disable unicorn/no-thenable */
import type { WorldJsonObject, WorldJsonValue } from '@perspectra/sdk/contracts'
import { proposalCall } from '../chat/turn-proposal.ts'
import { createTurnToolPlan, operationTools } from '../chat/turn-tool-plan.ts'
import { ActionMenu } from '../chat/action-menu.ts'
import { characterTurnCall, type ChatCall } from '@perspectra/providers/chat'

/** Equal bounds avoid this gateway returning a single numeric const or enum as a string. Host validation stays strict. */
function equalBounds(value: WorldJsonValue): WorldJsonValue {
  if (Array.isArray(value)) return value.map(equalBounds)
  if (value === null || typeof value !== 'object') return value
  const { const: constant, enum: choices, ...fields } = value as WorldJsonObject
  const only = Array.isArray(choices) && choices.length === 1 ? choices[0] : constant
  if (typeof only === 'number') return { ...fields, minimum: only, maximum: only }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, equalBounds(item as WorldJsonValue)]))
}

/**
 * During an activity (a vote, a round of a game) the arguments carry a revision that changes every step, so the
 * tool cannot be stable anyway; there the author's argument schema still guides the model.
 */
function activityArguments(context: WorldJsonObject): WorldJsonObject | undefined {
  if (context.activity === undefined) return undefined
  const affordances = Array.isArray(context.affordances) ? (context.affordances as WorldJsonObject[]) : []
  const choices = (affordances.find(entry => entry.actionType === 'interact')?.interactions ?? []) as WorldJsonObject[]
  if (!Array.isArray(choices) || choices.length === 0 || choices.some(c => c.argumentSchema === undefined))
    return undefined
  const schemas = choices.map(choice => choice.argumentSchema as WorldJsonObject)
  return {
    type: 'object',
    additionalProperties: false,
    required: ((schemas[0]!.required as string[] | undefined) ?? []).filter(field =>
      schemas.every(schema => Array.isArray(schema.required) && (schema.required as string[]).includes(field)),
    ),
    properties: equalBounds(Object.assign({}, ...schemas.map(schema => schema.properties))),
  }
}

export function turnProjection(request: Parameters<typeof characterTurnCall>[0]) {
  return request.toolProtocolMode === 'native_multi' && (request.canPerform ?? !request.continuation)
    ? operationTools(request.context)
    : undefined
}

/**
 * Local OpenAI/Anthropic gateways can treat a root oneOf as only its first choice. Host validation stays strict.
 *
 * Tools come before every message. Apart from changes to the set of named operations we keep their schemas stable
 * between steps or rounds, so the provider can reuse
 * the cached contract and history behind it. It therefore lists the same fields whatever the character may do now:
 * where she can go, what she can use and whom she can address are in context.affordances and context.scene, the step's
 * limits are in turnInstructions, and the host and rulebook reject anything outside them.
 */
export function gatewayTurnCall(
  request: Parameters<typeof characterTurnCall>[0],
  menu?: ActionMenu,
  frozen = !!menu,
  projection: ReturnType<typeof turnProjection> | null = turnProjection(request),
) {
  const activity = request.context.activity !== undefined
  if (activity && projection) {
    const { turnQueries: _tools, turnLimits: _limits, remainingReadSteps: _reads, ...context } = request.context
    request = { ...request, context, canExpressBeforeAction: false }
  }
  const compact = (menu ?? (projection ? new ActionMenu() : undefined))?.prepare(
    request.context,
    request.canPerform ?? !request.continuation,
    projection ?? undefined,
  )
  const prepared = characterTurnCall(
    compact ? { ...request, context: compact.context } : request,
    frozen || !!projection,
  )
  const branches = prepared.schema.oneOf as WorldJsonObject[]
  const retire = branches.find(
    branch => ((branch.properties as WorldJsonObject).decision as WorldJsonObject).const === 'retire_habit',
  )
  const publish = branches.find(
    branch => ((branch.properties as WorldJsonObject).decision as WorldJsonObject | undefined)?.const === 'publish',
  )
  // Offered whenever the host allows it at all, not only on steps that may still perform: the host refuses a
  // `before` without perform, and turnInstructions says when this step cannot perform.
  const beforeSchema =
    publish !== undefined && request.canExpressBeforeAction === true
      ? (() => {
          const { decision: _decision, endTurn: _end, ...properties } = publish.properties as WorldJsonObject
          return { ...publish, required: ['segments'], properties }
        })()
      : undefined
  const flat: ChatCall = {
    ...prepared,
    ...(compact ? { actionBindings: compact.actions } : {}),
    schema: {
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
        ...(retire ? (retire.properties as WorldJsonObject) : {}),
        decision: {
          type: 'string',
          enum: ['abstain', ...(publish ? ['publish'] : []), 'perform', ...(retire ? ['retire_habit'] : [])],
          description:
            'publish 只填 decision 和 segments（可选 scope/addresseeIds/endTurn）；perform 只填 decision、actionType 和 parameters；abstain 只填 decision。' +
            (retire
              ? 'retire_habit 只填 decision 和 habitId（可选 expectedVersion/reason）；其他决策严禁填写 habitId/expectedVersion/reason。'
              : ''),
        },
        ...(publish
          ? {
              scope: {
                type: 'string',
                enum: ['scene_public', 'direct', 'private', 'self'],
                description: 'publish 的受众。direct/private 需非空 addresseeIds；scene_public/self 不指定接收者。',
              },
              segments: (publish.properties as WorldJsonObject).segments!,
              endTurn: (publish.properties as WorldJsonObject).endTurn!,
              addresseeIds: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'string' },
                description: '只填 context.scene.people 中除你以外的角色 characterId。',
              },
            }
          : {}),
        actionType: { type: 'string', enum: ['move', 'interact'] },
        parameters: compact
          ? {
              type: 'object',
              additionalProperties: false,
              properties: {
                choice: { type: 'integer', minimum: 1, description: 'context.affordances 中本步对应操作的编号。' },
                arguments: {
                  type: 'object',
                  description: projection
                    ? '按对应 actionRules 的 argumentSchema 填值。无须填值时传 {}。'
                    : '仅 interact 填，按 actionRules 的 argumentSchema 填值。无须填值时传 {}。',
                },
              },
              description: 'move 只填 choice，interact 填 choice 和 arguments。',
            }
          : {
              type: 'object',
              additionalProperties: false,
              properties: {
                locationId: {
                  type: 'string',
                  description:
                    'move 时填写 context.affordances 中 move 选项列出的目的地 locationId，不要填写 destinationId。',
                },
                targetRef: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['kind', 'id'],
                  properties: { kind: { type: 'string' }, id: { type: 'string' } },
                },
                bindingId: { type: 'string' },
                definitionRef: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['id', 'version'],
                  properties: { id: { type: 'string' }, version: { type: 'integer' } },
                },
                arguments: activityArguments(request.context) ?? {
                  type: 'object',
                  description:
                    '有 argumentSchema 时按约束填值，自由文本填实际内容。没有 argumentSchema 时照用所选项的 arguments。',
                },
              },
              description:
                'move 只填 locationId。interact 从 context.affordances 的同一个选项复制 targetRef、bindingId、definitionRef，再按该选项的约束填写 arguments。',
            },
      },
    },
  }
  const mode = request.toolProtocolMode
  if ((activity && !projection) || !mode || mode === 'legacy_single') return flat
  const proposal = proposalCall(flat, mode, request.context)
  return {
    ...proposal,
    ...(projection && compact ? createTurnToolPlan(projection, compact.actions, proposal.tools!, request.context) : {}),
    schema: equalBounds(proposal.schema) as WorldJsonObject,
  }
}
