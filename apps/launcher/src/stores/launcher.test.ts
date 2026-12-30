import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import HomeStage from '../components/HomeStage.vue'
const bridge = vi.hoisted(() => ({
  request: vi.fn(),
  open: vi.fn(),
  creator: vi.fn(),
  editor: vi.fn(),
  list: vi.fn(),
  setKey: vi.fn(),
  keyStatus: vi.fn(),
  setSecret: vi.fn(),
  secretStatus: vi.fn(),
  inspect: vi.fn(),
  packConfig: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true }))
vi.mock('../services/desktop.ts', () => ({
  coreRequest: bridge.request,
  readPackConfiguration: bridge.packConfig,
  openGame: bridge.open,
  openCreator: bridge.creator,
  openEditorPage: bridge.editor,
  listConnectionModels: bridge.list,
  setConnectionKey: bridge.setKey,
  connectionKeyStatus: bridge.keyStatus,
  setPluginSecret: bridge.setSecret,
  pluginSecretStatus: bridge.secretStatus,
  inspectPlugin: bridge.inspect,
}))
import { useLauncherStore } from './launcher.ts'
const endpoint = 'http://127.0.0.1:8046/v1/chat/completions'
const connectionId = '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'
const connection = { id: connectionId, name: '本地', protocol: 'openai' as const, endpoint }
const snapshot = () => ({
  packs: [{ id: 'pack:real', version: '1.0.0', title: '真实包', path: 'local', hash: 'hash' }],
  instances: [
    {
      id: 'instance-1',
      packageId: 'pack:real',
      packageVersion: '1.0.0',
      packHash: 'hash',
      name: '实例',
      lastPlayedAt: null,
      needsModel: false,
      brokenConnection: false,
      models: { decision: { connectionId, model: 'actual-model' } },
    },
  ],
  frontends: {},
  connections: [connection],
  dataDirectory: 'private-data',
  core: { state: 'idle', mode: 'real' },
})
beforeEach(() => {
  setActivePinia(createPinia())
  for (const mock of Object.values(bridge)) mock.mockReset()
  bridge.request.mockImplementation(async () => snapshot())
  bridge.keyStatus.mockResolvedValue([])
})
it('native initialization starts empty and uses Core metadata rather than fixtures', async () => {
  const store = useLauncherStore()
  expect(store.packages).toEqual([])
  expect(store.instances).toEqual([])
  await store.initialize()
  expect(store.selectedPackage?.id).toBe('pack:real')
  expect(store.currentModel?.model).toBe('actual-model')
  expect(store.currentInstance?.nodes[0]?.turn).toBe(0)
  expect(store.core.mode).toBe('real')
})
it('starts a game without sending any key from the page', async () => {
  const store = useLauncherStore()
  await store.initialize()
  await store.startGame()
  expect(bridge.request).toHaveBeenCalledWith('start', { instanceId: 'instance-1' })
})
it('工作台启动按作品恢复已选档案，沿用正常的启动和浏览器打开流程', async () => {
  const store = useLauncherStore()
  const base = snapshot()
  const other = { ...base.packs[0]!, id: 'pack:other' }
  const selected = { ...base.instances[0]!, id: 'selected' }
  const library = { ...base, packs: [...base.packs, other], instances: [...base.instances, selected] }
  bridge.request.mockImplementation(async op => ({
    ...library,
    ...(op === 'snapshot' && { editorLaunch: 'pack:real' }),
    ...(op === 'start' && { core: { state: 'running', mode: 'real', instanceId: 'selected' } }),
  }))
  await store.initialize()
  store.selectInstance('selected')
  store.selectPackage(other.id)
  const target = await store.refresh()
  expect(target).toBe('pack:real')
  await store.startFromEditor(target!)
  expect(store.selectedPackageId).toBe('pack:real')
  expect(bridge.request).toHaveBeenLastCalledWith('start', { instanceId: 'selected' })
  expect(bridge.open).toHaveBeenCalledTimes(1)
})
it('工作台第一次启动只建立一个正式档案，未配置模型或连接失效时返回模型设置', async () => {
  const store = useLauncherStore()
  const base = snapshot()
  const first = base.instances[0]!
  let created = false
  bridge.request.mockImplementation(async op => {
    if (op === 'create') created = true
    return { ...base, instances: created ? [{ ...first, needsModel: true, models: undefined }] : [] }
  })
  await store.initialize()
  expect(await store.startFromEditor('pack:real')).toBe('model')
  expect(await store.startFromEditor('pack:real')).toBe('model')
  expect(bridge.request.mock.calls.filter(([op]) => op === 'create')).toHaveLength(1)
  bridge.request.mockResolvedValue({ ...base, instances: [{ ...first, brokenConnection: true }] })
  expect(await store.startFromEditor('pack:real')).toBe('model')
  expect(bridge.request.mock.calls.some(([op]) => op === 'start')).toBe(false)
  expect(bridge.open).not.toHaveBeenCalled()
})
it('keeps embedding drafts independent, validates typed models, and saves connection references only', async () => {
  const store = useLauncherStore()
  await store.initialize()
  store.resetPreferencesDraft()
  expect(store.preferencesDraft.embeddings).toMatchObject({
    memory: 'auto',
    attention: 'off',
    advanced: {
      memory: { ollamaModel: 'embeddinggemma-2:latest', passageTokens: 220 },
      attention: { attentionThreshold: 0.82 },
    },
  })
  store.preferencesDraft.embeddings.memory = { connectionId, model: '' }
  await expect(store.applyPreferences()).rejects.toThrow('嵌入模型')
  const embeddings = {
    memory: { connectionId, model: 'test-vector' },
    attention: 'e5' as const,
    advanced: store.preferencesDraft.embeddings.advanced,
  }
  store.preferencesDraft.embeddings = embeddings
  store.preferencesDraft.embeddings.advanced.attention.attentionThreshold = 0.9
  bridge.request.mockResolvedValue({ ...snapshot(), preferences: { embeddings } })
  await store.applyPreferences()
  expect(bridge.request).toHaveBeenCalledWith('preferences', expect.objectContaining({ embeddings }))
  const draft = store.preferencesDraft.embeddings.memory
  if (typeof draft === 'string') throw new Error('expected a provider')
  draft.model = 'other'
  expect(store.preferencesDirty).toBe(true)
  store.resetPreferencesDraft()
  expect(store.preferencesDraft.embeddings).toEqual(embeddings)
})

