import { isActivityControl } from '../gameplay/activity-bindings.ts'
import { createHash } from 'node:crypto'
import { ExternalResultUnknownError } from '../host-capabilities.ts'
import { projectPlayerHistory } from './player-readout.ts'
import { canonicalizeWorldJson, type WorldJsonObject } from '@perspectra/sdk/contracts'
import type { PlayerView, FrontendActionRequest, PlayerActionStep, PlayerActionReceipt } from '@perspectra/frontend'
import {
  WAIT_ACTION,
  type HostState,
  type HostAction,
  type HostRuntime,
  type PlayerInputProgress,
} from './http-server.ts'

const optionId = (action: HostAction) =>
  'opt:' +
  createHash('sha256')
    .update(canonicalizeWorldJson(action as unknown as WorldJsonObject))
    .digest('hex')

/** What the player fills in: the schema's properties the offer does not already fix, such as an activity's revision. */
function playerInputs(option: WorldJsonObject): WorldJsonObject | undefined {
  const schema = option.argumentSchema as WorldJsonObject | undefined
  const properties = (schema?.properties ?? {}) as WorldJsonObject
  const fixed = (option.arguments ?? {}) as WorldJsonObject
  const free = Object.keys(properties).filter(key => !Object.hasOwn(fixed, key))
  if (!free.length) return undefined
  return {
    type: 'object',
    additionalProperties: false,
    properties: Object.fromEntries(free.map(key => [key, structuredClone(properties[key]!)])),
    required: ((schema!.required as string[] | undefined) ?? []).filter(key => free.includes(key)),
  }
}

