import {
  messageParameters,
  parseCommunicationDefinition,
  type CommunicationDefinition,
} from '@perspectra/sdk/contracts'
import type { CommunicationInstance, CommunicationSource, SeamProvider } from '@perspectra/sdk'

export const communicationInstruction =
  'experiment:message 是普通短信。targetRef 是联系人，arguments.text 自主填写正文。若当前选项标有 messageAttachment，可 perform 该选项，向对应联系人发送附带请求的短信；按它的固定参数和 whenToUse 选择。远程传话须实际发送，本地 publish 只有现场听众能收到。文字本身只证明发送者这样说。发送后可继续本地表达或 abstain。'

/** Existing SMS options and prose; the core validates contacts, envelopes and resulting facts. */
export class CommunicationPolicy implements CommunicationInstance {
  readonly definition: CommunicationDefinition | undefined
  readonly instruction = communicationInstruction
  constructor(source: CommunicationSource | undefined) {
    this.definition = source === undefined ? undefined : parseCommunicationDefinition(source.config)
  }
  parameters = messageParameters
  contacts({ recipientIds }: Parameters<NonNullable<CommunicationInstance['contacts']>>[0]) {
    return recipientIds
  }
  options({ recipientIds, publicationCharacters }: Parameters<CommunicationInstance['options']>[0]) {
    const medium = (this.definition as CommunicationDefinition).medium
    return recipientIds.map(id => ({
      ...this.parameters(id, ''),
      medium,
      argumentSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['text'],
        properties: {
          text: { type: 'string', title: medium + '内容', minLength: 1, maxLength: publicationCharacters },
        },
      },
    }))
  }
  prepare(input: Parameters<CommunicationInstance['prepare']>[0]) {
    return {
      text: input.text,
      description: `你收到一条${(this.definition as CommunicationDefinition).medium}；内容是发送者的陈述。`,
    }
  }
  describeDelivery(status: 'accepted' | 'rejected') {
    const medium = (this.definition as CommunicationDefinition).medium
    return status === 'accepted' ? `${medium}已投递，不代表对方已阅读或同意。` : `${medium}没有投递。`
  }
}
export const officialCommunicationProvider: SeamProvider<CommunicationInstance> = {
  id: 'official-communication',
  version: '1.0.0',
  open: async world => new CommunicationPolicy(world.communicationSource),
}
