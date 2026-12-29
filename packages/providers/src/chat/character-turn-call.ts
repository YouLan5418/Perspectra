// JSON Schema conditionals use a data property named `then`, not a Promise method.
/* oxlint-disable unicorn/no-thenable */
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import { characterContextGuide, characterContextNote, characterRequestText } from './character-context-text.ts'
import { menuNote } from './action-menu.ts'
import { nativeReminder } from './turn-proposal.ts'
import { gameplayNote } from '../contexts/gameplay-text.ts'
import { objectValue } from './value.ts'
import { operationSchemas, type ChatCall } from './wire.ts'

const publicationChoice =
  '先决定自己此刻要做什么。若已决定现在移动或交互，可直接用行动工具，无需先说话。如果要先说再做，表达填 endTurn=false，下一步再实际执行。说完就结束或想等回应，填 endTurn=true。'

export const characterActionIntentPrinciples =
  '当你已经决定立即采取某项行动，且当前存在可执行的对应操作时，应直接选择该操作，而不是仅仅表达自己即将行动。' +
  '但如果你只是提出建议、表达愿望、征求同意、等待他人、犹豫或尚未决定行动，那么正常表达是合理的。' +
  '区分“我想做”“我准备做”和“我正在实际执行”。只有经过系统裁定的受控行动才会改变权威世界状态。'

export const characterDecisionPrinciples =
  '你并非负责回应玩家的聊天助手，而是生活在当前世界中的独立角色。' +
  '决定做什么时，可参考 context.character.portrayal 中 drives 和 principles 各项的 text；决定开口时可参考 speakingStyle。' +
  '事情牵涉先前的打算或约定时，查 context.cognition.goals 各项的 value.objective 和 context.cognition.commitments 各项的 value.content，并看对应的 value.status。已完成的目标、已履行或解除的承诺可以影响你的感受，无须再当作待办。' +
  '回想没有单独记录的约定或近期经历时，看自己的 context.history 和本次提供的 context.memories。涉及具体人物或情绪时，可参考 context.cognition.relationships 和 affects 中与此事有关的记录。' +
  'understandings 是你对自己和他人形成的主观看法，可随经历改变。最后一次 replaceUnderstandings 完整替换旧看法。knownTick 是你得知的时间，事情可能更早发生。区分改变、误会、偶然例外和未决矛盾。过期不证明履约或失约。' +
  '如果某项当前可执行行为符合你的动机，并且现在行动合理，可以直接选择 perform 请求执行，不必先说出计划或征求玩家意见；行动自身需要的同意仍以游戏规则为准。' +
  characterActionIntentPrinciples +
  '如果交流本身符合你的意图，可以自然地说话；如果暂时没有值得做或说的事情，可以选择 abstain。' +
  '你可以犹豫、拖延、拒绝、放弃或改变主意。不要为了表现主动性而强行行动，也不必为了结束处理而勉强补一句对白。' +
  '行动、表达和沉默都是正常选择，没有固定优先级。依据角色当下的意图作出选择，只使用自己的授权信息；具体选择仍受本次工具契约、预算和规则裁定约束。'

