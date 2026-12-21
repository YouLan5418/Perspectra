import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startCarrierLab } from './run-demo.ts'
// @ts-expect-error Reuse the public V2 sample's plain ESM package factory and canned NPC action.
import { makeUnityObservatoryPack, sealDecision } from '../unity-activity-lab/pack.mjs'
import type { StubModel } from '../../tests/support/stub-model.ts'

const activityId = { type: 'string', minLength: 1, maxLength: 256 }
const args = { type: 'object', additionalProperties: false, required: ['activityId'], properties: { activityId } }
const skill = { type: 'string', enum: ['align', 'reflect', 'seal'] }
const skillArgs = { ...args, required: ['activityId', 'skill'], properties: { activityId, skill } }
const queued = {
  type: 'object',
  additionalProperties: false,
  required: ['queued'],
  properties: { queued: { const: true } },
}
const progress = {
  type: 'object',
  additionalProperties: false,
  required: ['activityId', 'aligned', 'sealed', 'alignActionId', 'sealActionId'],
  properties: {
    activityId,
    aligned: { type: 'boolean' },
    sealed: { type: 'boolean' },
    alignActionId: { type: 'string', maxLength: 256 },
    sealActionId: { type: 'string', maxLength: 256 },
  },
}

export const companion = 'character:companion'
export const sealSpeech = '请扣稳中继'
export const awakeSpeech = '暮宁确认了中继已经锁稳。'
export const rewardSpeech = '航标恢复，获得一枚铜制纪念章。'