it('keeps unavailable packages visible and blocks them without blocking other games', async () => {
  const original = snapshot()
  const error = '世界包无法读取或校验；请恢复包文件后重新载入。'
  bridge.request.mockResolvedValue({
    ...original,
    packs: [...original.packs, { ...original.packs[0], id: 'pack:healthy' }],
    packDetails: { 'pack:real': { description: '', hasCover: false, error } },
  })
  const store = useLauncherStore()
  await store.initialize()
  expect(store.initialized).toBe(true)
  expect(store.selectedPackage?.validation).toEqual({ status: 'blocked', issues: [error], simulated: false })
  expect(store.packages.find(pack => pack.id === 'pack:healthy')?.validation.status).toBe('ready')
  expect(store.currentInstance?.id).toBe('instance-1')
  bridge.request.mockResolvedValue(original)
  await store.refresh()
  expect(store.selectedPackage?.validation.status).toBe('ready')
})

it('saves the connection before its key and remembers that a key is stored', async () => {
  const store = useLauncherStore()
  await store.initialize()
  expect(await store.saveConnection(connection, 'K')).toBe(true)
  expect(bridge.request).toHaveBeenCalledWith('connection-save', { connection })
  expect(bridge.setKey).toHaveBeenCalledWith(connectionId, 'K')
  expect(bridge.request.mock.invocationCallOrder.at(-1)!).toBeLessThan(bridge.setKey.mock.invocationCallOrder[0]!)
  expect(store.storedKeys.has(connectionId)).toBe(true)
  await store.saveConnection(connection)
  expect(bridge.setKey).toHaveBeenCalledTimes(1)
})

it('密钥写入失败会保留连接，不回显凭据错误的原文，重试复用同一连接', async () => {
  const store = useLauncherStore()
  bridge.request.mockResolvedValueOnce({ ...snapshot(), connections: [], instances: [] })
  await store.initialize()
  expect(store.chatConnections).toHaveLength(0)
  bridge.setKey.mockRejectedValueOnce('fixture-key')
  expect(await store.saveConnection(connection, 'fixture-key')).toBe(false)
  expect(store.chatConnections.map(item => item.id)).toEqual([connectionId])
  expect(store.notice).toContain('连接已保存')
  expect(store.notice).not.toContain('fixture-key')
  expect(store.storedKeys.has(connectionId)).toBe(false)
  expect(await store.saveConnection(connection, 'fixture-key')).toBe(true)
  expect(store.chatConnections.map(item => item.id)).toEqual([connectionId])
  expect(store.storedKeys.has(connectionId)).toBe(true)
  expect(bridge.list).not.toHaveBeenCalled()
})

it('forgets the stored key when a connection moves to another host', async () => {
  bridge.keyStatus.mockResolvedValue([connectionId])
  const store = useLauncherStore()
  await store.initialize()
  expect(store.storedKeys.has(connectionId)).toBe(true)
  await store.saveConnection({ ...connection, endpoint: 'http://127.0.0.1:8046/v2/chat/completions' })
  expect(store.storedKeys.has(connectionId)).toBe(true)
  await store.saveConnection({ ...connection, endpoint: 'https://gateway.example/v1/chat/completions' })
  expect(store.storedKeys.has(connectionId)).toBe(false)
})

it('keeps a readable error when a model list cannot be fetched', async () => {
  const store = useLauncherStore()
  await store.initialize()
  bridge.list.mockRejectedValueOnce('此接口不提供模型列表；可直接输入模型标识。')
  await store.refreshModels(connectionId)
  expect(store.modelLists[connectionId]).toEqual({
    models: [],
    loading: false,
    error: expect.stringContaining('不提供模型列表'),
  })
  bridge.list.mockResolvedValueOnce(['a', 'b'])
  await store.refreshModels(connectionId)
  expect(store.modelLists[connectionId]).toEqual({ models: ['a', 'b'], loading: false })
})

it('saves a connection cache override without changing its credential', async () => {
  const store = useLauncherStore()
  await store.initialize()
  bridge.setKey.mockClear()
  expect(await store.saveConnection({ ...connection, cacheMode: 'prompt-key' })).toBe(true)
  expect(bridge.request).toHaveBeenCalledWith('connection-save', {
    connection: { ...connection, cacheMode: 'prompt-key' },
  })
  expect(bridge.setKey).not.toHaveBeenCalled()
})

it('只让 Core 沿用有效的历史配置，不会擅自选择列表第一项', async () => {
  const store = useLauncherStore()
  await store.initialize()
  await store.newInstance('新实例')
  expect(bridge.request).toHaveBeenCalledWith('create', {
    packageId: 'pack:real',
    name: '新实例',
  })
  expect(bridge.list).not.toHaveBeenCalled()
  bridge.request.mockImplementation(async () => ({ ...snapshot(), connections: [] }))
  await store.refresh()
  await store.newInstance('无连接')
  expect(bridge.request).toHaveBeenLastCalledWith('create', { packageId: 'pack:real', name: '无连接' })
  bridge.request.mockImplementation(async () => ({
    ...snapshot(),
    lastModels: { decision: { connectionId, model: 'kept' } },
  }))
  await store.refresh()
  bridge.list.mockClear()
  await store.newInstance('沿用')
  expect(bridge.list).not.toHaveBeenCalled()
  expect(bridge.request).toHaveBeenLastCalledWith('create', { packageId: 'pack:real', name: '沿用' })
  bridge.request.mockImplementation(async () => ({
    ...snapshot(),
    lastModels: { decision: { connectionId: '00000000-0000-4000-8000-000000000000', model: 'deleted' } },
  }))
  await store.refresh()
  await store.newInstance('连接已删')
  expect(bridge.request).toHaveBeenLastCalledWith('create', {
    packageId: 'pack:real',
    name: '连接已删',
  })
  expect(bridge.list).not.toHaveBeenCalled()
})

