import type { WorldJsonObject } from '@perspectra/sdk/contracts'
import type { ScriptedPeer } from './decision.ts'
import { defaultSubmissionTool } from '../chat/turn-proposal.ts'
import type { LlmTransportInstance, SeamProvider } from '@perspectra/sdk'

/** In-process transport only: Default DecisionService and the official prompt/preset path remain in force. */
export class ScriptedModel implements SeamProvider<LlmTransportInstance> {
  constructor(private readonly recordInputs = true) {}
  readonly inputs: { characterId: string; input: WorldJsonObject }[] = []
  decide: (characterId: string, input: WorldJsonObject) => WorldJsonObject = () => ({ decision: 'abstain' })
  // Host metadata only. The selected transport never opens an endpoint or reads credentials.
  readonly models = {
    default: {
      decision: {
        toolProtocolMode: 'legacy_single' as const,
        protocol: 'openai' as const,
        endpoint: 'http://invalid.invalid',
        model: 'lens-scripted',
      },
      memory: { protocol: 'openai' as const, endpoint: 'http://invalid.invalid', model: 'lens-scripted' },
    },
    characters: {},
  }
  readonly id = 'lens-scripted-transport'
  readonly version = '1'
  get provider() {
    return this
  }
  async open(): Promise<LlmTransportInstance> {
    return {
      model: 'lens-scripted',
      schemaMode: 'native',
      send: async () => {
        throw new TypeError('Lens requires an in-process decision peer')
      },
    }
  }
  readonly peer: ScriptedPeer = async ({ actorId: characterId, rendered, signal }) => {
    signal.throwIfAborted()
    if (!rendered) throw new TypeError('Missing structured Lens decision')
    const input = structuredClone(rendered.input)
    if (!rendered.sections.some(s => s.name === 'knowledge')) Reflect.deleteProperty(input.context, 'knowledge')
    if (this.recordInputs) this.inputs.push({ characterId, input: structuredClone(input) })
    return { calls: [{ name: defaultSubmissionTool, arguments: this.decide(characterId, input) }], settle: () => {} }
  }
}

export type { ScriptedDispatch, ScriptedReply, ScriptedPeer } from './decision.ts'