async function createCarrierObservatoryPack(pack: string, menu: boolean, menuTtlMs: number, template?: string) {
  makeUnityObservatoryPack(pack, true, template)
  const manifestPath = join(pack, 'plugins.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  Object.assign(manifest.modules[0].capabilities[0].asyncReceipts[0], { onReceipt: true, dataSchema: args })
  if (menu)
    manifest.modules[0].capabilities[0].contexts = [
      {
        key: 'battle-menu',
        scope: 'character',
        characters: ['character:player', companion],
        maxAgeMs: menuTtlMs,
        schema: {
          type: 'object',
          required: ['skills'],
          additionalProperties: false,
          properties: {
            skills: { type: 'array', items: { type: 'string' }, maxItems: 16 },
            secret: { type: 'string' },
          },
        },
      },
    ]
  if (menu) {
    manifest.modules.push({
      id: 'independent-module',
      entry: 'plugins/independent-module.js',
      capabilities: [],
      characters: ['character:player'],
    })
    const sourcePath = join(pack, 'worldpack.source.json')
    const source = JSON.parse(await readFile(sourcePath, 'utf8'))
    source.assetFiles.push('plugins/independent-module.js')
    await writeFile(sourcePath, JSON.stringify(source))
    await writeFile(
      join(pack, 'plugins', 'independent-module.js'),
      `globalThis.packPlugin = {
      definition: { statuses: [{ key: 'independent-module-marker', label: 'Independent', type: 'boolean', owner: 'public' }], actions: [] },
      initialize() { return { public: { 'independent-module-marker': true }, characters: {} }; },
      policy(_known, _actor, place) {
        if (place.externalContext !== undefined) throw new Error('Isolated module received undeclared scope');
        return { operations: [] };
      },
    };`,
    )
  }
  await writeFile(manifestPath, JSON.stringify(manifest))
  const scriptPath = join(pack, 'plugins', 'observatory.js')
  let script = await readFile(scriptPath, 'utf8')
  function replace(original: string, replacement: string) {
    if (!script.includes(original)) throw new Error('Public V2 author example has changed: review Carrier overlay')
    script = script.replace(original, replacement)
  }
  replace(
    '    statuses: [',
    "    statuses: [\n      { key: 'observatory-align-proof', label: '本场调镜凭据', type: 'string', owner: 'public' },",
  )
  replace("public: { 'observatory-verified':", "public: { 'observatory-align-proof': '', 'observatory-verified':")
  replace(
    '    const data = receipt.data',
    `    if (operation === 'align' && actor === player) {
      if (receipt.data?.activityId !== world.activityId) throw new TypeError('alignment activity mismatch');
      return { status: {
        changes: [{ holderId: null, key: 'observatory-align-proof', value: JSON.stringify([world.activityId, receipt.actionId]) }],
        reveals: [], description: '已经核对本次调镜。', audience: 'self',
      } };
    }
    const data = receipt.data`,
  )
  replace(
    'data.sealActionId !== receipt.actionId',
    "truth.public['observatory-align-proof'] !== JSON.stringify([world.activityId, data.alignActionId]) ||\n        data.sealActionId !== receipt.actionId",
  )
  if (menu) {
    replace(
      'id: method, label, schema: empty,',
      "id: method, label, schema: (method === 'align' || method === 'seal') ? " +
        JSON.stringify({
          type: 'object',
          additionalProperties: false,
          required: ['skill'],
          properties: { skill },
        }) +
        ' : empty,',
    )
    replace(
      '  policy(view, actor) {',
      `  policy(view, actor, place) {
    if (actor === player || actor === companion) {
      const operation = actor === player ? 'align' : 'seal';
      const skills = place.externalContext?.['unity-observatory']?.['battle-menu']?.skills?.filter(skill => actor === player ? skill === 'align' || skill === 'reflect' : skill === 'seal');
      return skills && skills.length ? { operations: [operation], argumentChoices: { [operation]: { skill: skills } } } : { operations: [] };
    }`,
    )
    replace(
      '    return { activityId: world.activityId }',
      `    if (operation === 'align' || operation === 'seal') {
      const skills = world.externalContext?.['unity-observatory']?.['battle-menu']?.skills;
      if (!skills?.includes(_params.skill)) throw new TypeError('Skill not currently offered');
      return { activityId: world.activityId, skill: _params.skill };
    }
    return { activityId: world.activityId }`,
    )
  }
  await writeFile(scriptPath, script)
}

export async function startCarrierObservatory({
  menu = false,
  model,
  menuTtlMs = 30000,
  template,
}: { template?: string; menu?: boolean; model?: StubModel; menuTtlMs?: number } = {}) {
  let sealIssued = false
  const calls = { wakes: 0, sealOffers: 0 }
  const decide: StubModel['decide'] = (actor, input) => {
    if (actor !== companion || input.continuation === true) return { decision: 'abstain' }
    const context = (input.context ?? {}) as Record<string, unknown>
    const stimulus = JSON.stringify(context.stimulus ?? [])
    if (!sealIssued && input.canPerform && stimulus.includes(sealSpeech)) {
      sealIssued = true
      calls.sealOffers++
      if (!menu) return sealDecision
      const affordances = (context.affordances ?? []) as readonly {
        interactions?: readonly {
          definitionRef: { id: string }
          targetRef: object
          bindingId: string
          arguments: object
        }[]
      }[]
      const offered = affordances
        .flatMap(offer => offer.interactions ?? [])
        .find(candidate => candidate.definitionRef.id === 'status:observatory-seal')
      if (!offered) return { decision: 'abstain' }
      return {
        decision: 'perform',
        actionType: 'interact',
        parameters: {
          definitionRef: offered.definitionRef,
          targetRef: offered.targetRef,
          bindingId: offered.bindingId,
          arguments: { ...offered.arguments, skill: 'seal' },
        },
      } as ReturnType<StubModel['decide']>
    }
    if (
      stimulus.includes('context.history[') &&
      JSON.stringify(context.history ?? []).includes('The relay is sealed.')
    ) {
      calls.wakes++
      return { decision: 'publish', segments: [{ type: 'speech', text: awakeSpeech }] }
    }
    return { decision: 'abstain' }
  }
  const lab = await startCarrierLab({
    createPack: pack => createCarrierObservatoryPack(pack, menu, menuTtlMs, template),
    ...(model === undefined ? { decide } : { model }),
    device: true,
    menu,
    scope: {
      permissions: ['view', 'player-input', 'capabilities', ...(menu ? ['capability-context'] : [])],
      capabilities: [
        {
          id: 'unity-observatory',
          version: '0.1.0',
          methods: {
            align: { effect: 'external', arguments: menu ? skillArgs : args, result: queued },
            seal: { effect: 'external', timeoutMs: 3000, arguments: menu ? skillArgs : args, result: queued },
            progress: { effect: 'read', arguments: args, result: progress },
          },
        },
      ],
    },
  })
  return { ...lab, calls }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = await startCarrierObservatory()
  try {
    const player = await demo.launch(process.argv[2])
    console.log(
      'Unity Carrier Observatory: start the repair, calibrate the mirror, then tell your companion: ' + sealSpeech,
    )
    process.exitCode = (await player.exit) ?? 1
  } finally {
    await demo.close()
  }
}