it('建局回执中断后先核对游戏库，已成功建局就不再导入或创建', async () => {
  const store = useLauncherStore()
  let created = false
  bridge.request.mockImplementation(async op => {
    if (op === 'create') {
      created = true
      throw new Error('回执中断')
    }
    return { ...snapshot(), instances: created ? snapshot().instances : [] }
  })
  await store.initialize()
  expect(await store.loadRealPackage('demo.zip')).toBe(true)
  expect(await store.ensureFirstGame('pack:real')).toBe(false)
  expect(await store.ensureFirstGame('pack:real', true)).toBe(true)
  expect(store.currentInstance?.id).toBe('instance-1')
  expect(bridge.request.mock.calls.filter(([op]) => op === 'load' || op === 'create')).toHaveLength(2)
})

it('打开浏览器失败不重启进程，重开成功后清除恢复提示', async () => {
  const store = useLauncherStore()
  bridge.request.mockImplementation(async op => ({
    ...snapshot(),
    ...(op === 'start' ? { core: { state: 'running', mode: 'real', instanceId: 'instance-1' } } : {}),
  }))
  await store.initialize()
  bridge.open.mockRejectedValueOnce(new Error('failed'))
  await Promise.all([store.startGame(), store.startGame()])
  expect(store.running).toBe(true)
  expect(store.launchIssue?.kind).toBe('open')
  expect(store.notice).toBe('')
  await store.startGame()
  await Promise.all([store.reopenGame(), store.reopenGame()])
  expect(store.launchIssue).toBeUndefined()
  expect(bridge.open).toHaveBeenCalledTimes(2)
  expect(bridge.request.mock.calls.filter(([op]) => op === 'start')).toHaveLength(1)
})

it('另开后启动失败只重试当前线，不会再创建分支', async () => {
  const store = useLauncherStore()
  const base = snapshot()
  const { createMockInstance } = await import('../mock.ts')
  const { storylines, nodes } = createMockInstance()
  const main = storylines[0]!
  let currentStorylineId = main.id
  let starts = 0
  bridge.request.mockImplementation(async (op, data) => {
    if (op === 'story-fork') {
      currentStorylineId = 'fork'
      storylines.push({
        ...main,
        id: 'fork',
        name: data.name,
        parentNodeId: data.nodeId,
        currentNodeId: data.nodeId,
        parentStorylineId: main.id,
      })
    }
    if (op === 'start' && ++starts === 1) throw new Error('启动中断')
    return {
      ...base,
      instances: [{ ...base.instances[0], storylines, nodes, currentStorylineId }],
      ...(starts > 1
        ? { core: { state: 'running', mode: 'real', instanceId: 'instance-1', storylineId: 'fork' } }
        : {}),
    }
  })
  await store.initialize()
  expect(await store.loadPoint(main.id, main.currentNodeId)).toBe(true)
  expect(store.running).toBe(false)
  expect(store.currentStoryline?.id).toBe('fork')
  expect(store.launchIssue?.message).toMatch(/已创建并保留新时间线.*启动中断/)
  expect(bridge.open).not.toHaveBeenCalled()
  await store.startGame()
  expect(store.running).toBe(true)
  expect(store.launchIssue).toBeUndefined()
  expect(bridge.request.mock.calls.map(([op]) => op).filter(op => op === 'start' || op.startsWith('story-'))).toEqual([
    'story-fork',
    'start',
    'start',
  ])
  expect(bridge.open).toHaveBeenCalledTimes(1)
})

it('forwards only an explicitly confirmed digest and scopes revoke to the selected instance', async () => {
  const store = useLauncherStore()
  await store.initialize()
  await store.inspectFrontend()
  expect(bridge.request).toHaveBeenCalledWith('frontend-inspect', { instanceId: 'instance-1' })
  await store.grantFrontend('digest', true)
  expect(bridge.request).toHaveBeenCalledWith('frontend-grant', {
    instanceId: 'instance-1',
    expectedDigest: 'digest',
    confirmed: true,
  })
  await store.revokeFrontend()
  expect(bridge.request).toHaveBeenCalledWith('frontend-revoke', { instanceId: 'instance-1' })
})

it('uses real saved nodes and persists storyline operations through Core instead of changing a mock pointer', async () => {
  const original = snapshot()
  const nodes = [
    { id: 'node-root', parentNodeId: null, turn: 1, title: '原始节点', summary: '', createdAt: '2026-10-07T00:00:00Z' },
    {
      id: 'node-main-future',
      parentNodeId: 'node-root',
      turn: 2,
      title: '原线未来',
      summary: '',
      createdAt: '2026-10-07T00:01:00Z',
    },
    {
      id: 'node-child',
      parentNodeId: 'node-root',
      turn: 2,
      title: '另一种选择',
      summary: '',
      createdAt: '2026-10-07T00:02:00Z',
    },
  ]
  const lines = [
    {
      id: 'main',
      name: '主故事线',
      parentStorylineId: null,
      parentNodeId: null,
      currentNodeId: 'node-main-future',
      source: { kind: 'original', label: '本地实例', storylineId: null, nodeId: null, turn: 0 },
    },
    {
      id: 'child',
      name: '另一种未来',
      parentStorylineId: 'main',
      parentNodeId: 'node-root',
      currentNodeId: 'node-child',
      source: { kind: 'local', label: '主故事线', storylineId: 'main', nodeId: 'node-root', turn: 1 },
    },
  ]
  let current = 'child'
  bridge.request.mockImplementation(async (operation, data) => {
    if (operation === 'story-select') current = data.storylineId
    return {
      ...original,
      instances: [{ ...original.instances[0]!, currentStorylineId: current, storylines: lines, nodes }],
    }
  })
  const store = useLauncherStore()
  await store.initialize()
  expect(store.currentStoryline?.id).toBe('child')
  expect(store.currentHistory.map(n => n.id)).toEqual(['node-root', 'node-child'])
  await store.selectStoryline('main')
  expect(bridge.request).toHaveBeenCalledWith('story-select', { instanceId: 'instance-1', storylineId: 'main' })
  expect(store.currentHistory.map(n => n.id)).toEqual(['node-root', 'node-main-future'])
  await store.forkStory('node-root', '新线')
  expect(bridge.request).toHaveBeenCalledWith('story-fork', {
    instanceId: 'instance-1',
    nodeId: 'node-root',
    name: '新线',
  })
  // Saving progress moved to the game page toolbar; the launcher only switches, forks, imports and exports.
  expect('saveStoryNode' in store).toBe(false)
})

