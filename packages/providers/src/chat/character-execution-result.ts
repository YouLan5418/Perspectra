import type { WorldJsonObject } from '@perspectra/sdk/contracts'
export const expressionAfterExecution =
  '本次执行已经结束。现在只能自由表达这次结果后的反应，或 abstain。触碰、翻页、临时托起查看或暂放桌上不自动改变保管关系。未执行的后续移动、取得保管、转交保管或解除保管尚未发生；不能在对白或叙述中写成已经完成。若想继续改变受控状态，在下一次可执行决策中提出。'

export function executionInstruction(publicationFailed: boolean, canPerform: boolean) {
  return publicationFailed
    ? '上次表达没有传达给收件人。请依据当前授权场景重新决定；只能选择本次提供的行动、表达或 abstain。'
    : canPerform
      ? '你已看到上次执行的真实结果。还可以申请一次受控交互，或直接表达或 abstain；未执行的后续状态变化不能写成既成事实。'
      : expressionAfterExecution
}

/** Only actor-visible facts cross into the wording layer. */
export function formatExecutionResult({
  status,
  reason,
  entity,
  knownHolder,
}: {
  status: string
  reason: string | null
  entity?: { label: string; kind: string }
  knownHolder?: { name: string | undefined }
}): WorldJsonObject {
  if (status === 'accepted') {
    if (entity) return { status, description: `${entity.label}现在是：${entity.kind}。` }
    return { status, description: '这次行动已经成功执行。当前状态请以本次可见场景为准。' }
  }
  if (knownHolder)
    return {
      status,
      description: `这个物品已经由${knownHolder.name ?? '你看到的保管人'}保管，你没有成功取得它的保管。`,
    }
  return {
    status,
    description:
      rejectionReasonText(reason) ?? '这次请求没有执行成功；没有产生请求中的状态变化。目前没有可向你说明的进一步原因。',
  }
}

/** Plain-language text for a rejection code; undefined when the code has no reader-facing wording. */
export function rejectionReasonText(reason: string | null): string | undefined {
  // A plugin's rule writes its own wording, and says so with this prefix.
  if (reason?.startsWith('plugin:')) return reason.slice('plugin:'.length)
  const descriptions: Record<string, string> = {
    SPEECH_RECIPIENT_UNREACHABLE:
      '指定对象中有人不在当前可交流范围，这次表达没有传达给任何收件人。你可以根据当前场景重新决定行动、表达或结束。',
    NOT_CO_LOCATED: '你和目标不在同一个地方，这次没有接触到目标。',
    NO_SHARED_SCENE: '你现在无法与目标直接互动，这次行动没有完成。',
    SCENE_UNAVAILABLE: '你目前没有能够进行这次互动的场景条件，互动没有发生。',
    ITEM_NOT_HELD: '这个物品不由你保管，你没能解除它的保管或转交给别人。',
    ITEM_NOT_AVAILABLE: '这个物品目前不是可以直接取得保管的状态，这次保管关系没有改变。',
    RECIPIENT_NOT_AVAILABLE: '对方目前无法接收这个物品，交付没有发生。',
    ACTOR_CANNOT_ACT: '你当前的状态无法完成这次行动。',
    CONTACT_NOT_ACTIVE: '你们之间没有正在持续的这次接触，因此没有需要解除的接触。',
    CONSENT_REQUIRED: '这次互动需要对方同意，目前尚未获得同意，因此没有发生。',
    CONSENT_DENIED: '对方没有同意这次互动，因此没有发生。',
    INTERACTION_NOT_BOUND: '你当前无法对这个目标使用所请求的互动方式，互动没有发生。',
    INVALID_INTERACTION_PARAMETERS: '这次请求没有明确指定可执行的互动和目标，尚未执行。',
    INVALID_INTERACTION_ARGUMENTS: '这次互动缺少有效的必要信息，尚未执行。',
    PARTICIPANT_NOT_AUTHORIZED: '你面前找不到可供这次操作的目标，或当前无法接触它；这次互动没有发生。',
  }
  return descriptions[reason ?? '']
}
