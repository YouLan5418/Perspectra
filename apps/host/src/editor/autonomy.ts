import { realpathSync } from 'node:fs'
import { validateStatusTriggers } from '../gameplay/status-trigger.ts'
import { activityChoices, capabilityContent, statusChoices } from './capability-content.ts'
import { activityOperationId } from '@perspectra/sdk/contracts'
import { configCandidates, configObject, type ConfigField } from '@perspectra/world-pack/editor-config'
import { AutonomyPolicy, officialPackPlugins } from '../official-pack-metadata.ts'
import { pluginBook, saveModeSource } from './mode-source.ts'
const descriptor = officialPackPlugins.find(p => p.id === 'official-autonomy')!
const interval: ConfigField = { type: 'integer', minimum: 1, maximum: 100 },
  text: ConfigField = { type: 'string' },
  ids: ConfigField = { type: 'array', items: text, uniqueItems: true }
const trigger = (title: string, fields: Record<string, ConfigField>, required: string[]): ConfigField => ({
  title,
  type: 'object',
  properties: { ...fields, everyPlayerTurns: interval },
  required,
  additionalProperties: false,
})
const schemaFor = (definitionId: ConfigField): ConfigField => ({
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
                trigger('交互', { actionType: { const: 'interact' }, definitionId }, ['actionType']),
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
          interactions: {
            ...ids,
            description: '不选交互也可发言或移动。若要执行操作，在此勾选后仍需满足操作自身的授权和条件。',
          },
          locationIds: {
            ...ids,
            minItems: 1,
            description: '请选择角色获得自主机会时所在的地点。若要移动，起点和终点都要勾选。',
          },
          targetIds: {
            ...ids,
            description: '不设置时，此处不额外限制交互对象。设置后只允许所选对象，留空会阻止自主交互。',
          },
        },
      },
    },
  },
})
async function autonomySource(source: string) {
  const root = realpathSync(source),
    book = pluginBook(root, descriptor),
    { registry, menus, status, warnings, playerOnly } = await capabilityContent(root, { repairAutonomy: true })
  const declarations = status.statuses
  const names = registry.list('state')
  const activities = activityChoices(menus)
  const operations = new Map<string, string>()
  for (const op of registry.list('operation')) {
    if (op.operationKind !== 'activity' || !op.activity) operations.set(op.key, op.title)
    else if (op.operationRef)
      operations.set(op.operationRef.id, (menus.get(op.activity)?.title ?? op.activity) + ' · ' + op.title)
  }
  for (const activity of activities) {
    for (const op of activity.operations) {
      const short = activityOperationId(op.id)
      if (!operations.has(short)) operations.set(short, op.name)
    }
    // Only settlements emit an activity update. A binding alias can trigger a role,
    // but permission to execute it remains attached to the business operation.
    for (const binding of menus.get(activity.id)?.operationBindings ?? [])
      if (binding.mode !== 'allow') activity.operations.push({ id: binding.id, name: binding.label ?? binding.id })
  }
  // Both menus come from the same registry. A trigger observes a player
  // action, while interactions narrows what the awakened actor may do.
  const triggers = [...operations].map(([id, name]) => ({ id, name: playerOnly.has(id) ? name + '（仅玩家）' : name }))
  const executable = triggers.filter(op => !playerOnly.has(op.id))
  const labels = Object.fromEntries(triggers.map(row => [row.id, row.name]))
  return {
    ...book,
    schema: schemaFor({
      ...text,
      description: '指定玩家做出的交互。仅限玩家的交互也能唤醒角色。',
      ...(triggers.length ? { enum: triggers.map(row => row.id) } : {}),
    }),
    hints: [{ path: ['characters', '*', 'triggers', '*', 'definitionId'], choices: labels }],
    triggers,
    playerOnly,
    activityMenus: activities,
    statusKeys: names.map(({ key, title }) => ({ id: key, name: title })),
    declarations,
    managedStatuses: statusChoices({ status })
      .filter(s => registry.get('state', s.key)?.route === 'rules')
      .map(({ key, type, options }) => ({ key, type, ...(options ? { options } : {}) })),
    operations: executable,
    warning: warnings.join(' · '),
    // Only missing provider declarations can make a status unresolved during repair.
    allowUnknownStatus: Boolean(status.warning),
  }
}
function menu({
  declarations: _declarations,
  triggers: _triggers,
  playerOnly: _playerOnly,
  allowUnknownStatus: _allowUnknownStatus,
  ...book
}: Awaited<ReturnType<typeof autonomySource>>) {
  return book
}
export async function autonomyBook(source: string) {
  return menu(await autonomySource(source))
}
export async function autonomyCandidates(source: string, body: Record<string, unknown>) {
  if (!Array.isArray(body.path) || !body.path.every(p => typeof p === 'string')) throw new TypeError('需要字段路径数组')
  const book = await autonomySource(source)
  return {
    options:
      configCandidates(
        'autonomy',
        configObject(body.config ?? book.config),
        book,
        body.path,
        body.dictionary === true,
        false,
        book.triggers,
      ) ?? null,
  }
}
export function saveAutonomy(source: string, body: Record<string, unknown>) {
  return saveModeSource(
    source,
    body,
    descriptor,
    autonomySource,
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
          definitionIds: book.triggers.map(c => c.id),
        },
        book.player,
      )
      validateStatusTriggers(policy.roles, book.declarations, { allowUnknown: book.allowUnknownStatus })
      const original = book.config?.characters
      for (const [index, role] of policy.roles.entries()) {
        const previous = Array.isArray(original)
          ? original.map(configObject).find(r => r.characterId === role.characterId)
          : undefined
        const prior = Array.isArray(previous?.triggers) ? previous.triggers.map(configObject) : []
        const grants = Array.isArray(previous?.interactions) ? previous.interactions : []
        for (const [i, id] of role.interactions.entries()) {
          if (book.playerOnly.has(id) && !grants.includes(id))
            throw new TypeError(
              '交互 ' +
                id +
                ' 仅限玩家，可设为触发来源。若要让角色执行，请先在日常交互中允许角色使用。 · /characters/' +
                index +
                '/interactions/' +
                i,
            )
        }
        for (const trigger of role.triggers) {
          if (!('activityKey' in trigger)) continue
          if (
            book.activityMenus.some(
              a => a.id === trigger.activityKey && a.operations.some(o => o.id === trigger.operation),
            )
          )
            continue
          if (prior.some(t => t.activityKey === trigger.activityKey && t.operation === trigger.operation)) continue
          throw new TypeError('活动中找不到操作：' + trigger.activityKey + ' › ' + trigger.operation)
        }
      }
    },
  ).then(menu)
}
