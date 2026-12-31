import { Ajv, type ValidateFunction } from 'ajv'
import { isJsonObject, type WorldJsonObject, type WorldJsonValue } from '@perspectra/sdk/contracts'
import type { CasePort, CaseStep, CaseWritableInput, RunCandidate } from '@perspectra/sdk/debug'
import { boardCommand, type BoardOperation } from '../../runtime/notice-commission.ts'
import { projectPlayerView } from '../../runtime/frontend-adapter.ts'
import type { HostState, HostAction } from '../../runtime/http-server.ts'
import type { LensStep } from '../simulation.ts'
import { pickCandidate } from './selector.ts'
import { DebugFault, negativeInput, volatileSelectionField } from './validate.ts'

const emptySchema: WorldJsonObject = { type: 'object', properties: {}, additionalProperties: false }
export type Opened = (key: string, id: string) => Pick<CasePort, 'openedAt' | 'occurrence'> | undefined
type Offer = RunCandidate & { action: HostAction; start?: true }
export function object(input: unknown): WorldJsonObject {
  return isJsonObject(input) ? (input as WorldJsonObject) : {}
}

/** Only the provider's fixed arguments are business data. A field named
 * choice here is unrelated to the dispatch number on the outer tool call. */
export function stableAssignment(values: WorldJsonObject) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => !volatileSelectionField(name)))
}

/** Present the same options as the real player, keeping dispatch keys private. */
function offered(state: HostState, opened: Opened, actions = projectPlayerView(state).actions) {
  const rows: Offer[] = []
  for (const option of actions) {
    const { label, action } = option
    const p = action.parameters
    const ref = object(p.definitionRef)
    const target = object(p.targetRef)
    const fields = option.argumentSchema ?? emptySchema
    if (action.actionType === 'move' && typeof p.locationId === 'string') {
      rows.push({ selector: { move: p.locationId }, actualTool: 'move', argumentSchema: emptySchema, label, action })
      continue
    }
    if (typeof ref.id !== 'string' || typeof ref.version !== 'number') continue
    if (option.kind === 'activity' || option.kind === 'manage') {
      const key = p.activityKey ?? option.target?.id
      if (typeof key !== 'string') continue
      const operation =
        ref.id === 'host:activity-quick' ? String(p.operation) : ref.id.replace(/^(?:host:activity-|activity:)/u, '')
      const selection = option.participantSelection
      const params: WorldJsonObject = selection
        ? {
            type: 'object',
            properties: {
              npcIds: {
                type: 'array',
                items: { type: 'string', enum: selection.candidates.map(c => c.id) },
                minItems: selection.min,
                maxItems: selection.max,
                uniqueItems: true,
              },
            },
            required: ['npcIds'],
            additionalProperties: false,
          }
        : fields
      rows.push({
        action,
        label,
        selector: { activity: key, operation },
        actualTool: ref.id,
        argumentSchema: params,
        ...(selection ? { start: true } : {}),
      })
      continue
    }
    if (typeof target.id !== 'string' || typeof target.kind !== 'string' || typeof p.bindingId !== 'string') continue
    const bound = option.activityBinding
    const view = bound ? state.activities?.find(v => v.activityKey === bound.key) : undefined
    const activity =
      bound && view
        ? {
            key: bound.key,
            phase: String(object(view.game).phase),
            port: bound.id,
            ...opened(bound.key, String(view.id)),
          }
        : undefined
    if (bound && !activity) continue
    const fixed = stableAssignment(object(p.arguments))
    rows.push({
      action,
      label,
      selector: {
        interact: ref.id,
        target: target.id,
        select: {
          version: ref.version,
          targetKind: target.kind,
          ...(Object.keys(fixed).length ? { fixed } : {}),
          ...(activity ? { activity } : {}),
        },
      },
      actualTool: 'interact',
      argumentSchema: fields,
    })
  }
  return rows
}
export function options(state: HostState, opened: Opened): RunCandidate[] {
  return offered(state, opened).map(({ selector, label, actualTool, argumentSchema }) => ({
    selector,
    label,
    actualTool,
    argumentSchema,
  }))
}
// The frontend projects fresh schema objects on every read. Bound the cache
// even for a pack whose choices change on every turn.
const validators = new Map<string, ValidateFunction>()
export function inputError(schema: WorldJsonObject, values: WorldJsonValue, pointer: string) {
  const key = JSON.stringify(schema)
  let check = validators.get(key)
  if (!check) {
    check = new Ajv({ strict: false, ownProperties: true, validateFormats: false }).compile(structuredClone(schema))
    if (validators.size >= 64) validators.delete(validators.keys().next().value!)
    validators.set(key, check)
  }
  if (check(values)) return
  const error = check.errors![0]!
  const extra = error.params.missingProperty ?? error.params.additionalProperty
  const path =
    pointer +
    error.instancePath +
    (extra === undefined ? '' : '/' + String(extra).replaceAll('~', '~0').replaceAll('/', '~1'))
  return new DebugFault('proposal', 'ARGUMENTS_INVALID', path, '参数不符合本次菜单的约束 · ' + error.message)
}
export function resolveInput(step: CaseStep, state: HostState, opened: Opened, pointer: string): LensStep {
  return resolvePlayer(step, state, opened, pointer, negativeInput(step))
}

