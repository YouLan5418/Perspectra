import { cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const template = fileURLToPath(new URL('../world-packs/unity-observatory/', import.meta.url))
export function makeUnityObservatoryPack(target) {
  cpSync(template, target, { recursive: true, force: false, errorOnExist: true })
}
export const sealDecision = {
  decision: 'perform', actionType: 'interact',
  parameters: {
    bindingId: 'status', targetRef: { kind: 'character', id: 'character:companion' },
    definitionRef: { id: 'status:observatory-seal', version: 1 }, arguments: {},
  },
}