it('restores the prior selection when loading across lines fails, without starting the wrong save', async () => {
  const base = snapshot()
  const { createMockInstance } = await import('../mock.ts')
  const { storylines, nodes } = createMockInstance()
  let id = storylines[0]!.id
  bridge.request.mockImplementation(async (op, data) => {
    if (op === 'story-select') id = data.storylineId
    if (op === 'story-fork') throw new Error('无法恢复此保存点')
    return { ...base, instances: [{ ...base.instances[0], storylines, nodes, currentStorylineId: id }] }
  })
  const store = useLauncherStore()
  await store.initialize()
  expect(await store.loadPoint(storylines[2]!.id, storylines[2]!.currentNodeId)).toBe(false)
  expect(store.currentStoryline?.id).toBe(storylines[0]!.id)
  expect(store.notice).toContain('无法恢复此保存点')
  expect(bridge.request.mock.calls.map(([op]) => op).filter(op => op === 'start' || op.startsWith('story-'))).toEqual([
    'story-select',
    'story-fork',
    'story-select',
  ])
  expect(bridge.open).not.toHaveBeenCalled()
})

it('only opens Studio debugging during a running game and reports failures', async () => {
  const store = useLauncherStore()
  await store.initialize()
  await store.openCreator()
  expect(bridge.creator).not.toHaveBeenCalled()
  bridge.request.mockResolvedValue({ ...snapshot(), core: { state: 'running', mode: 'real' } })
  await store.refresh()
  await store.openCreator()
  expect(bridge.creator).toHaveBeenCalledOnce()
  expect(store.notice).toContain('Perspectra Studio')
  bridge.creator.mockRejectedValueOnce(new Error('游戏尚未启动。'))
  await store.openCreator()
  expect(store.notice).toBe('游戏尚未启动。')
})

it('exports the selected node and selects a newly imported independent instance', async () => {
  const store = useLauncherStore()
  await store.initialize()
  const data = snapshot()
  bridge.request.mockImplementation(async operation =>
    operation === 'story-import'
      ? { ...data, instances: [...data.instances, { ...data.instances[0]!, id: 'imported-instance', name: '导入' }] }
      : data,
  )
  await store.exportStory('saved-node', 'C:/share.perspectra-story')
  expect(bridge.request).toHaveBeenCalledWith('story-export', {
    instanceId: 'instance-1',
    nodeId: 'saved-node',
    path: 'C:/share.perspectra-story',
  })
  await store.importStory('C:/share.perspectra-story', '导入')
  expect(bridge.request).toHaveBeenCalledWith('story-import', {
    packageId: 'pack:real',
    path: 'C:/share.perspectra-story',
    name: '导入',
  })
  expect(store.selectedInstanceId).toBe('imported-instance')
  expect(store.instances).toHaveLength(2)
})

it('applies appearance without changing the running instance', async () => {
  const store = useLauncherStore()
  await store.initialize()
  store.core = { state: 'running', mode: 'real', instanceId: 'instance-1' }
  bridge.request.mockResolvedValue({
    ...snapshot(),
    preferences: { theme: 'dark', largeText: true },
    core: { state: 'running', mode: 'real', instanceId: 'instance-1' },
  })
  expect(await store.savePreferences('dark', true)).toBe(true)
  expect(bridge.request).toHaveBeenLastCalledWith('preferences', { theme: 'dark', largeText: true })
  expect(store.theme).toBe('dark')
  expect(store.largeText).toBe(true)
  expect(store.core.state).toBe('running')
})

it('saves play settings for the selected package and restores global reading preferences', async () => {
  const { playSettings } = await import('@perspectra/host/play-settings')
  const store = useLauncherStore()
  await store.initialize()
  const settings = playSettings({ maximumWaves: 5 })
  bridge.request.mockResolvedValue({
    ...snapshot(),
    playSettings: { 'pack:real': settings },
    preferences: { largeText: false, reading: { fontSize: 22, lineHeight: 2, autoFollow: false } },
  })
  expect(await store.savePlaySettings(settings)).toBe(true)
  expect(bridge.request).toHaveBeenLastCalledWith('play-settings', { packageId: 'pack:real', settings })
  expect(store.currentPlaySettings.maximumWaves).toBe(5)
  expect(store.reading.autoFollow).toBe(false)
  expect(store.currentModel?.model).toBe('actual-model')
})