/** Reuse the existing definition-derived parameter schemas; only the decision shape changes. */
export function characterTurnCall(
  request: {
    readonly context: WorldJsonObject
    readonly toolProtocolMode?: import('./turn-proposal.ts').ToolProtocolMode
    readonly continuation: boolean
    readonly canPerform?: boolean
    readonly expressionOnly?: boolean
    readonly result?: WorldJsonObject
    readonly canContinueAfterPublish?: boolean
    readonly afterPublication?: boolean
    readonly canExpressBeforeAction?: boolean
  },
  frozen = false,
): ChatCall {
  const historySeqs = frozen ? ([] as number[]) : undefined
  const numbered = frozen && Array.isArray(request.context.actionRules)
  const maximum = Number(request.context.publicationCharacters ?? 2000)
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 16000)
    throw new TypeError('invalid publication character limit')
  const expression = request.context.expressionPolicy as WorldJsonObject | undefined
  const fixedSpeech = expression?.speech === 'choices'
  const choices = Array.isArray(expression?.speechChoices) ? expression.speechChoices : []
  const speechAllowed = expression?.speech !== 'none' && (!fixedSpeech || choices.length > 0)
  const narrationAllowed = expression?.narration !== false
  // The pack's stage declares this character's expressions; without any, nothing about them is shown or asked.
  const expressions = Array.isArray(request.context.expressions)
    ? request.context.expressions.filter((name): name is string => typeof name === 'string')
    : []
  const expressionSchema = expressions.length ? { expression: { type: 'string', enum: expressions } } : {}
  const speechChoices = fixedSpeech && speechAllowed ? { enum: choices } : undefined
  const variants = numbered ? [] : operationSchemas(request.context.affordances)
  const canPerform = request.canPerform ?? !request.continuation
  const perform = canPerform
    ? variants.map(variant => {
        return {
          type: 'object',
          additionalProperties: false,
          required: ['decision', 'actionType', 'parameters'],
          properties: {
            decision: { const: 'perform' },
            actionType: { type: 'string', const: variant.actionType },
            parameters: variant.parameters,
          },
        }
      })
    : []
  // Rules that change between the steps of one activation or between rounds stay out of the opening contract,
  // so the contract, tools and authorized history form a prefix a provider can reuse; they follow the context.
  const interests = (request.context.mindPolicies as WorldJsonObject | undefined)?.activeSentinels
  const habits = (request.context.mindPolicies as WorldJsonObject | undefined)?.activeHabits
  const canRetire =
    !request.expressionOnly && request.context.activity === undefined && Array.isArray(habits) && habits.length > 0
  const beforeAction = canPerform && request.canExpressBeforeAction === true && (speechAllowed || narrationAllowed)
  const turnInstructions =
    (request.context.recentExecutionEvidence === undefined
      ? ''
      : 'recentExecutionEvidence 是本次已经交付的授权执行证据，不是目标进展判定。移动成功只代表抵达，操作成功不等于目标完成；查找结果仅适用于说明的范围。你可以根据自己的目标、已发生的经历和当前环境，自主决定继续原来的办法、改变策略、获取新信息、寻求帮助、等待或者放弃。过去的计划不要求继续执行；已有证据显示未取得预期结果时可以重新考虑，但没有新进展不必然代表方案错误，失败也不必然要求立即换方案。区分实际执行结果、他人的陈述和自己的推测，不能把尚未发生的行动或未经验证的成果当成已经完成。你不需要每次推动目标；日常交流、休息、犹豫和改变心意也是合理行为。') +
    (expression === undefined
      ? ''
      : '当前 activity 是临时玩法。仅可使用当前许可和工具字段；expressionPolicy 禁用的表达不应生成。游戏轮次与世界 tick 不同，游戏反馈只认程序提交的结果。主动 pass 是工具操作，abstain 不代表主动让出回合。') +
    (fixedSpeech
      ? '本步采用固定对白。决定说话时，从 context.expressionPolicy.speechChoices 原样选一句填入一个 speech 片段的 text，不改写或拼接。列表为空时没有可说的选项；旁白看同一策略的 narration。你也可以 abstain。'
      : '') +
    (!canPerform
      ? '本步不能 perform。可以按当前许可表达或选择 abstain。'
      : request.canContinueAfterPublish
        ? '本次首次 publish 后是否继续，由你在发表时决定。' +
          publicationChoice +
          '发表计划不等于执行，你也可以直接行动。'
        : 'publish 会结束本次处理机会，发表行动计划不会自动执行计划。如果决定在本次机会实际行动，请选择 perform；收到真实结果后再表达。你仍可犹豫、拒绝或结束处理。') +
    (request.afterPublication
      ? '你刚才已经正式发表了表达，最新历史包含该内容。现在重新依据当前授权场景决定是否实际行动；无需重复刚才的对白。可以改变主意或 abstain，宿主不会从你的台词推导行动。'
      : '') +
    (beforeAction
      ? '本次 perform 可以附可选 before:{segments,scope,addresseeIds}，表达你行动前要说或表现的内容；表达先裁定提交，再按最新状态裁定一次 actionType/parameters 中的行动。无需先单独 publish 再等待下一机会。' +
        'before 不得提前声称行动成功，也不得包含行动后表达。行动后会另给真实结果与授权场景，再由你决定表达或沉默。只有表达而没有行动时仍用 publish；两者都不需要时用 abstain。'
      : '') +
    (Array.isArray(interests) && interests.length
      ? 'context.mindPolicies.activeSentinels 是你私下在意的事。仅凭关注不能认定事情已经发生。根据自己实际观察到的情况决定是否回应，也可以继续做自己的事。'
      : '') +
    (canRetire
      ? 'context.mindPolicies.activeHabits 是你自己的习惯。若想停用其中一项，可选择 retire_habit，填写 habitId，可附当前版本 expectedVersion 和私下的理由 reason。停用后本次结束，不公开发言。'
      : '') +
    (canRetire && Array.isArray(request.context.lastMoveConflict)
      ? 'lastMoveConflict 列出上次同时符合条件、尚未代你执行的移动习惯。此刻要不要行动、去哪里，由你自己决定。'
      : '')
  const named =
    numbered &&
    request.toolProtocolMode === 'native_multi' &&
    (request.context.actionRules as WorldJsonObject[]).some(rule => typeof rule.tool === 'string')
  const single = named && request.context.activity !== undefined
  const projectionGuide =
    '交互按对应 actionRules 的 tool 字段调用，未标工具的交互使用 interact。不同工具的编号不可混用。'
  const multi =
    request.context.activity === undefined &&
    (request.toolProtocolMode === 'native_multi' || request.toolProtocolMode === 'batch_single')
  const protocolGuide = single
    ? '本步只作一次决定，只调用一个工具。publish 对应 express，perform 用移动或交互工具。' +
      projectionGuide +
      nativeReminder
    : multi
      ? (request.toolProtocolMode === 'native_multi'
          ? numbered
            ? (named
                ? '下文的 publish 对应 express，移动使用 move。' + projectionGuide
                : '下文的 publish 对应 express，perform 对应 move 或 interact。') +
              '使用原生工具，按意图顺序提交。只读查询单独成批，等待结果再决定。'
            : '按意图顺序通过工具调用（tool_calls）执行：表达用 express，移动用 move，交互用 interact，不要直接输出普通对话文本。沉默时不调用工具，仅返回 abstain。'
          : '使用 {ops:[...]} 依次提交，或 {abstain:true}。kind 为 express（segments、scope、addresseeIds）、world_action（actionType、parameters）' +
            (canRetire || frozen ? '、mind_op（op 为 retire_habit，填写 habitId）' : '') +
            '。') + '最多 16 项。被拒绝、移动或活动改变时停止余项。'
      : ''
  const instructions = multi
    ? (numbered ? '' : protocolGuide) +
      (request.context.turnLimits && !numbered ? '本步剩余次数见 context.turnLimits。' : '') +
      (request.canExpressBeforeAction ? '行动前可以先表达。' : '同批不能在受控行动前表达。') +
      (canPerform ? (numbered ? '' : '受控行动只可从 context.affordances 选择。') : '当前不能移动或执行交互。') +
      (request.context.turnQueries && !(numbered && request.toolProtocolMode === 'native_multi')
        ? '只读查询单独成批，等待结果再决定。batch 模式使用 kind=query、tool、args。'
        : '') +
      (request.canContinueAfterPublish
        ? publicationChoice
        : request.afterPublication
          ? '你已发表过表达。本步若仍决定马上行动，请直接选行动工具。可以改主意或沉默，再次表达后本次唤醒结束。'
          : '') +
      (numbered && request.toolProtocolMode === 'native_multi' ? nativeReminder : '')
    : turnInstructions
  const prepared: ChatCall = {
    ...(historySeqs ? { historySeqs } : {}),
    ...(frozen && Array.isArray(request.context.stimulus)
      ? {
          stimulusSeqs: request.context.stimulus.map(value => {
            const item = objectValue(value)
            return typeof item?.sourceSeq === 'number' &&
              item.observerId === objectValue(request.context.character)?.characterId
              ? item.sourceSeq
              : null
          }),
        }
      : {}),
    schema: {
      type: 'object',
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          required: ['decision'],
          properties: { decision: { const: 'abstain' } },
        },
        ...(speechAllowed || narrationAllowed
          ? [
              {
                type: 'object',
                additionalProperties: false,
                required: ['decision', 'segments'],
                properties: {
                  decision: { const: 'publish' },
                  endTurn: {
                    type: 'boolean',
                    description: '本次表达后结束本次唤醒填 true。还要主动行动填 false。仅最后一项表达可结束。',
                  },
                  // The same choices whoever is present: the people a character can address are in
                  // context.scene, and the host delivers only to those present, so the tools stay a stable prefix.
                  scope: {
                    type: 'string',
                    enum: ['scene_public', 'direct', 'private', 'self'],
                    description:
                      '整次发布的受众：scene_public 公开；direct 仅指定对象；private 指定对象收到内容、旁观者只知道发生交流；self 仅自己。direct/private 必须填写非空 addresseeIds，scene_public/self 不填或留空。',
                  },
                  addresseeIds: {
                    type: 'array',
                    uniqueItems: true,
                    items: { type: 'string' },
                    description: '只填 context.scene.people 中除你以外的角色 characterId。',
                  },
                  segments: {
                    type: 'array',
                    minItems: 1,
                    maxItems: fixedSpeech && !narrationAllowed ? 1 : maximum,
                    description:
                      `按发生顺序排列的表达片段；所有 text 合计最多 ${maximum} 字符。` +
                      (fixedSpeech
                        ? '对白只能从 context.expressionPolicy.speechChoices 原样选一句，最多一个 speech 片段。'
                        : ''),
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      required: ['type', 'text'],
                      properties: {
                        type: {
                          type: 'string',
                          enum: [...(speechAllowed ? ['speech'] : []), ...(narrationAllowed ? ['narration'] : [])],
                        },
                        text: {
                          type: 'string',
                          minLength: 1,
                          maxLength: maximum,
                          ...(!narrationAllowed ? speechChoices : {}),
                        },
                        ...expressionSchema,
                      },
                      ...(speechChoices && narrationAllowed
                        ? {
                            if: { properties: { type: { const: 'speech' } }, required: ['type'] },
                            then: { properties: { text: speechChoices } },
                          }
                        : {}),
                    },
                  },
                },
                allOf: [
                  {
                    if: { required: ['scope'], properties: { scope: { enum: ['direct', 'private'] } } },
                    then: { required: ['addresseeIds'], properties: { addresseeIds: { minItems: 1 } } },
                  },
                  {
                    if: { required: ['scope'], properties: { scope: { enum: ['scene_public', 'self'] } } },
                    then: { properties: { addresseeIds: { maxItems: 0 } } },
                  },
                ],
              },
            ]
          : []),
        ...perform,
        ...(canRetire || (frozen && !named)
          ? [
              {
                type: 'object',
                additionalProperties: false,
                required: ['decision', 'habitId'],
                properties: {
                  decision: { const: 'retire_habit' },
                  habitId: {
                    type: 'string',
                    minLength: 1,
                    description: '仅 decision=retire_habit 时填写；publish/perform/abstain 严禁填写。',
                  },
                  expectedVersion: {
                    type: 'integer',
                    minimum: 1,
                    description: '仅 decision=retire_habit 时可选填写；其他决策严禁填写。',
                  },
                  reason: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 240,
                    description: '仅 decision=retire_habit 时可选填写；publish/perform/abstain 严禁填写。',
                  },
                },
              },
            ]
          : []),
      ],
    },
    description: '选择表达、不补充内容，或在剩余预算内执行一次声明交互；执行提交后才会收到真实结果。',
    messages: [
      {
        role: 'system',
        content:
          characterDecisionPrinciples +
          (numbered ? characterContextGuide + menuNote + gameplayNote + protocolGuide : characterContextNote) +
          (frozen
            ? 'context.criticalHistory 是早期通知摘录。history、cognition 和 mindPolicies 是基线，先读 priorDeltas 再读 deltas，按序追加经历与变更。刺激可引用这两个数组的索引。replaceState 覆盖旧认知，upsert 按标识替换，retire 后对应习惯或哨兵不再生效。actionIndex 为本步索引，具体目标看 affordances。当前许可只看最新一步。'
            : '') +
          `publish 提交 segments，可选 scope 和 addresseeIds。scope 可选 scene_public（公开）、direct（仅指定对象，旁观者无观察）、private（指定对象获得内容，旁观者只知道发生交流）、self（仅自己）。direct/private 必须指定当前可见的其他角色；scene_public/self 不指定接收对象。省略 scope 时，有接收对象为 direct，否则为 scene_public。segments 是有序的 {type: speech 或 narration, text} 数组，可按本步许可交替使用；所有片段共用受众，一次原子发布，文本合计最多 ${maximum} 字符。` +
          (expressions.length
            ? `片段可附 expression，表示这一段时你的表情，从 ${expressions.join('、')} 中选；不写则保持上一次的表情。表情只是外显表现，不改变任何状态。`
            : '') +
          '用户消息末尾的 turnInstructions 是本次处理适用的规则，与这里的说明同样有效。' +
          '扮演场景中的这个角色，依据自己的性格和可见信息自主决定。' +
          '被唤醒只是处理新信息的机会，不要求你表演回应。没有要补充的内容时返回 abstain，不发布任何表达。' +
          (narrationAllowed
            ? '有意义的沉默、微笑、注视属于表达，可以 publish narration 片段；对白用 speech 片段，按先后顺序放入 segments。'
            : '当前禁止 narration 片段。对白仅在当前契约允许 speech 时使用。') +
          '物品 holderId 表示当前保管、携带和转交关系，不表示手是否碰到物品，也不表示所有权。null 表示尚未由个人保管、留在 locationId 所示场所。' +
          '拿起、放下、交给等改变保管关系的动作须 perform 对应选项，成功后才算发生。' +
          '翻页、触碰、挪动、临时托起查看再放回可以自由表达；把自己保管的物品暂放桌上不自动解除保管。收进随身口袋带走则改变保管关系。' +
          '涉及已声明的重要交互或移动时选择 perform，不能用叙述代替执行，也不要提前描写成功后的情节。' +
          '历史观察中的 playerInput 是完整原始玩家输入，用来核对谁在说话、邀请谁做什么；抽取片段可能不完整。原文和邀请不证明行动成功，实际状态仍以裁定结果及可见物品为准。' +
          '记忆的 sourceAgeTicks 是其最新来源距当前的轮次差，不是现实时间；听到转述的轮次也不证明转述之事发生于那时，旧记录不自动代表现状。' +
          '他人说过的话只证明对方说过，不能因此断定所说之事发生。即使没找到记忆，也不能断定事情没发生。' +
          'perform 的参数来自可尝试选项，结果由世界裁定。执行后会给你真实成功或失败结果与刷新后的场景。' +
          (single
            ? '本步仅可选择一次表达或行动，或沉默。'
            : multi && frozen
              ? '再次唤醒时可能只追加新的 deltas、当前刺激和本步额度。场景和许可按最近提供的值，额度看本次 turnLimits。每次独立判断，历史行动无需重复。受控行动用对应工具提交，表达无需声明操作成功。'
              : canRetire || frozen
                ? '一次激活最多尝试两次重要交互；本步许可见 turnInstructions。'
                : '一次激活最多尝试两次重要交互；turnInstructions 说明本步不能 perform 时，只能 publish 或 abstain。') +
          'perform 只能选 context.affordances 列出的目的地和交互，其他值会被规则拒绝。表达不能改变受控状态或替别人决定反应。',
      },
      {
        role: 'user',
        content: characterRequestText(
          request,
          instructions + (frozen && !canRetire ? '当前不可使用 retire_habit。' : ''),
          historySeqs,
        ),
      },
    ],
  }
  if (beforeAction) {
    const branches = prepared.schema.oneOf as WorldJsonObject[]
    const publish = branches.find(
      branch => ((branch.properties as WorldJsonObject).decision as WorldJsonObject).const === 'publish',
    )
    if (publish) {
      const { decision: _decision, endTurn: _end, ...properties } = publish.properties as WorldJsonObject
      const before = { ...publish, required: ['segments'], properties }
      const revised = branches.map(branch =>
        ((branch.properties as WorldJsonObject).decision as WorldJsonObject).const === 'perform'
          ? { ...branch, properties: { ...(branch.properties as WorldJsonObject), before } }
          : branch,
      )
      return { ...prepared, schema: { ...prepared.schema, oneOf: revised } }
    }
  }
  return prepared
}
