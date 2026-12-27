export { officialCardRules } from '@perspectra/plugins/cards'
import { cardPluginViews } from './plugin-views.ts'
import type { ConfigRecords } from '@perspectra/world-pack/editor-config'
import { officialCardsContent } from '@perspectra/plugins/cards'
export { mapActivityKey } from '@perspectra/plugins/rpg'
export { KnowledgeSelection } from '@perspectra/providers/knowledge'
import { StatusScripts } from '@perspectra/providers/status'
import { PacingScript } from '@perspectra/plugins/pacing'
import { CommunicationRules } from './gameplay/communication-state.ts'
import { StatusState } from './gameplay/status-state.ts'
import { assertGameplayServices } from './gameplay/required-services.ts'
import type { StatusDefinition } from '@perspectra/sdk/contracts'
export function baseStatusFields(script: string) {
  const rules = new StatusScripts({ script, modules: [] })
  return (rules.definition as { statuses: StatusDefinition[] }).statuses
}
export function baseItemOperations(script: string) {
  return statusOperations({ script, modules: [] })
}
export function statusOperations(source: ConstructorParameters<typeof StatusScripts>[0]) {
  return statusAuthorFields(source).operations
}
export function statusAuthorFields(source: ConstructorParameters<typeof StatusScripts>[0]) {
  const scripts = new StatusScripts(source)
  const definition = scripts.definition as
    | { statuses?: StatusDefinition[]; operations?: { id: string; label: string; targets?: string[] }[] }
    | undefined
  return {
    statuses: definition?.statuses ?? [],
    operations: definition?.operations ?? [],
    moduleDefinitions: scripts.moduleDefinitions,
  }
}
import { AutonomyPolicy } from '@perspectra/providers/scheduler'
export { AutonomyPolicy }
export function basePacingEvents(script: string) {
  const rules = new PacingScript({ script })
  return rules.worldEvents.map(id => ({ id, intensity: rules.intensity({ kind: 'event', key: id }) }))
}
import { ActivityScript, GameplayScript } from '@perspectra/providers/activities'
export function gameplayOperationList(source: string, entry: string) {
  const script = new GameplayScript(source, entry)
  try {
    return script.definition.operations.map(op => ({
      id: op.id,
      label: op.ui?.label ?? op.id,
      group: op.ui?.group,
      targetKind: op.ui?.targetKind,
      whenToUse: op.npc?.whenToUse,
      parameters: op.argumentSchema,
      activity: op.activity?.key,
    }))
  } finally {
    script.close()
  }
}
export function readActivityDefinition(entry: ConstructorParameters<typeof ActivityScript>[0]) {
  return new ActivityScript(entry).definition
}
import {
  validatePluginConfig,
  packContentFacts,
  selectedPluginConfig,
  type CompiledWorldPackV5,
} from '@perspectra/world-pack'
import type { WorldJsonObject } from '@perspectra/sdk/contracts'
// Static process composition: no Host, model channel or Python runtime.
import { generateStatusModule, officialRpgContent, parseRpgConfig } from '@perspectra/plugins/rpg'
import { officialTrpgContent } from '@perspectra/plugins/trpg'
import type { PackPluginDescriptor } from '@perspectra/world-pack'

import { scheduledNotice, encounterTables, contacts, type AuthoringFeature } from './authoring-features.ts'
import { officialWorldEvents } from '@perspectra/plugins/world-events'
export type { RpgConfig, OfficialRpgBattleView } from '@perspectra/plugins/rpg'
export {
  statKey as rpgStatKey,
  maxStatKey as rpgMaxStatKey,
  isSpentItem,
  readPartyList,
  EQUIPMENT_STATUS,
} from '@perspectra/plugins/rpg'
const cards: NonNullable<ConfigRecords['hints']> = [
  { path: ['npcIds'], title: '参与角色' },
  { path: ['npcIds', '*'], reference: 'npc', title: '参与角色' },
  { path: ['seed'], title: '随机种子' },
  { path: ['npcMode'], title: '角色决策方式', choices: { model: '模型决策', deterministic: '按规则决策' } },
  { path: ['reward'], title: '竞价奖励' },
  { path: ['reward', 'rule'], title: '奖励规则', choices: { auction: '密封竞价' } },
  { path: ['reward', 'amount'], title: '奖励积分' },
  { path: ['reward', 'minimumBid'], title: '最低出价' },
]