it('keeps plugin drafts separate from playback preferences and saves through the preferences operation', async () => {
  const store = useLauncherStore()
  await store.initialize()
  store.resetPreferencesDraft()
  expect(store.hostPlugins).toEqual([])
  const plugin = { id: 'tts', path: 'C:/plugins/tts.mjs', nativeAllowed: true, enabled: true }
  store.preferencesDraft.hostPlugins.push({ ...plugin })
  expect(store.preferencesDirty).toBe(true)
  expect(store.hostPlugins).toEqual([])
  store.resetPreferencesDraft()
  expect(store.preferencesDraft.hostPlugins).toEqual([])
  store.preferencesDraft.hostPlugins.push({ ...plugin })
  bridge.request.mockResolvedValue({
    ...snapshot(),
    preferences: { theme: 'system', largeText: false, hostPlugins: [plugin] },
  })
  expect(await store.applyPreferences()).toBe(true)
  expect(bridge.request).toHaveBeenLastCalledWith(
    'preferences',
    expect.objectContaining({ hostPlugins: [plugin], audio: { volume: 80, muted: false, voiceEnabled: false } }),
  )
  expect(store.hostPlugins).toEqual([plugin])
  expect(store.preferencesDirty).toBe(false)
  store.preferencesDraft.hostPlugins[0]!.path = 'relative.mjs'
  await expect(store.applyPreferences()).rejects.toThrow('绝对路径')
  expect(store.hostPlugins).toEqual([plugin])
})

it('normalizes legacy plugin records to denied when the settings page opens', async () => {
  const store = useLauncherStore()
  bridge.request.mockResolvedValue({
    ...snapshot(),
    preferences: {
      largeText: false,
      hostPlugins: [{ id: 'legacy', path: 'C:/plugins/legacy.mjs', enabled: true }],
    },
  })
  await store.initialize()
  expect(store.hostPlugins).toEqual([
    { id: 'legacy', path: 'C:/plugins/legacy.mjs', nativeAllowed: false, enabled: true },
  ])
})

it('restores and saves audio preferences through the existing preferences operation', async () => {
  const store = useLauncherStore()
  await store.initialize()
  expect(store.audio).toEqual({ volume: 80, muted: false, voiceEnabled: false })
  const audio = { volume: 35, muted: true, voiceEnabled: true }
  bridge.request.mockResolvedValue({ ...snapshot(), preferences: { theme: 'dark', largeText: false, audio } })
  await store.refresh()
  expect(store.audio).toEqual(audio)
  expect(await store.savePreferences('dark', false, undefined, { ...audio, volume: 60 })).toBe(true)
  expect(bridge.request).toHaveBeenLastCalledWith('preferences', {
    theme: 'dark',
    largeText: false,
    audio: { ...audio, volume: 60 },
  })
  expect(store.audio.volume).toBe(60)
  bridge.request.mockRejectedValueOnce(new Error('保存失败'))
  expect(await store.savePreferences('dark', false, undefined, { ...audio, volume: 10 })).toBe(false)
  expect(store.audio.volume).toBe(60)
})

it('summarizes the home stage: model, overrides, front-end mode and why play is blocked', async () => {
  const data = snapshot()
  bridge.request.mockImplementation(async () => ({
    ...data,
    instances: [
      {
        ...data.instances[0]!,
        models: {
          ...data.instances[0]!.models,
          characters: { 'char:a': { decision: { connectionId, model: 'other' } } },
        },
      },
    ],
    frontends: { 'instance-1': { kind: 'custom', mode: 'sandbox', digest: 'd', capabilities: [] } },
  }))
  const store = useLauncherStore()
  await store.initialize()
  expect(store.stageSummary).toMatchObject({
    title: '真实包',
    storyline: '主时间线',
    model: 'actual-model · 另有 1 个角色单独配置',
    frontend: 'sandbox',
    blockedReason: '',
  })
  expect(store.running).toBe(false)
  bridge.request.mockImplementation(async () => ({
    ...data,
    instances: [{ ...data.instances[0]!, models: undefined }],
    frontends: { 'instance-1': { kind: 'default', mode: 'sandbox', digest: 'd', capabilities: [] } },
  }))
  await store.refresh()
  expect(store.stageSummary.blockedReason).toBe('尚未配置可用模型，请先完成模型配置')
  expect(store.stageSummary.frontend).toBe('default')
  bridge.request.mockImplementation(async () => ({
    ...data,
    frontends: { 'instance-1': { kind: 'custom', mode: 'trusted', digest: 'd', capabilities: [] } },
  }))
  await store.refresh()
  expect(store.stageSummary.frontend).toBe('trusted')
})

it('keeps import and model selection on the player home page', async () => {
  const render = async (data: unknown) => {
    const pinia = createPinia()
    const app = createSSRApp(HomeStage).use(pinia)
    bridge.request.mockResolvedValue(data)
    await useLauncherStore(pinia).initialize()
    return renderToString(app)
  }
  const initial = snapshot()
  const noModel = initial.instances.map(i => ({ ...i, models: undefined, needsModel: true }))
  const blank = await render({ ...initial, packs: [], instances: [], connections: [] })
  expect(blank).toContain('导入世界包')
  expect(blank).not.toContain('新建或打开作品')
  expect(blank).not.toContain('开始游戏')
  const opened = await render({ ...initial, instances: noModel, connections: [] })
  expect(opened).toContain('作品简介')
  expect(opened).toContain('配置游玩模型')
  expect(opened).not.toContain('开始游戏')
  const linked = await render({ ...initial, instances: noModel })
  expect(linked).toContain('选择游玩模型')
  expect(linked).toContain('作品简介')
  const ready = await render(initial)
  expect(ready).toContain('开始游戏')
  expect(ready).toContain('进度与存档')
  expect(ready).toContain('作品简介')
  expect(ready).not.toContain('最近保存点')
  expect(await render({ ...initial, instances: [] })).toContain('新建档案')
  expect(
    await render({ ...initial, instances: initial.instances.map(i => ({ ...i, lastPlayedAt: '2026-10-10' })) }),
  ).toContain('继续上次进度')
  expect(
    await render({ ...initial, instances: initial.instances.map(i => ({ ...i, storyError: '存档异常' })) }),
  ).toContain('检查存档')
  const playing = await render({ ...initial, core: { state: 'running', mode: 'real' } })
  expect(playing).toContain('结束游戏')
  expect(playing).toContain('回到游戏页面')
  expect(playing).not.toContain('编辑世界包')
})
it('opens Studio or the selected pack without a model, and blocks while playing', async () => {
  const store = useLauncherStore()
  bridge.request.mockImplementation(async () => ({ ...snapshot(), connections: [], instances: [] }))
  await store.initialize()
  await store.openEditor()
  expect(bridge.editor).toHaveBeenCalledWith(undefined)
  await store.openEditor('pack:real')
  expect(bridge.editor).toHaveBeenCalledWith('pack:real')
  expect(store.currentInstance).toBeUndefined()
  bridge.request.mockImplementation(async () => ({ ...snapshot(), core: { state: 'running', mode: 'real' } }))
  await store.refresh()
  expect(store.running).toBe(true)
  await store.openEditor('pack:real')
  expect(bridge.editor).toHaveBeenCalledTimes(2)
})
it('inspects the selected front end instead of assuming the official template', async () => {
  const data = snapshot()
  bridge.request.mockImplementation(async operation =>
    operation === 'frontend-inspect'
      ? { ...data, frontends: { 'instance-1': { kind: 'custom', mode: 'sandbox', digest: 'd', capabilities: [] } } }
      : data,
  )
  const store = useLauncherStore()
  await store.initialize()
  await vi.waitFor(() => expect(bridge.request).toHaveBeenCalledWith('frontend-inspect', { instanceId: 'instance-1' }))
  await vi.waitFor(() => expect(store.stageSummary.frontend).toBe('sandbox'))
})