export function projectPlayerView(state: HostState): PlayerView {
  const actions: PlayerView['actions'] = []
  const name = (id: string) => state.actionNames?.[id] ?? id
  const running = (state.activity?.game as WorldJsonObject | undefined)?.active === true ? state.activity : undefined
  const activityTarget = (activity: NonNullable<HostState['activity']>) => ({
    kind: 'activity' as const,
    id: String(activity.activityKey ?? activity.id ?? 'default'),
    name: String(activity.title),
  })
  for (const affordance of state.availableActions ?? []) {
    if (affordance.actionType === 'move')
      for (const destination of affordance.destinations ?? []) {
        actions.push({
          id: 'move:' + destination.locationId,
          label: '前往 ' + destination.name,
          action: { actionType: 'move', parameters: { locationId: destination.locationId } },
          kind: 'move',
          target: { kind: 'location', id: destination.locationId, name: destination.name },
        })
      }
    if (affordance.actionType === 'interact')
      for (const option of affordance.interactions ?? []) {
        if (!option.targetRef || !option.definitionRef || typeof option.bindingId !== 'string') continue
        const definition = option.definitionRef as WorldJsonObject
        if (typeof definition.id !== 'string') continue
        const local = isActivityControl(definition.id, option.bindingId)
        const inputs = playerInputs(option as WorldJsonObject)
        const target = option.targetRef as WorldJsonObject
        const action: HostAction = {
          actionType: 'interact',
          parameters: {
            targetRef: structuredClone(option.targetRef),
            definitionRef: structuredClone(option.definitionRef),
            bindingId: option.bindingId,
            arguments: structuredClone(option.arguments ?? {}),
          },
        }
        const args = action.parameters.arguments as WorldJsonObject
        const targetName = state.actionNames?.[String(target.id)] ?? String(target.id)
        const recipient =
          typeof args.recipientId === 'string' ? (state.actionNames?.[args.recipientId] ?? args.recipientId) : undefined
        // Ordinary gameplay offers can distinguish multiple choices on one target without a UI hint.
        // Keep the author's binding label first, and the target fallback for unnamed entity bindings.
        const offerLabel = typeof option.label === 'string' && option.label.trim() ? option.label : undefined
        const ui = option.ui as WorldJsonObject | undefined
        const binding = option.activityBinding as WorldJsonObject | undefined
        const source = typeof binding?.sourceBinding === 'string' ? binding.sourceBinding : option.bindingId
        // The same spelling can name an ordinary gift. Only the installed status projection owns this UI.
        const status = definition.id.startsWith('status:') && (source === 'status' || source.startsWith('statusctx:'))
        const authored = typeof binding?.label === 'string' ? binding.label : state.actionLabels?.[source]
        const label = ui
          ? String(option.label ?? ui.label ?? definition.id)
          : local || status || definition.id === 'experiment:message'
            ? String(option.label ?? definition.id)
            : (authored ?? offerLabel ?? '与 ' + targetName + ' 互动') +
              (recipient === undefined ? '' : '（给 ' + recipient + '）')
        const targetId = String(target.id)
        const characterArguments = (
          Array.isArray(ui?.characterArguments)
            ? (ui.characterArguments as string[])
            : (state.characterArguments?.[definition.id] ?? [])
        ).filter(key => Object.hasOwn((inputs?.properties ?? {}) as WorldJsonObject, key))
        actions.push({
          id: optionId(action),
          label,
          action,
          kind: local ? 'activity' : 'interact',
          ...(status ? { statusOperation: true as const } : {}),
          // A status operation acts as the player; whom it touches, if anyone, is one of its inputs.
          ...(typeof ui?.group === 'string' ? { group: ui.group } : {}),
          ...(typeof binding?.key === 'string' && typeof binding.id === 'string'
            ? { activityBinding: { key: binding.key, id: binding.id } }
            : {}),
          target: ui
            ? {
                kind:
                  typeof ui.targetKind === 'string'
                    ? ui.targetKind
                    : target.kind === 'entity'
                      ? 'item'
                      : String(target.kind),
                id: targetId,
                name: name(targetId),
              }
            : local && running
              ? activityTarget(running)
              : status && target.kind !== 'entity'
                ? { kind: 'self', id: targetId, name: state.world.playerName }
                : { kind: target.kind === 'character' ? 'character' : 'item', id: targetId, name: name(targetId) },
          ...(inputs ? { argumentSchema: inputs } : {}),
          ...(option.messageAttachment === true ? { messageAttachment: true } : {}),
          ...(characterArguments.length ? { characterArguments } : {}),
        })
      }
  }
  for (const { occurrenceId, operation, label } of state.boardChoices ?? []) {
    const action: HostAction = {
      actionType: 'interact',
      parameters: { definitionRef: { id: 'host:notice-board', version: 1 }, occurrenceId, operation },
    }
    actions.push({
      id: optionId(action),
      label,
      action,
      kind: 'interact',
      target: { kind: 'item', id: occurrenceId, name: '告示栏' },
    })
  }
  const activities = state.activities ?? (state.activity ? [state.activity] : [])
  const foreground = activities.some(activity => (activity.game as WorldJsonObject | undefined)?.active === true)
  for (const activity of activities) {
    if (activity.waitingForChild === true) continue
    const active = (activity.game as WorldJsonObject | undefined)?.active === true
    if (!active && foreground) continue
    // The host checks the author's start conditions against its current snapshot.
    if (!active && activity.suspended !== true && activity.manualStart === false) continue
    const quick =
      !active && activity.suspended !== true && Array.isArray(activity.quickOperations)
        ? (activity.quickOperations as WorldJsonObject[])
        : []
    if (quick.length) {
      // One-click operations replace the start entry; the host starts and applies them in one player action.
      for (const option of quick) {
        const action: HostAction = {
          actionType: 'interact',
          parameters: {
            definitionRef: { id: 'host:activity-quick', version: 1 },
            activityKey: String(activity.activityKey),
            operation: String(option.id),
          },
        }
        actions.push({
          id: optionId(action),
          label: String(option.label),
          action,
          kind: 'activity',
          target: activityTarget(activity),
        })
      }
      continue
    }
    if (active && typeof activity.handoffLabel === 'string') {
      const action: HostAction = {
        actionType: 'interact',
        parameters: {
          definitionRef: { id: 'host:activity-handoff', version: 1 },
          activityKey: String(activity.activityKey),
          previousId: activity.id!,
          previousRevision: activity.revision!,
        },
      }
      actions.push({
        id: optionId(action),
        label: activity.handoffLabel,
        action,
        kind: 'activity',
        target: activityTarget(activity),
      })
    }
    const operation = active ? 'suspend' : activity.suspended === true ? 'resume' : 'start'
    const action: HostAction = {
      actionType: 'interact',
      parameters: {
        definitionRef: { id: 'host:activity-' + operation, version: 1 },
        ...(activity.activityKey === undefined ? {} : { activityKey: activity.activityKey }),
        previousId: activity.id ?? null,
        previousRevision: activity.revision ?? 0,
      },
    }
    const selection = operation === 'start' ? (activity.participantSelection as WorldJsonObject | undefined) : undefined
    const blocked = Array.isArray(activity.blockedControls) ? activity.blockedControls : []
    if (!blocked.includes(operation))
      actions.push({
        id: optionId(action),
        label: { suspend: '暂停 ', resume: '继续 ', start: '开始 ' }[operation] + activity.title,
        action,
        // Starting one is an invitation inside the story; pausing and resuming manage it from outside.
        kind: operation === 'start' ? 'activity' : 'manage',
        target: activityTarget(activity),
        ...(selection
          ? {
              participantSelection: structuredClone(selection) as unknown as NonNullable<
                PlayerView['actions'][number]['participantSelection']
              >,
            }
          : {}),
      })
    if (activity.suspended === true && !blocked.includes('abandon')) {
      const abandon: HostAction = {
        ...action,
        parameters: { ...action.parameters, definitionRef: { id: 'host:activity-abandon', version: 1 } },
      }
      actions.push({
        id: optionId(abandon),
        label: '放弃 ' + activity.title,
        action: abandon,
        kind: 'manage',
        target: activityTarget(activity),
      })
    }
  }
  // Letting a round pass: no target, and a fixed id so a frontend can give it a place of its own.
  if (state.canWait) actions.push({ id: 'wait', label: '静观', action: WAIT_ACTION, kind: 'interact' })
  const background = state.busy && state.background === true
  const activityGame = state.activity?.game as WorldJsonObject | undefined
  const expressionPolicy = activityGame?.active ? (state.activity?.policy as WorldJsonObject | undefined) : undefined
  if (
    activityGame?.active &&
    (state.activityStepLimit || activityGame.turn !== (state.activity!.participants as string[])[0])
  ) {
    const action: HostAction = {
      actionType: 'interact',
      parameters: {
        definitionRef: { id: 'host:activity-retry', version: 1 },
        previousId: state.activity!.id!,
        previousRevision: state.activity!.revision!,
      },
    }
    actions.push({
      id: optionId(action),
      label: state.activityStepLimit ? '继续日程' : '再次请求角色处理',
      action,
      kind: state.activityStepLimit ? 'activity' : 'manage',
      target: activityTarget(state.activity!),
    })
  }
  return {
    activityStage: (() => {
      const current = state.activity
      const stages = (state.gameplay ?? []).flatMap(row =>
        row.view.stage ? [{ ...row.view.stage, moduleId: row.moduleId }] : [],
      )
      const matching = stages.filter(
        stage =>
          current &&
          (current.game as WorldJsonObject)?.active &&
          !current.suspended &&
          stage.activityId === current.id &&
          stage.activityKey === current.activityKey &&
          stage.revision === current.revision,
      )
      return matching.length === 1 ? structuredClone(matching[0]!) : null
    })(),
    expression: {
      speech:
        expressionPolicy?.speech === 'none' ? 'none' : expressionPolicy?.speech === 'choices' ? 'choices' : 'free',
      speechChoices: Array.isArray(expressionPolicy?.speechChoices)
        ? expressionPolicy.speechChoices.filter((value): value is string => typeof value === 'string')
        : [],
      narration: expressionPolicy?.narration !== false,
    },
    ...(state.activity
      ? {
          activity: {
            ...(running &&
            typeof running.id === 'string' &&
            typeof running.activityKey === 'string' &&
            typeof running.revision === 'number'
              ? { key: running.activityKey, id: running.id, revision: running.revision }
              : {}),
            title: String(state.activity.title),
            active: activityGame?.active === true,
            phase: String(activityGame?.phase ?? 'not-started'),
            public: structuredClone(activityGame?.public ?? {}) as WorldJsonObject,
            // The host state is already scoped to the player, so this is the player's own record only.
            private: structuredClone(activityGame?.private ?? {}) as WorldJsonObject,
          },
        }
      : {}),
    ...(state.activities
      ? {
          activities: state.activities.map(activity => {
            const game = activity.game as WorldJsonObject | undefined
            return {
              key: String(activity.activityKey),
              title: String(activity.title),
              active: game?.active === true,
              suspended: activity.suspended === true,
              phase: String(game?.phase ?? 'not-started'),
              public: structuredClone(game?.public ?? {}) as WorldJsonObject,
              private: structuredClone(game?.private ?? {}) as WorldJsonObject,
            }
          }),
        }
      : {}),
    game: { title: state.world.title },
    player: { name: state.world.playerName },
    scene: state.world.currentScene
      ? {
          ...(state.world.currentScene.locationId === undefined
            ? {}
            : { locationId: state.world.currentScene.locationId }),
          ...(state.world.currentScene.changedAt === undefined
            ? {}
            : { changedAt: state.world.currentScene.changedAt }),
          locationName: state.world.currentScene.locationName,
          visibleCharacters: [...state.world.currentScene.presentNpcNames],
          recipients: (state.world.currentScene.recipients ?? []).map(({ id, name }) => ({ id, name })),
        }
      : null,
    // Off-scene work stays invisible: the player sees an idle scene and acting cancels that work.
    ...(state.playerFeedback
      ? {
          feedback: background
            ? { phase: '可以输入', message: state.playerFeedback.message }
            : structuredClone(state.playerFeedback),
        }
      : {}),
    status: state.busy && !background ? 'busy' : state.error ? 'error' : state.paused ? 'paused' : 'ready',
    ...(state.externalCapabilityNotice ? { externalCapabilityNotice: state.externalCapabilityNotice } : {}),
    ...(state.canInterrupt === undefined || background ? {} : { canInterrupt: state.canInterrupt }),
    ...(state.busy && !background && state.responders?.length ? { responders: [...state.responders] } : {}),
    panels: (state.gameplay ?? []).flatMap(module =>
      (module.view.panels ?? []).map(panel => ({ ...structuredClone(panel), id: module.moduleId + '/' + panel.id })),
    ),
    pluginControls: [
      ...(state.pacing
        ? [
            {
              id: 'runtime:pacing',
              kind: 'boolean' as const,
              label: '剧情节奏',
              value: state.pacing.enabled,
              scope: 'runtime' as const,
              description: '调整小插曲与剧情疏密，从下一轮起生效；保存在当前故事线的游玩偏好中。',
            },
          ]
        : []),
      ...(state.gameplay ?? []).flatMap(module =>
        (module.view.controls ?? []).map(control => {
          const options = actions.filter(
            action =>
              (action.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === control.operation.id,
          )
          const option = options[0]
          const available =
            options.length === 1 &&
            Object.hasOwn((option?.argumentSchema?.properties ?? {}) as WorldJsonObject, control.operation.argument) &&
            ((option?.argumentSchema?.required ?? []) as string[]).every(key => key === control.operation.argument)
          const { operation: _operation, ...display } = control
          return {
            ...structuredClone(display),
            id: module.moduleId + '/' + control.id,
            scope: 'world' as const,
            disabled: control.disabled === true || !available,
          }
        }),
      ),
    ],
    ...(state.playerSettings
      ? {
          settings: {
            inputCharacters: state.playerSettings.inputCharacters,
            reading: {
              fontSize: state.playerSettings.reading.fontSize,
              lineHeight: state.playerSettings.reading.lineHeight,
              autoFollow: state.playerSettings.reading.autoFollow,
              ...(state.playerSettings.reading.playView ? { playView: state.playerSettings.reading.playView } : {}),
              ...(state.playerSettings.reading.autoSpeed === undefined
                ? {}
                : { autoSpeed: state.playerSettings.reading.autoSpeed }),
            },
            ...(state.playerSettings.appearance ? { appearance: state.playerSettings.appearance } : {}),
            ...(state.playerSettings.audio
              ? {
                  audio: {
                    volume: state.playerSettings.audio.volume,
                    muted: state.playerSettings.audio.muted,
                    voiceEnabled: state.playerSettings.audio.voiceEnabled,
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(state.tailRound ? { tailRound: state.tailRound } : {}),
    ...(state.statusBar
      ? {
          statusBar: state.statusBar.map(
            ({ key, label, holderId, holderName, self, value, valueText, current, pinned }) => ({
              key,
              label,
              holderId,
              ...(holderName === undefined ? {} : { holderName }),
              ...(self === true ? { self } : {}),
              value,
              ...(valueText === undefined ? {} : { valueText }),
              current,
              ...(pinned === true ? { pinned } : {}),
            }),
          ),
        }
      : {}),
    ...(state.statusTruth?.length
      ? {
          statusTruth: state.statusTruth.map(({ key, label, holderId, holderName, self, value }) => ({
            key,
            label,
            holderId,
            ...(holderName === undefined ? {} : { holderName }),
            ...(self === true ? { self } : {}),
            value,
          })),
        }
      : {}),
    ...(state.logicalTime !== undefined && state.logicalTime > 0 ? { logicalTime: state.logicalTime } : {}),
    items: (state.items ?? []).map(item => ({ ...item })),
    ...(state.components?.length
      ? {
          components: state.components.map(({ target, key, label, value, current }) => ({
            target: { kind: target.kind, id: target.id },
            key,
            ...(label === undefined ? {} : { label }),
            value,
            ...(current === undefined ? {} : { current }),
          })),
        }
      : {}),
    ...(state.messages?.length ? { messages: state.messages } : {}),
    history: projectPlayerHistory(state.transcript),
    actions,
  }
}
type PendingInput = {
  readonly actionId: string
  committed: boolean
  steps?: readonly PlayerActionStep[]
}

function receipt(input: PendingInput): PlayerActionReceipt | undefined {
  if (!input.steps) return
  return { actionId: input.actionId, committed: input.committed, steps: input.steps }
}

function withReceipt(view: PlayerView, input: PendingInput): PlayerView {
  const value = receipt(input)
  return value ? { ...view, actionReceipt: value } : view
}

function fingerprintOf(request: FrontendActionRequest) {
  return Buffer.from(
    canonicalizeWorldJson({ operation: request.operation, payload: request.payload as WorldJsonObject }),
  ).toString('utf8')
}

type FrontendActionEntry = {
  fingerprint: string
  result: Promise<PlayerView> | undefined
  progress: PendingInput
  outcome?:
    | { state: 'complete'; committed: boolean; reply: Pick<PlayerView, 'status' | 'feedback'> }
    | { state: 'failed'; committed: boolean; failure: { retryable: boolean; message?: string } }
}

/** Per-running-session deduplication, including in-flight and failed results. Never evicts IDs. */
export class FrontendActions {
  #requests = new Map<string, FrontendActionEntry>()
  #input: PendingInput | undefined
  constructor(readonly runtime: HostRuntime) {}
  actionResult(actionId: string) {
    const request = this.#requests.get(actionId)
    if (!request) return { state: 'missing' as const }
    const current = receipt(request.progress)
    return request.outcome
      ? { ...request.outcome, ...(current && { steps: current.steps }) }
      : {
          state: 'pending' as const,
          ...(current
            ? { committed: current.committed, steps: current.steps }
            : request.progress.committed && { committed: true }),
        }
  }
  receiptFor(request: FrontendActionRequest) {
    const entry = this.#requests.get(request.actionId)
    if (entry?.fingerprint === fingerprintOf(request)) return receipt(entry.progress)
    return undefined
  }
  async view(): Promise<PlayerView> {
    const input = this.#input,
      committed = input?.committed === true
    const state = await this.runtime.state()
    const view = projectPlayerView(state)
    // The callback belongs to this input, while interruptibility belongs to the current world phase.
    if (committed && input === this.#input && state.canInterrupt)
      view.inputProgress = { actionId: input.actionId, committed: true }
    return input && input === this.#input ? withReceipt(view, input) : view
  }
  perform(request: FrontendActionRequest, policy?: { storyOnly: true; stillBound(): boolean }): Promise<PlayerView> {
    if (policy?.storyOnly && request.operation !== 'speak' && request.operation !== 'perform')
      throw new TypeError('只允许故事内玩家操作')
    const fingerprint = fingerprintOf(request)
    const previous = this.#requests.get(request.actionId)
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new TypeError('同一 actionId 不能对应不同操作')
      return (previous.result ?? Promise.resolve()).then(async () => withReceipt(await this.view(), previous.progress))
    }
    if (this.#requests.size >= 4096) throw new RangeError('本会话操作数量达到上限，请保存后重新启动')
    const input: PendingInput = { actionId: request.actionId, committed: false }
    if (request.operation === 'speak' || request.operation === 'perform') this.#input = input
    const checkScope = () => {
      if (policy && !policy.stillBound()) throw new TypeError('玩家授权已失效')
    }
    let kinds: readonly PlayerActionStep['kind'][] =
      request.operation === 'speak'
        ? ['speech']
        : request.payload.say === undefined
          ? ['action']
          : request.payload.order === 'after'
            ? ['action', 'speech']
            : ['speech', 'action']
    const onCommitted: PlayerInputProgress = () => {
      if (!input.steps) input.committed = true
    }
    onCommitted.step = (index, status) => {
      input.steps = kinds.map((kind, i) => ({
        kind,
        status: i === index ? status : (input.steps?.[i]?.status ?? 'not_attempted'),
      }))
      input.committed = input.steps.some(step => step.status === 'committed')
    }
    const result = Promise.resolve()
      .then(async () => {
        if (request.operation === 'setPluginControl') {
          const state = await this.runtime.state(),
            view = projectPlayerView(state)
          const control = view.pluginControls?.find(row => row.id === request.payload.id)
          const value = request.payload.value
          if (!control || control.disabled) throw new TypeError('此玩法设置当前不可用，请刷新后重试')
          if (
            control.kind === 'boolean'
              ? typeof value !== 'boolean'
              : typeof value !== 'string' || !control.options.some(option => option.value === value)
          )
            throw new TypeError('玩法设置的值不在允许范围内')
          if (control.scope === 'runtime') {
            if (control.id !== 'runtime:pacing' || !this.runtime.setPacing) throw new TypeError('运行偏好不可用')
            return projectPlayerView(await this.runtime.setPacing(value as boolean))
          }
          const definition = state.gameplay
            ?.flatMap(module =>
              (module.view.controls ?? []).filter(row => module.moduleId + '/' + row.id === control.id),
            )
            .at(0)
          const options = view.actions.filter(
            row =>
              (row.action.parameters.definitionRef as WorldJsonObject | undefined)?.id === definition?.operation.id,
          )
          if (!definition || options.length !== 1) throw new TypeError('设置操作当前不可用')
          // Reuse the current-offer checks and the formal action path below.
          request = {
            ...request,
            operation: 'perform',
            payload: {
              optionId: options[0]!.id,
              arguments: { [definition.operation.argument]: value },
            },
          }
        }
        if (request.operation === 'cancelRegeneration') {
          if (!this.runtime.cancelRegeneration) throw new TypeError('取消不可用')
          return projectPlayerView(await this.runtime.cancelRegeneration())
        }
        if (request.operation === 'selectCandidate') {
          if (!this.runtime.selectCandidate) throw new TypeError('候选切换不可用')
          return projectPlayerView(
            await this.runtime.selectCandidate(
              request.payload.tailId as string,
              request.payload.candidateId as string,
              request.actionId,
            ),
          )
        }
        if (request.operation === 'regenerate') {
          if (!this.runtime.regenerate) throw new TypeError('重新生成不可用')
          return projectPlayerView(await this.runtime.regenerate(request.payload.tailId as string, request.actionId))
        }
        const visible = async () => projectPlayerView(await this.runtime.state()).scene?.recipients ?? []
        const checkRecipients = async (recipients: readonly unknown[] | undefined) => {
          if (!recipients?.length) return
          const present = await visible()
          if (recipients.some(id => !present.some(character => character.id === id)))
            throw new TypeError('接收对象已不在当前可见场景，请重新选择')
        }
        if (request.operation === 'speak') {
          await checkRecipients(request.payload.addresseeIds as string[] | undefined)
          const speech = request.payload.text as string
          // Store ordinary speech verbatim. The command envelope also escapes tabs and line breaks
          // that are valid in a line of dialogue but cannot appear in the raw input protocol.
          const text =
            speech.trimStart().startsWith('/') ||
            /[\t\n]/u.test(speech) ||
            Object.hasOwn(request.payload, 'narration') ||
            Object.hasOwn(request.payload, 'scope')
              ? '/act speak ' + JSON.stringify(request.payload)
              : speech
          checkScope()
          return projectPlayerView(await this.runtime.submit(text, request.actionId, onCommitted))
        }
        const view = projectPlayerView(await this.runtime.state())
        const option = view.actions.find(a => a.id === request.payload.optionId)
        if (!option || !this.runtime.perform || (policy?.storyOnly && option.kind === 'manage'))
          throw new TypeError('该操作不在玩家当前可用操作中')
        const selected = request.payload.npcIds as string[] | undefined,
          selection = option.participantSelection
        if (selection) {
          if (
            !selected ||
            selected.length < selection.min ||
            selected.length > selection.max ||
            selected.some(id => !selection.candidates.some(candidate => candidate.id === id))
          )
            throw new TypeError('请选择当前可用的活动参与者')
        } else if (selected !== undefined) throw new TypeError('此操作不接受参与者选择')
        let action: HostAction = selection
          ? { ...option.action, parameters: { ...option.action.parameters, startParameters: { npcIds: selected! } } }
          : option.action
        // Player inputs fill only the offer's open fields; the rules still check them against the full schema.
        const supplied = request.payload.arguments as WorldJsonObject | undefined
        if (supplied !== undefined) {
          const open = option.argumentSchema?.properties as WorldJsonObject | undefined
          if (!open) throw new TypeError('此操作不接受参数')
          if (Object.keys(supplied).some(key => !Object.hasOwn(open, key)))
            throw new TypeError('行动参数不在可填写范围内')
          await checkRecipients(option.characterArguments?.map(key => supplied[key]).filter(id => id !== undefined))
          const fixed = action.parameters.arguments as WorldJsonObject
          action = { ...action, parameters: { ...action.parameters, arguments: { ...supplied, ...fixed } } }
        }
        if ((action.parameters.definitionRef as WorldJsonObject | undefined)?.id === 'host:activity-quick')
          kinds = ['action', 'action']
        const say = request.payload.say as WorldJsonObject | undefined
        if (say !== undefined) await checkRecipients(say.addresseeIds as string[] | undefined)
        checkScope()
        if (say === undefined)
          return projectPlayerView(await this.runtime.perform(action, undefined, request.actionId, onCommitted))
        const order = request.payload.order === 'after' ? 'after' : 'before'
        return projectPlayerView(
          await this.runtime.perform(action, { speech: say, order }, request.actionId, onCommitted),
        )
      })
      .then(view => withReceipt(view, input))
      .finally(() => {
        if (this.#input === input) this.#input = undefined
      })
    const entry: FrontendActionEntry = { fingerprint, result, progress: input }
    this.#requests.set(request.actionId, entry)
    // Only return the original operation's outcome. World and transcript data must be read from the current view.
    void result.then(
      ({ status, feedback }) => {
        // A fulfilled promise would pin a separate copy of the entire history for each action.
        entry.result = undefined
        entry.outcome = {
          state: 'complete',
          committed: input.committed,
          reply: { status, ...(feedback && { feedback }) },
        }
      },
      error => {
        const invalid = error instanceof TypeError || error instanceof RangeError
        const external = error instanceof ExternalResultUnknownError
        // A replacement Host can report a dispatch without the optional progress callback.
        if (external && !input.steps && !input.committed) {
          const action = kinds.indexOf('action')
          input.steps = kinds.map((kind, i) => ({
            kind,
            status: action >= 0 && i > action ? 'not_attempted' : 'unknown',
          }))
        }
        entry.outcome = {
          state: 'failed',
          committed: input.committed,
          failure: {
            retryable:
              !external && !invalid && !input.committed && !input.steps?.some(step => step.status === 'unknown'),
            ...(external ? { message: error.publicMessage } : invalid ? { message: error.message } : {}),
          },
        }
      },
    )
    return result
  }
}
