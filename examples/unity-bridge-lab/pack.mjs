import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const template = fileURLToPath(new URL('../world-packs/plugin-capabilities-demo/', import.meta.url))

// target must be an unused directory inside an isolated demonstration data root.
export function makeUnityLabPack(target) {
  cpSync(template, target, { recursive: true, force: false, errorOnExist: true })
  const edit = (file, change) => {
    const path = join(target, file)
    const json = JSON.parse(readFileSync(path, 'utf8'))
    change(json)
    writeFileSync(path, JSON.stringify(json, null, 2) + '\n')
  }
  edit('plugins.json', data => {
    data.modules[0].capabilities = [{
      id: 'unity-bridge-lab', version: '0.1.0', required: true, config: {},
      asyncReceipts: [{ method: 'queue', wakeCharacter: true }],
      observations: [{
        type: 'unity.console-sounded@1', location: 'location:front-room', audience: 'scene',
        wakeCharacters: ['character:companion'],
      }],
    }]
  })
  edit('world.json', data => {
    data.title = 'Perspectra × Unity 双向联调'
    data.description = '请澄排队请求 Unity 闪灯，再在 Unity 中执行；也可从 Unity 独立提交一条观察。'
  })
  edit('characters.json', data => {
    data.characters.find(role => role.characterId === 'character:friend').initialLocationId = 'location:back-room'
  })
  edit('scenes.json', data => {
    data.scenes[0].participantIds = data.scenes[0].participantIds.filter(id => id !== 'character:friend')
    data.scenes[1].participantIds = ['character:friend']
    data.scenes[1].lifecycle = 'active'
  })
  const script = join(target, 'plugins/greetings.js')
  writeFileSync(script, readFileSync(script, 'utf8')
    .replaceAll("capability: 'demo-device'", "capability: 'unity-bridge-lab'")
    .replace(/^.*id: 'confirm'.*\r?\n/m, '')
    .replace("'confirm', 'queue'", "'queue'")
    .replace('排队请求设备', '排队请求 Unity 闪灯'))
}
export const queueDecision = {
  decision: 'perform', actionType: 'interact',
  parameters: {
    bindingId: 'status', targetRef: { kind: 'character', id: 'character:companion' },
    definitionRef: { id: 'status:greetings-queue', version: 1 }, arguments: {},
  },
}