export type AuthoringPackPlugin = PackPluginDescriptor & {
  readonly title: string
  readonly section?: 'gameplay' | 'trpg' | 'communication' | 'rules' | 'tables' | 'autonomy'
  /** Instance credentials cannot be bound to a durable project action. */
  readonly instanceOperationPrefix?: string
  readonly editorView?: unknown
  readonly debugView?: unknown
  readonly editorFields?: ConfigRecords['hints']
  readonly authoring?: readonly AuthoringFeature[]
}
const bundledContent = [
  { generator: officialRpgContent, title: 'RPG 玩法', section: 'gameplay' },
  { generator: officialTrpgContent, title: 'TRPG 跑团', section: 'trpg' },
  {
    generator: officialCardsContent,
    ...cardPluginViews,
    title: '纸牌玩法',
    editorFields: cards,
    instanceOperationPrefix: 'activity:choose-',
  },
  { generator: officialWorldEvents, title: '变量与世界事件', section: 'rules', authoring: [scheduledNotice] },
] as const
export const officialPackContent = bundledContent.map(entry => entry.generator)
export const officialPackPlugins: readonly AuthoringPackPlugin[] = [
  ...bundledContent.map(({ generator, ...metadata }) => ({ ...generator, ...metadata })),
  { id: 'official-dice', title: '遭遇与委托表', section: 'tables', version: '1', authoring: [encounterTables] },
  {
    id: 'official-autonomy',
    title: '角色自主机会',
    section: 'autonomy',
    version: '1',
    configFile: 'autonomy.json',
    validateConfig(config, pack) {
      try {
        AutonomyPolicy.parse(
          config,
          {
            config: config as WorldJsonObject,
            characterIds: pack.characterIds,
            locationIds: pack.locationIds,
            targetIds: [...pack.characterIds, ...pack.entityIds],
          },
          pack.playerId ?? '',
        )
        return []
      } catch (e) {
        return [{ path: '/characters', message: (e as Error).message }]
      }
    },
  },
  { id: 'official-pacing', title: '剧情节奏', version: '1' },
  {
    id: 'official-communication',
    title: '角色通讯录',
    section: 'communication',
    authoring: [contacts],
    version: '1',
    configFile: 'communication.json',
    configSchema: {
      type: 'object',
      required: ['medium', 'contacts'],
      additionalProperties: false,
      properties: {
        medium: { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S' },
        contacts: {
          type: 'object',
          additionalProperties: { type: 'array', uniqueItems: true, items: { type: 'string' } },
        },
      },
    },
    validateConfig(config, pack) {
      try {
        new CommunicationRules(config, pack.characterIds)
        return []
      } catch (e) {
        return [{ path: '/contacts', message: (e as Error).message }]
      }
    },
  },
  // Existing source scripts remain explicitly opt-in until their authors migrate.
  { id: 'pack-scripts', title: '包内插件模块', version: '1' },
]

/** Only derive the official RPG status declarations. Runtime content generators stay unopened. */
export function authoringRpgModules(pack: CompiledWorldPackV5, read: (file: string) => string) {
  if (!pack.plugins?.[officialRpgContent.id]) return []
  const file = selectedPluginConfig(pack, officialRpgContent)!
  const module = generateStatusModule(parseRpgConfig(JSON.parse(read(file)), packContentFacts(pack)))
  return [{ ...module, generator: officialRpgContent.id }]
}

export function validateStatusSource(
  source: ConstructorParameters<typeof StatusScripts>[0],
  pack: CompiledWorldPackV5,
) {
  if (!source) return
  const scripts = new StatusScripts(source)
  try {
    validateStateDefinition(scripts.definition, pack)
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    const modules = scripts.moduleDefinitions.map(({ id, definition }) => ({
      id,
      count: (definition.actions as unknown[]).length,
    }))
    const sources = modules.map(({ id, count }) => `${id}（${count} 个操作）`)
    if (source.script !== undefined) {
      const operations = (scripts.definition as { operations?: unknown } | null)?.operations
      const count = Array.isArray(operations)
        ? operations.length - modules.reduce((total, m) => total + m.count, 0)
        : undefined
      sources.unshift(count === undefined ? 'scripts/status.js' : `scripts/status.js（${count} 个操作）`)
    }
    throw new TypeError(`${error.message}。状态定义来源：${sources.join('、')}`)
  }
}

function validateStateDefinition(definition: unknown, pack: CompiledWorldPackV5) {
  const facts = packContentFacts(pack)
  new StatusState(definition, facts.characterIds, pack.content.entities, facts.locationIds)
}

/** Authoring checks the same definition as the live host, without retaining a mounted VM. */
export function validatePackScript(source: string, config: WorldJsonObject, pack: CompiledWorldPackV5): void {
  openPackScript(source, config, pack).close()
}

/** The caller takes ownership only when the script and its configuration have passed validation. */
export function openPackScript(source: string, config: WorldJsonObject, pack: CompiledWorldPackV5): GameplayScript {
  const script = new GameplayScript(source, pack.scripts?.gameplay.entry)
  try {
    const definition = script.definition
    assertGameplayServices(definition)
    for (const [id, roles] of Object.entries(pack.scripts?.gameplay.responders ?? {})) {
      if (!definition.operations.some(op => op.id === id)) throw new TypeError('未知回应配置操作：' + id)
      for (const role of roles)
        if (
          !pack.content.characters.some(
            c => c.characterId === role && c.controllerClass !== 'manual' && (c.lifecycle ?? 'active') === 'active',
          ) ||
          pack.content.playerSlots.some(s => s.characterId === role)
        )
          throw new TypeError(id + ' 的回应角色必须是包内 NPC：' + role)
    }
    if (definition.states || definition.statusPolicy) {
      validateStateDefinition(
        { statuses: definition.states ?? [], operations: definition.statusPolicy?.operations ?? [] },
        pack,
      )
    }
    validatePluginConfig(
      {
        id: definition.id,
        version: definition.version,
        configSchema: definition.configSchema,
        validateConfig: raw =>
          definition.validateConfig?.({
            config: raw as WorldJsonObject,
            entities: [
              ...pack.content.characters.map(row => ({ id: row.characterId, kind: 'character' })),
              ...pack.content.locations.map(row => ({ id: row.locationId, kind: 'location' })),
              ...pack.content.entities.map(row => ({ id: row.entityId, kind: 'entity' })),
            ],
          }) ?? [],
      },
      config,
      packContentFacts(pack),
      pack.scripts?.gameplay.entry,
    )
    return script
  } catch (error) {
    script.close()
    throw error
  }
}