it('keeps authoring in Studio and groups player settings by scope', async () => {
  const data = snapshot()
  bridge.request.mockImplementation(async () => ({
    ...data,
    frontends: { 'instance-1': { kind: 'custom', mode: 'sandbox', digest: 'd', capabilities: [] } },
  }))
  const store = useLauncherStore()
  await store.initialize()
  expect(store.drawerRows.map(r => [r.group, r.id])).toEqual([
    ['游玩进度', 'story'],
    ['档案设置', 'model'],
    ['档案设置', 'preset'],
    ['档案设置', 'frontend'],
    ['作品设置', 'play'],
  ])
  const row = (id: string) => store.drawerRows.find(r => r.id === id)!
  expect(row('story').summary).toBe('主时间线 · 1 条时间线')
  expect(row('model').summary).toBe('actual-model')
  expect(row('preset').summary).toBe('采用作品推荐')
  expect(row('frontend')).toMatchObject({ summary: '自定义前端 · 沙箱', action: '查看' })
  bridge.request.mockImplementation(async () => ({
    ...data,
    core: { state: 'running', mode: 'real', instanceId: 'instance-1', storylineId: 'main', url: '' },
  }))
  await store.refresh()
  expect(store.drawerRows.map(r => r.id)).toEqual(['story', 'model', 'preset', 'frontend', 'play'])
  expect(row('frontend')).toMatchObject({ summary: '正在检查前端', action: '查看' })
})

it('启动器缺少主题偏好时默认深色，刷新后尊重已保存的浅色或跟随系统', async () => {
  const store = useLauncherStore()
  expect(store.theme).toBe('dark')
  await store.initialize()
  expect(store.theme).toBe('dark')
  for (const theme of ['light', 'system', undefined] as const) {
    bridge.request.mockResolvedValue({ ...snapshot(), preferences: { largeText: false, theme } })
    await store.refresh()
    store.resetPreferencesDraft()
    expect(store.theme).toBe(theme ?? 'dark')
    expect(store.preferencesDraft.theme).toBe(store.theme)
    expect(store.preferencesDirty).toBe(false)
  }
})

it('applies the settings window draft once and can reset it to the last applied values', async () => {
  const store = useLauncherStore()
  await store.initialize()
  store.resetPreferencesDraft()
  expect(store.preferencesDirty).toBe(false)
  store.preferencesDraft.theme = 'light'
  store.preferencesDraft.largeText = true
  expect(store.preferencesDirty).toBe(true)
  bridge.request.mockClear()
  expect(await store.applyPreferences()).toBe(true)
  expect(bridge.request.mock.calls.filter(call => call[0] === 'preferences')).toHaveLength(1)
  expect(store.theme).toBe('light')
  expect(store.preferencesDirty).toBe(false)
  store.preferencesDraft.theme = 'dark'
  store.resetPreferencesDraft()
  expect(store.preferencesDraft.theme).toBe('light')
  expect(store.preferencesDirty).toBe(false)
})
it('offers package role presets after a new instance and names the settings an assignment would replace', async () => {
  const presets = (instances = {}) => ({
    library: [],
    characters: { 'pack:real': [{ id: 'character:a', name: '甲' }] },
    global: {},
    instances,
    recommended: {},
    bundled: { 'pack:real': { characters: { 'character:a': { prompt: 'a' } }, groups: [] } },
  })
  bridge.request.mockImplementation(async () => ({ ...snapshot(), presets: presets() }))
  const store = useLauncherStore()
  await store.initialize()
  expect(store.bundlePrompt).toBe(false)
  bridge.list.mockResolvedValueOnce(['m1'])
  await store.newInstance('新实例')
  expect(store.bundlePrompt).toBe(true)
  expect(store.bundleOverwrites).toEqual([])

  bridge.request.mockImplementation(async () => ({
    ...snapshot(),
    presets: presets({ 'instance-1': { mode: 'auto', override: {}, characters: { 'character:a': {} } } }),
  }))
  await store.refresh()
  store.selectedInstanceId = 'instance-1'
  expect(store.bundleOverwrites).toEqual(['甲'])
  expect(await store.applyBundledPreset(true)).toBe(true)
  expect(bridge.request).toHaveBeenLastCalledWith('preset-apply-bundle', { instanceId: 'instance-1', library: true })
  expect(store.bundlePrompt).toBe(false)
})

