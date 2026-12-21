import { cpSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const v2Overlay = fileURLToPath(new URL('./v2-pack/', import.meta.url))
const template = fileURLToPath(new URL('../world-packs/unity-observatory/', import.meta.url))
export function makeUnityObservatoryPack(target, v2 = false, source = template) {
  cpSync(source, target, { recursive: true, force: false, errorOnExist: true })
  if (v2) cpSync(v2Overlay, target, { recursive: true, force: true })
}
export const sealDecision = {
  decision: 'perform', actionType: 'interact',
  parameters: {
    bindingId: 'status', targetRef: { kind: 'character', id: 'character:companion' },
    definitionRef: { id: 'status:observatory-seal', version: 1 }, arguments: {},
  },
}