function resolvePlayer(
  step: CaseWritableInput,
  state: HostState,
  opened: Opened,
  pointer: string,
  negative: boolean,
): LensStep {
  if ('say' in step) {
    const text = step.say
    return {
      kind: 'say',
      text: text.trimStart().startsWith('/') || /[\t\n]/u.test(text) ? '/act speak ' + JSON.stringify({ text }) : text,
    }
  }
  if ('wait' in step) {
    if (!state.canWait)
      throw new DebugFault(
        'selection',
        'NO_CANDIDATE',
        pointer + '/wait',
        '玩家此时不能静观。请核对当前活动或选择其他玩家输入。',
      )
    return { kind: 'wait' }
  }
  const option = pickCandidate(step, offered(state, opened), pointer)
  if ('move' in step) return { kind: 'action', action: option.action }
  const args = ('activity' in step ? step.parameters : step.arguments) ?? {}
  const error = inputError(option.argumentSchema, args, pointer + ('activity' in step ? '/parameters' : '/arguments'))
  if (error && (!negative || option.start)) throw error
  const { action } = option
  const fixed = object(action.parameters.arguments)
  for (const name of Object.keys(args)) {
    if (Object.hasOwn(fixed, name))
      throw new DebugFault('selection', 'FIXED_ARGUMENT', pointer, '不可覆盖当前候选的固定参数。')
  }
  const parameters = option.start
    ? { ...action.parameters, startParameters: args }
    : Object.keys(args).length
      ? { ...action.parameters, arguments: { ...fixed, ...args } }
      : action.parameters
  return { kind: 'action', action: { ...action, parameters } }
}

type BoardInput = { board: string; operation: BoardOperation }
export type EnvironmentPlayerInput = CaseWritableInput | BoardInput
type EnvironmentCandidate = Omit<RunCandidate, 'selector'> & { selector: RunCandidate['selector'] | BoardInput }

function boardOffers(actions: ReturnType<typeof projectPlayerView>['actions']) {
  return actions.flatMap(({ action, label }) => {
    const board = boardCommand(action)
    if (!board) return []
    return [
      {
        selector: { board: board.occurrenceId, operation: board.operation },
        label,
        action,
        actualTool: 'host:notice-board',
        argumentSchema: emptySchema,
      },
    ]
  })
}

export function environmentOptions(state: HostState, opened: Opened) {
  const view = projectPlayerView(state)
  const expression = view.expression!
  const candidates: EnvironmentCandidate[] = [
    ...offered(state, opened, view.actions),
    ...boardOffers(view.actions),
  ].map(({ selector, label, actualTool, argumentSchema }) => ({
    selector,
    label,
    actualTool,
    argumentSchema: structuredClone(argumentSchema),
  }))
  const canWait = state.canWait === true
  return {
    candidates,
    canWait,
    expression,
    supportedInputs: {
      say: expression.speech === 'free' || (expression.speech === 'choices' && expression.speechChoices.length > 0),
      move: candidates.some(c => 'move' in c.selector),
      interact: candidates.some(c => 'interact' in c.selector),
      activity: candidates.some(c => 'activity' in c.selector),
      board: candidates.some(c => 'board' in c.selector),
      wait: canWait,
      narration: false,
      directedSpeech: false,
      composite: false,
    },
  }
}

export function resolveEnvironmentInput(
  input: EnvironmentPlayerInput,
  state: HostState,
  opened: Opened,
  pointer = '/params/proposal/input',
): LensStep {
  if ('board' in input) {
    const offers = boardOffers(projectPlayerView(state).actions)
    const matches = offers.filter(
      ({ selector }) => selector.board === input.board && selector.operation === input.operation,
    )
    if (matches.length !== 1 || Object.keys(input).length !== 2)
      throw new DebugFault('selection', 'NO_CANDIDATE', pointer, '请使用本次菜单提供的告示操作。')
    return { kind: 'action', action: matches[0]!.action }
  }
  // Do not silently drop a narration or action attached to a speech or wait request.
  const fields =
    'interact' in input
      ? ['interact', 'target', 'select', 'arguments']
      : 'activity' in input
        ? ['activity', 'operation', 'parameters']
        : 'say' in input
          ? ['say']
          : 'move' in input
            ? ['move']
            : ['wait']
  if (Object.keys(input).some(name => !fields.includes(name)))
    throw new DebugFault('selection', 'NO_CANDIDATE', pointer, '请只提交一项当前菜单支持的玩家输入。')
  if ('say' in input) {
    const { speech, speechChoices } = projectPlayerView(state).expression!
    if (!input.say.trim() || speech === 'none' || (speech === 'choices' && !speechChoices.includes(input.say)))
      throw new DebugFault('selection', 'NO_CANDIDATE', pointer + '/say', '当前表达不在创作者许可内。')
  }
  return resolvePlayer(input, state, opened, pointer, false)
}