it('deletes an instance through Core with explicit confirmation and moves the selection on', async () => {
  const store = useLauncherStore()
  await store.initialize()
  bridge.request.mockImplementation(async () => ({ ...snapshot(), instances: [] }))
  await store.removeInstance('instance-1')
  expect(bridge.request).toHaveBeenLastCalledWith('instance-remove', { instanceId: 'instance-1', confirmed: true })
  expect(store.instances).toEqual([])
  expect(store.selectedInstanceId).toBe('')
  expect(store.notice).toContain('已删除「实例」及其存档')
})

it('saves plugin secrets only after the settings, never inside them, and forgets the typed values', async () => {
  const store = useLauncherStore()
  await store.initialize()
  const order: string[] = []
  bridge.request.mockImplementation(async (operation: string) => {
    order.push(operation)
    return snapshot()
  })
  bridge.setSecret.mockImplementation(async () => {
    order.push('secret')
  })
  bridge.secretStatus.mockResolvedValue(['apiKey'])
  store.resetPreferencesDraft()
  store.preferencesDraft.hostPlugins.push({
    id: 'tts',
    path: 'D:/plugins/tts.mjs',
    nativeAllowed: true,
    enabled: true,
    config: { endpoint: 'http://127.0.0.1:9000/tts' },
  })
  store.pluginSecretDrafts.tts = { apiKey: 'typed-secret' }
  expect(store.preferencesDirty).toBe(true)
  expect(await store.applyPreferences()).toBe(true)
  expect(order).toEqual(['preferences', 'secret'])
  expect(JSON.stringify(bridge.request.mock.calls)).not.toContain('typed-secret')
  expect(bridge.setSecret).toHaveBeenCalledWith('tts', 'apiKey', 'typed-secret')
  expect(store.pluginSecretDrafts).toEqual({})
  expect(store.pluginSecretsStored.tts).toEqual(['apiKey'])
})
it('keeps typed secrets when the settings save fails', async () => {
  const store = useLauncherStore()
  await store.initialize()
  bridge.request.mockRejectedValueOnce('插件 tts：没有配置项 volume。')
  store.resetPreferencesDraft()
  store.pluginSecretDrafts.tts = { apiKey: 'typed-secret' }
  expect(await store.applyPreferences()).toBe(false)
  expect(bridge.setSecret).not.toHaveBeenCalled()
  expect(store.pluginSecretDrafts.tts).toEqual({ apiKey: 'typed-secret' })
  expect(store.notice).toContain('没有配置项 volume')
})

it('B8 reads and saves config for the selected source pack through the real bridge', async () => {
  const store = useLauncherStore()
  await store.initialize()
  bridge.packConfig.mockResolvedValue({ packHash: 'source-before', entries: [], validation: '' })
  expect(await store.inspectPackConfiguration()).toMatchObject({ packHash: 'source-before' })
  expect(bridge.packConfig).toHaveBeenCalledWith('pack:real')
  expect(await store.savePackConfiguration('rules', 'source-before', { energy: 3 })).toBe(true)
  expect(bridge.request).toHaveBeenCalledWith('pack-config-save', {
    packageId: 'pack:real',
    configId: 'rules',
    packHash: 'source-before',
    value: { energy: 3 },
  })
})

it('初始化失败保留错误状态，备份重置成功后恢复普通通知', async () => {
  vi.useFakeTimers()
  const store = useLauncherStore()
  try {
    store.notice = '正在载入'
    bridge.request.mockRejectedValueOnce('Launcher 配置损坏；请恢复。')
    await store.initialize()
    vi.advanceTimersByTime(5000)
    expect(store.noticeError).toBe(true)
    expect(store.notice).toContain('配置损坏')
    expect(store.canResetConfig).toBe(true)
    store.notice = ''
    expect(store.noticeError).toBe(false)
    await store.resetCorruptConfig()
    expect(bridge.request).toHaveBeenCalledWith('reset-corrupt-config', {})
    expect(store.initialized).toBe(true)
    expect(store.notice).toContain('备份')
    vi.advanceTimersByTime(3200)
    expect(store.notice).toBe('')
  } finally {
    store.$dispose()
    vi.useRealTimers()
  }
})

it('首次选最近游玩的作品和对应局，刷新只更新排序，不抢回选择', async () => {
  const data = snapshot()
  const first = { ...data.packs[0]!, title: '门廊便笺' }
  const other = { ...first, id: 'pack:second', title: '门廊来信', path: 'D:/demo/second' }
  const original = { ...data.instances[0]!, lastPlayedAt: '2026-08-01T12:00:00Z' }
  const older = { ...original, packageId: other.id, id: 'older', lastPlayedAt: null }
  const newer = { ...older, id: 'newer', lastPlayedAt: '2026-08-03T12:00:00Z' }
  const library = { ...data, packs: [first, other], instances: [original, older, newer] }
  bridge.request.mockResolvedValue(library)
  const store = useLauncherStore()
  await store.initialize()
  expect(store.library.map(item => item.pack.title)).toEqual(['门廊来信', '门廊便笺'])
  expect(store.packages.map(item => item.id)).toEqual([first.id, other.id])
  expect(store.selectedPackage?.path).toBe(other.path)
  expect(store.currentInstance?.id).toBe(newer.id)
  store.selectPackage(first.id)
  await store.refresh()
  expect(store.selectedPackage?.id).toBe(first.id)
  expect(store.currentInstance?.id).toBe(original.id)
  store.selectPackage(other.id)
  store.selectInstance(older.id)
  bridge.request.mockResolvedValue({
    ...library,
    instances: [{ ...original, lastPlayedAt: '2026-08-04T12:00:00Z' }, older, newer],
  })
  await store.refresh()
  expect(store.library[0]?.pack.id).toBe(first.id)
  expect(store.currentInstance?.id).toBe(older.id)
})

