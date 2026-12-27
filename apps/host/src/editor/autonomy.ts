import { realpathSync } from 'node:fs'
import { activityChoices, capabilityContent } from './capability-content.ts'
import { activityOperationId } from '@perspectra/sdk/contracts'
import { configCandidates, configObject, type ConfigField } from '@perspectra/world-pack/editor-config'
import { AutonomyPolicy, officialPackPlugins } from '../official-pack-metadata.ts'
import { pluginBook, saveModeSource } from './mode-source.ts'
const descriptor = officialPackPlugins.find(p => p.id === 'official-autonomy')!
const interval: ConfigField = { type: 'integer', minimum: 1, maximum: 100 },
  text: ConfigField = { type: 'string' },
  ids: ConfigField = { type: 'array', items: text }
const trigger = (title: string, fields: Record<string, ConfigField>, required: string[]): ConfigField => ({
  title,
  type: 'object',
  properties: { ...fields, everyPlayerTurns: interval },
  required,
  additionalProperties: false,
})
const schema: ConfigField = {
  type: 'object',
  required: ['characters'],
  properties: {
    characters: {
      type: 'array',
      items: {
        type: 'object',
        required: ['characterId', 'triggers', 'opportunities', 'locationIds', 'interactions'],
        properties: {
          characterId: text,
          triggers: {
            type: 'array',
            minItems: 1,
            maxItems: 32,
            items: {
              oneOf: [
                trigger('说话', { actionType: { const: 'speak' } }, ['actionType']),
                trigger('移动', { actionType: { const: 'move' } }, ['actionType']),
                trigger('交互', { actionType: { const: 'interact' }, definitionId: text }, ['actionType']),
                trigger('活动操作', { activityKey: text, operation: text }, ['activityKey', 'operation']),
                {
                  title: '状态变迁',
                  type: 'object',
                  properties: { statusKey: { ...text, title: '状态键' }, from: {}, to: {} },
                  required: ['statusKey'],
                  additionalProperties: false,
                },
              ],
            },
          },
          everyPlayerTurns: { ...interval, requiredForActionTriggers: true },
          opportunities: interval,
          waitForDecision: { type: 'boolean', title: '等待角色决定后再开放输入' },
          interactions: ids,
          locationIds: { ...ids, minItems: 1 },
          targetIds: ids,
        },
      },
    },
  },
}
export async function autonomyBook(source: string) {
  const root = realpathSync(source),
    book = pluginBook(root, descriptor),
    { registry, menus, status } = await capabilityContent(root, { repairAutonomy: true })
  const activities = activityChoices(menus)
  const operations = new Map<string, string>()
  for (const op of registry.list('operation')) if (op.operationKind !== 'activity') operations.set(op.key, op.title)
  for (const a of activities) for (const op of a.operations) operations.set(activityOperationId(op.id), op.name)
  return {
    ...book,
    schema,
    activityMenus: activities,
    statusKeys: registry.list('state').map(s => ({ id: s.key, name: s.title })),
    operations: [...operations].map(([id, name]) => ({ id, name })),
    warning: status.warning,
  }
}
export async function autonomyCandidates(source: string, body: Record<string, unknown>) {
  if (!Array.isArray(body.path) || !body.path.every(p => typeof p === 'string')) throw new TypeError('需要字段路径数组')
  const book = await autonomyBook(source)
  return {
    options:
      configCandidates(
        'autonomy',
        configObject(body.config ?? book.config),
        book,
        body.path,
        body.dictionary === true,
      ) ?? null,
  }
}
export function saveAutonomy(source: string, body: Record<string, unknown>) {
  return saveModeSource(
    source,
    body,
    descriptor,
    autonomyBook,
    () => ({ characters: [] }),
    body.operation === 'autonomy-enable',
    (config, book) => {
      const policy = AutonomyPolicy.parse(
        config,
        {
          config,
          characterIds: book.characters.map(c => c.id),
          locationIds: book.locations.map(c => c.id),
          targetIds: [...book.characters, ...book.items].map(c => c.id),
          definitionIds: book.operations.map(c => c.id),
        },
        book.player,
      )
      const original = book.config?.characters
      for (const role of policy.roles) {
        const previous = Array.isArray(original)
          ? original.map(configObject).find(r => r.characterId === role.characterId)?.triggers
          : undefined
        for (const trigger of role.triggers) {
          if (
            'statusKey' in trigger &&
            !book.warning &&
            !book.statusKeys.some(option => option.id === trigger.statusKey)
          )
            throw new TypeError('找不到自主触发状态：' + trigger.statusKey)
          if (!('activityKey' in trigger)) continue
          if (
            book.activityMenus.some(
              a => a.id === trigger.activityKey && a.operations.some(o => o.id === trigger.operation),
            )
          )
            continue
          if (
            Array.isArray(previous) &&
            previous
              .map(configObject)
              .some(t => t.activityKey === trigger.activityKey && t.operation === trigger.operation)
          )
            continue
          throw new TypeError('活动中找不到操作：' + trigger.activityKey + ' › ' + trigger.operation)
        }
      }
    },
  )
}
