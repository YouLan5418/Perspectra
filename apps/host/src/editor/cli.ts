import { capabilityManual, compareCapabilities } from '../authoring-report.ts'
import { projectCapabilities } from './capabilities.ts'
import { queryAssistantCapabilities } from './assistant-capabilities.ts'
import { readFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { startEditorServer } from './server.ts'
import { previewRpg } from './rpg-play.ts'
import { previewActivityPage, previewInteractions } from './activity-page-preview.ts'
import type { HostPluginSettings } from '../host-plugin-settings.ts'
import { withAuthoringPlugins } from '../authoring-installation.ts'
import { editorCommand } from './commands.ts'
import { EditConflict, readProject } from './project.ts'
import { createWorld } from './workspace.ts'

export function runEditorCli(args: string[], settings: readonly HostPluginSettings[] = []) {
  return withAuthoringPlugins(settings, () => executeEditorCli(args, settings))
}

async function executeEditorCli(args: string[], settings: readonly HostPluginSettings[]) {
  const [command, source, arg, extra] = args
  const savedActionsUsage = 'worldpack editor save-inspect <save-dir> [entity-id]'
  if (command === 'save-inspect') {
    if (source === '--help')
      return {
        usage: savedActionsUsage,
        description:
          '只读检查已关闭故事线的未决外部行动。指定物品 ID 时同时列出容器与保管流转历史。仅供作者排查，不能直接提供给角色。',
      }
    if (!source || source.startsWith('--') || arg?.startsWith('--') || extra !== undefined || settings.length)
      throw new TypeError(savedActionsUsage)
    const { inspectSavedActions } = await import('./upgrade-check.ts')
    return inspectSavedActions(source, arg)
  }
  const upgradeUsage = 'worldpack editor upgrade-check <pack> <save-dir> [--layer <dir>]...'
  if (command === 'upgrade-check') {
    if (source === '--help')
      return {
        usage: upgradeUsage,
        description: '预检已停止的存档与候选源包的兼容性，不执行升级。多层按参数顺序组合，不兼容时退出码为 2。',
      }
    if (!source || !arg || source.startsWith('--') || arg.startsWith('--') || settings.length)
      throw new TypeError(upgradeUsage)
    const layers: string[] = []
    for (let i = 3; i < args.length; i += 2) {
      const layer = args[i + 1]
      if (args[i] !== '--layer' || !layer || layer.startsWith('--')) throw new TypeError(upgradeUsage)
      layers.push(layer)
    }
    const { checkSaveUpgrade } = await import('./upgrade-check.ts')
    return checkSaveUpgrade(source, arg, layers)
  }
  const placementUsage = 'worldpack editor item-placement <pack> [request.json]'
  const exitsUsage = 'worldpack editor location-exits <pack> [request.json]'
  if (command === 'location-exits' && source === '--help')
    return {
      usage: exitsUsage,
      description:
        '只读预览单向出口。省略请求列出全部地点。传 id 读取单个地点，用 exits 指定可到达的地点 ID，[] 禁止普通移动离开，null 解除限制。将 saveRequest 单独交给 record-save 保存。',
      example: { id: 'location:start', exits: ['location:library'] },
    }
  const templateUsage = 'worldpack editor item-template-save <pack> <request.json>'
  if (command === 'item-template-save' && source === '--help')
    return {
      usage: templateUsage,
      description:
        '从现有物品创建新模板。传 id、templateId 和 records 中该物品的 values 作为 base。仅复制名称、种类和容器状态，已有模板不会被覆盖。',
    }
  if (command === 'item-placement' && source === '--help')
    return {
      usage: placementUsage,
      description:
        '只读预览开局物品。characterId 会附加观察依据，作者输出仍包含隐藏物品。用 id 选择物品，或提供 base: null 和 values 创建草稿。确认后将 saveRequest 单独交给 record-save。',
      examples: [
        { characterId: 'character:player' },
        { id: 'entity:key', values: { containerId: 'entity:box' } },
        { base: null, values: { kind: 'box', access: 'closed-transparent', holderId: 'character:player' } },
      ],
      fields:
        'values 可写 name、kind、locationId、holderId、containerId、access、templateId。指定 applyTemplate: true 套用模板字段。用 records 核对 ID 和枚举。',
    }
  const assistantUsage =
    'worldpack editor assistant-capabilities <pack> [--query <text>] [--activity <key>] [--plugins <settings.json>]'
  if (command === 'assistant-capabilities') {
    if (source === '--help' && args.length === 2) return { usage: assistantUsage }
    if (!source || source.startsWith('--')) throw new TypeError(assistantUsage)
    let query: string | undefined, activity: string | undefined
    for (let i = 2; i < args.length; i += 2) {
      const name = args[i],
        value = args[i + 1]?.trim()
      if (!value || value.startsWith('--')) throw new TypeError(assistantUsage)
      if (name === '--query' && query === undefined) query = value
      else if (name === '--activity' && activity === undefined) activity = value
      else throw new TypeError(assistantUsage)
    }
    return queryAssistantCapabilities(source, query, activity)
  }
  const usage =
    'worldpack editor serve [pack] [--no-open] | capabilities <pack> [id] [--include-gameplay] | capability-docs <pack> | capability-report <pack> | capability-check <pack> <previous.json> | create <new-dir> <opening.json> | world-setup/knowledge <pack> [request.json] | operation-grants/interactions-draft/interaction-script/interaction-preview/stage/stage-style/actor-tree/autonomy/reflection/communication/trpg/cards/plugin-requirements/pacing/gameplay/plugin-configs/scripts/activity-pages/overview/activity-references/open/records/pack-flow/event-candidates/knowledge-fields/knowledge-candidates/presets/preset-candidates/preset-validate <pack> | operation-grants-save/interaction-script-save/interaction-script-draft/interaction-script-assist/stage-save/stage-style-save/stage-candidates/stage-art-import/stage-art-preview/autonomy-enable/autonomy-save/reflection-save/reflection-references/communication-enable/communication-save/world-setup-save/world-setup-candidates/mode-candidates/mode-references/plugin-requirements-save/pacing-save/pacing-references/cards-enable/cards-save/trpg-enable/trpg-save/plugin-config-save/item-uses/item-actions-save/rpg-cue-candidates/rpg-cue-play/rpg-journey-play/rpg-item-play/rpg-exit-play/rpg-enable/rpg-save/rpg-play/rpg-preview/script-read/script-save/script-assist/ruling-candidates/activity-page-candidates/activity-page-save/activity-page-import/activity-page-preview/preset-save/preset-assist/preset-play/preset-sample/preset-references/knowledge-save/knowledge-budget/knowledge-condition/event-references/knowledge-references/knowledge-assist/knowledge-play/save/play/assist/rule-save/rule-assist/rule-candidates/rule-references/state-references/rule-play/record-save/place-character/location-opening-active/interactions-draft-save/interactions-eject/location-opening-save/record-assist/candidates/references/opening <pack> <request.json> | export <pack> <new-dir>'
  if (!command || command === '--help')
    return {
      usage:
        assistantUsage +
        ' | ' +
        savedActionsUsage +
        ' | ' +
        upgradeUsage +
        ' | ' +
        usage +
        ' | ' +
        placementUsage +
        ' | ' +
        exitsUsage +
        ' | ' +
        templateUsage +
        ' | worldpack editor operation-tool-guidance <pack>' +
        ' | tables/tests-book <pack> | tables-save/tables-preview/tests-save/tests-delete <pack> <request.json> | tests-run/interaction-preview <pack> [request.json] | tests-export <pack> <new-dir> [--plugins <settings.json>]',
    }
  if (extra && command !== 'capabilities') throw new TypeError(usage)
  if (
    (command === 'serve' && (arg === undefined || arg === '--no-open')) ||
    (command === 'interaction-preview' && source) ||
    ((command === 'activity-page-preview' || command === 'rpg-preview') && source && arg)
  ) {
    const pack = source === '--no-open' ? undefined : source
    if (pack && command === 'serve') readProject(pack)
    const server =
      command === 'serve'
        ? await startEditorServer(pack ?? process.cwd(), {
            home: !pack,
            picker: true,
            installedPlugins: () => settings,
          })
        : command === 'interaction-preview'
          ? await previewInteractions(
              source!,
              arg ? JSON.parse((await readFile(arg, 'utf8')).replace(/^\uFEFF/, '')) : {},
            )
          : await (command === 'rpg-preview' ? previewRpg : previewActivityPage)(
              source!,
              JSON.parse((await readFile(arg!, 'utf8')).replace(/^\uFEFF/, '')),
            )
    process.stdout.write(
      JSON.stringify({ command, url: server.url, ...('started' in server ? { started: server.started } : {}) }) + '\n',
    )
    if (command === 'serve' && !args.includes('--no-open')) {
      const [app, ...params] =
        process.platform === 'win32'
          ? ['rundll32.exe', 'url.dll,FileProtocolHandler', server.url]
          : [process.platform === 'darwin' ? 'open' : 'xdg-open', server.url]
      const child = spawn(app!, params, { detached: true, stdio: 'ignore', windowsHide: true })
      child.on('error', () => {})
      child.unref()
    }
    await new Promise<void>(done => {
      const timer = setInterval(() => {
        if (Date.now() - server.lastActivity() > 3600_000) stop()
      }, 60_000)
      function stop() {
        clearInterval(timer)
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        done()
      }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    })
    await server.close()
    return { closed: true }
  }
  if (!source) throw new TypeError(usage)
  if (command === 'capabilities') {
    let id: string | undefined
    let includeGameplayDeclarations = false
    for (const option of args.slice(2)) {
      if (option === '--include-gameplay' && !includeGameplayDeclarations) {
        includeGameplayDeclarations = true
      } else if (!option.startsWith('--') && id === undefined) id = option
      else throw new TypeError(usage)
    }
    return editorCommand(source, {
      operation: command,
      ...(id === undefined ? {} : { id }),
      ...(includeGameplayDeclarations ? { includeGameplayDeclarations: true } : {}),
    })
  }
  if (command === 'capability-docs' || command === 'capability-report' || command === 'capability-check') {
    if (args.length !== (command === 'capability-check' ? 3 : 2)) throw new TypeError(usage)
    const book = await projectCapabilities(source)
    const summary = { packId: book.packId, packHash: book.packHash, warnings: book.warnings }
    if (command === 'capability-docs') return { ...summary, markdown: capabilityManual(book) }
    if (command === 'capability-report') return { ...summary, ...book.coverage }
    const before = JSON.parse((await readFile(arg!, 'utf8')).replace(/^\uFEFF/, ''))
    return { ...summary, ...compareCapabilities(book, before) }
  }
  if (command === 'tests-run') {
    const request = arg ? JSON.parse((await readFile(arg, 'utf8')).replace(/^\uFEFF/, '')) : {}
    const controller = new AbortController()
    const cancel = () => controller.abort()
    process.once('SIGINT', cancel)
    process.once('SIGTERM', cancel)
    try {
      return await editorCommand(source, { operation: command, ids: request.ids }, undefined, controller.signal)
    } finally {
      process.off('SIGINT', cancel)
      process.off('SIGTERM', cancel)
    }
  }
  if (
    [
      'gameplay',
      'plugin-configs',
      'tests-book',
      'tables',
      'stage',
      'stage-style',
      'interaction-script',
      'operation-grants',
      'operation-tool-guidance',
      'interactions-draft',
      'event-candidates',
      'world-setup',
      'trpg',
      'cards',
      'plugin-requirements',
      'pacing',
      'communication',
      'actor-tree',
      'autonomy',
      'reflection',
      'scripts',
      'activity-pages',
      'overview',
      'activity-references',
      'open',
      'records',
      'location-exits',
      'item-placement',
      'pack-flow',
      'knowledge',
      'knowledge-fields',
      'knowledge-candidates',
      'presets',
      'preset-candidates',
      'preset-validate',
    ].includes(command) &&
    !arg
  )
    return editorCommand(source, { operation: command })
  if ((command === 'export' || command === 'tests-export') && arg)
    return editorCommand(source, { operation: command }, arg)
  if (
    [
      'activity-references',
      'save',
      'plugin-config-save',
      'tests-save',
      'tests-delete',
      'tables-save',
      'tables-preview',
      'stage',
      'stage-save',
      'stage-style-save',
      'stage-candidates',
      'stage-art-import',
      'stage-art-preview',
      'world-setup',
      'world-setup-save',
      'world-setup-candidates',
      'play',
      'assist',
      'create',
      'item-uses',
      'item-actions-save',
      'rpg-exit-play',
      'rpg-item-play',
      'rpg-journey-play',
      'rpg-cue-candidates',
      'rpg-cue-play',
      'rpg-enable',
      'trpg-save',
      'trpg-enable',
      'cards-enable',
      'cards-save',
      'plugin-requirements-save',
      'pacing-save',
      'pacing-references',
      'mode-references',
      'communication-enable',
      'communication-save',
      'actor-tree-enable',
      'actor-tree-save',
      'autonomy-enable',
      'autonomy-save',
      'reflection-save',
      'reflection-references',
      'mode-candidates',
      'rpg-save',
      'rpg-play',
      'activity-page-candidates',
      'interaction-script-save',
      'operation-grants-save',
      'interactions-draft-save',
      'interactions-eject',
      'place-character',
      'location-opening-active',
      'interaction-script-draft',
      'interaction-script-assist',
      'script-read',
      'script-save',
      'script-assist',
      'ruling-candidates',
      'activity-page-import',
      'activity-page-save',
      'rule-candidates',
      'event-references',
      'rule-references',
      'state-references',
      'rule-save',
      'rule-assist',
      'rule-play',
      'preset-save',
      'preset-assist',
      'preset-play',
      'preset-sample',
      'preset-references',
      'knowledge',
      'knowledge-save',
      'knowledge-condition',
      'knowledge-budget',
      'knowledge-references',
      'knowledge-assist',
      'knowledge-play',
      'record-save',
      'location-exits',
      'item-template-save',
      'item-placement',
      'location-opening-save',
      'record-assist',
      'candidates',
      'references',
      'opening',
    ].includes(command) &&
    arg
  ) {
    const body = JSON.parse((await readFile(arg, 'utf8')).replace(/^\uFEFF/, ''))
    if (command === 'create') return createWorld(source, body)
    try {
      return await editorCommand(source, { ...body, operation: command })
    } catch (error) {
      if (!(error instanceof EditConflict)) throw error
      process.exitCode = 1
      return error.details()
    }
  }
  throw new TypeError(usage)
}