it('remembers the chosen instance per world, honors the live one and locks destructive controls while running', async () => {
  const data = snapshot()
  const pack2 = { ...data.packs[0]!, id: 'pack:other' }
  const older = data.instances[0]!
  const second = { ...older, id: 'second', lastPlayedAt: '2026-08-10T12:30:00Z' }
  const other = { ...older, id: 'third', packageId: pack2.id }
  const library = { ...data, instances: [older, second, other], packs: [...data.packs, pack2] }
  bridge.request.mockResolvedValue(library)
  const store = useLauncherStore()
  await store.initialize()
  expect(store.currentInstance?.id).toBe(second.id)
  store.selectInstance(other.id)
  expect(store.currentInstance?.id).toBe(second.id)
  store.selectInstance(older.id)
  store.selectPackage(pack2.id)
  expect(store.currentInstance?.id).toBe(other.id)
  store.selectPackage(older.packageId)
  expect(store.currentInstance?.id).toBe(older.id)
  bridge.request.mockResolvedValue({ ...library, core: { state: 'running', mode: 'real', instanceId: second.id } })
  await store.refresh()
  expect(store.currentInstance?.id).toBe(second.id)
  store.selectInstance(older.id)
  await store.newInstance('blocked')
  await store.removeInstance(second.id)
  expect(await store.selectStoryline('main')).toBe(false)
  expect(await store.forkStory('head', 'blocked')).toBe(false)
  expect(store.currentInstance?.id).toBe(second.id)
  expect(
    bridge.request.mock.calls.filter(call =>
      ['story-select', 'story-fork', 'create', 'instance-remove'].includes(call[0]),
    ),
  ).toEqual([])
})

it('ignores the previous snapshot if a poll completes after instance removal', async () => {
  const store = useLauncherStore()
  await store.initialize()
  const stale = snapshot()
  let finish!: (data: typeof stale) => void
  bridge.request.mockImplementation(async (operation: string) => {
    if (operation === 'snapshot')
      return new Promise(resolve => {
        finish = resolve
      })
    return { ...stale, instances: [] }
  })
  const poll = store.refresh()
  await store.removeInstance(stale.instances[0]!.id)
  finish(stale)
  await poll
  expect(store.gameInstances).toEqual([])
  expect(store.currentInstance).toBeUndefined()
})

it.each(['remove', 'path', 'id', 'replace'])(
  'A35 forgets secret drafts when plugin identity changes via %s',
  async change => {
    const store = useLauncherStore()
    const plugin = { id: 'tts', path: 'D:/plugins/tts.mjs', nativeAllowed: true, enabled: true }
    bridge.request.mockResolvedValue({ ...snapshot(), preferences: { hostPlugins: [plugin] } })
    await store.initialize()
    store.resetPreferencesDraft()
    const plugins = store.preferencesDraft.hostPlugins
    store.pluginSecretDrafts.tts = { apiKey: 'fixture-only' }
    store.pluginSecretsStored.tts = ['apiKey']
    if (change === 'remove') plugins.splice(0, 1)
    if (change === 'path') plugins[0]!.path = 'D:/plugins/new.mjs'
    if (change === 'id') plugins[0]!.id = 'another'
    if (change === 'replace') plugins.splice(0, 1, { ...plugin, path: 'D:/plugins/new.mjs' })
    bridge.request.mockResolvedValue({ ...snapshot(), preferences: { hostPlugins: plugins } })
    expect(await store.applyPreferences()).toBe(true)
    expect(bridge.setSecret).not.toHaveBeenCalled()
    expect(store.pluginSecretDrafts.tts).toBeUndefined()
    expect(store.pluginSecretsStored.tts).toBeUndefined()
  },
)

it('A35 ignores an old plugin status reply after a path change', async () => {
  const store = useLauncherStore()
  const plugin = { id: 'tts', path: 'D:/plugins/tts.mjs', nativeAllowed: true, enabled: true }
  bridge.request.mockResolvedValue({ ...snapshot(), preferences: { hostPlugins: [plugin] } })
  await store.initialize()
  store.resetPreferencesDraft()
  const reply = Promise.withResolvers<string[]>()
  bridge.secretStatus.mockReturnValue(reply.promise)
  const saved = store.refreshPluginSecrets('tts', ['apiKey'])
  store.preferencesDraft.hostPlugins[0]!.path = 'D:/plugins/new.mjs'
  reply.resolve(['apiKey'])
  await saved
  expect(store.pluginSecretsStored.tts).toBeUndefined()
})

it('A35 only writes fields captured for the plugin path actually submitted', async () => {
  const store = useLauncherStore()
  await store.initialize()
  store.resetPreferencesDraft()
  const plugin = { id: 'tts', path: 'D:/plugins/tts.mjs', nativeAllowed: true, enabled: true }
  store.preferencesDraft.hostPlugins.push(plugin)
  store.pluginSecretDrafts.tts = { apiKey: 'fixture-old' }
  const reply = Promise.withResolvers<unknown>()
  bridge.request.mockReturnValue(reply.promise)
  const saving = store.applyPreferences()
  store.preferencesDraft.hostPlugins[0]!.path = 'D:/plugins/new.mjs'
  store.pluginSecretDrafts.tts = { apiKey: 'fixture-new' }
  reply.resolve({ ...snapshot(), preferences: { hostPlugins: [{ ...plugin, path: 'D:/plugins/tts.mjs' }] } })
  expect(await saving).toBe(true)
  expect(bridge.setSecret).not.toHaveBeenCalled()
})

it('B22 requests a directory poll and checks the selected save when opening details', async () => {
  const store = useLauncherStore()
  await store.initialize()
  await store.refresh()
  expect(bridge.request).toHaveBeenLastCalledWith('snapshot', { poll: true })
  await store.refresh('details')
  expect(bridge.request).toHaveBeenLastCalledWith('snapshot', { poll: true, inspectId: 'instance-1' })
})
