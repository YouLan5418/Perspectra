import { officialLlmProvider } from '@perspectra/providers/llm'
import { RequestInspector, type ChatCall } from '@perspectra/providers/chat'
import { describe, expect, it } from 'vitest'
import {
  environmentRoleModels,
  embeddingPreferences,
  runtimeEmbeddings,
  instanceModels,
  listModels,
  migrateModels,
  modelConnection,
  modelEnvironment,
  modelPage,
  modelsListUrl,
  resolveRoleModels,
  runtimeRoleModels,
  type ModelConnection,
} from '../../apps/host/src/model-connections.ts'

const id = '6f1c2a4e-1d0b-4c39-9a51-0d6c1b7e2f10'
const openai: ModelConnection = {
  id,
  name: '本地',
  protocol: 'openai',
  endpoint: 'http://127.0.0.1:8046/v1/chat/completions',
}
const anthropic: ModelConnection = {
  id,
  name: 'A',
  protocol: 'anthropic',
  endpoint: 'https://api.anthropic.com/v1/messages',
}
const google: ModelConnection = {
  id,
  name: 'G',
  protocol: 'google',
  endpoint: 'https://g.test/v1beta/models/x:generateContent',
}

describe('model connections', () => {
  it('resolves Responses bases and preserves the selected API and credentials across launcher and source entry', async () => {
    const protocol = 'openai-responses'
    const connection = modelConnection({ ...openai, protocol, endpoint: 'https://api.openai.com' })
    expect(connection.endpoint).toBe('https://api.openai.com/v1/responses')
    expect(modelConnection(connection)).toEqual(connection)
    expect(modelConnection({ ...connection, endpoint: 'https://proxy.test/gateway/v1/' }).endpoint).toBe(
      'https://proxy.test/gateway/v1/responses',
    )
    expect(modelsListUrl(connection).href).toBe('https://api.openai.com/v1/models')
    const models = await listModels(connection, 'test-only', async (url, init) => {
      expect(String(url)).toBe('https://api.openai.com/v1/models')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-only')
      expect(init?.redirect).toBe('error')
      return Response.json({ data: [{ id: 'fixture' }] })
    })
    expect(models).toEqual(['fixture'])
    const env = modelEnvironment(
      { decision: { connectionId: id, model: 'fixture', thinkingLevel: 'low' } },
      [connection],
      { [id]: 'test-only' },
    )
    expect(env.PERSPECTRA_ROLE_MODELS).not.toContain('test-only')
    const target = { protocol, endpoint: connection.endpoint, model: 'fixture', apiKey: 'test-only' }
    const roles = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    expect(roles.default).toEqual({ decision: { ...target, thinkingLevel: 'low' }, memory: target })
    expect(
      environmentRoleModels({
        PERSPECTRA_MODEL_PROTOCOL: protocol,
        PERSPECTRA_MODEL_ENDPOINT: 'https://api.openai.com/v1',
        PERSPECTRA_MODEL: 'fixture',
        PERSPECTRA_THINKING_LEVEL: 'low',
        PERSPECTRA_MODEL_API_KEY: 'test-only',
      }),
    ).toEqual(roles)
    expect(() => modelConnection({ ...openai, protocol })).toThrow('/responses')
    expect(() => modelConnection({ ...connection, endpoint: connection.endpoint + '?key=private' })).toThrow('认证')
    expect(() => modelConnection({ ...connection, protocol: 'openai' })).toThrow('/chat/completions')
  })
  it('round trips per-module advanced options and validates them before starting', () => {
    const memory = {
      ollamaEndpoint: 'http://127.0.0.1:8123/',
      ollamaModel: 'local-embed',
      batchSize: 2,
      queryPrefix: '查找 ',
      passagePrefix: '文档 ',
      dimensions: 256,
      semanticLiftMin: 0.12,
      e5BatchSize: 4,
    }
    const attention = { attentionThreshold: 0.7, attentionMs: 4200, timeoutMs: 2100 }
    const settings = embeddingPreferences({ memory: 'auto', attention: 'e5', advanced: { memory, attention } })
    const env = modelEnvironment({ decision: { connectionId: id, model: 'chat' } }, [openai], {}, settings)
    expect(runtimeEmbeddings(JSON.parse(env.PERSPECTRA_ROLE_MODELS), {})).toMatchObject({
      memory: {
        provider: 'auto',
        parameters: { ...memory, ollamaEndpoint: 'http://127.0.0.1:8123', ollamaModel: 'local-embed:latest' },
      },
      attention: { provider: 'e5', parameters: attention },
    })
    for (const invalid of [
      { ollamaEndpoint: 'https://remote.test/' },
      { ollamaEndpoint: 'http://user@localhost:1234/' },
      { dimensions: -1 },
      { batchSize: 0 },
      { e5BatchSize: 1.5 },
      { queryTokens: 300 },
      { semanticLiftMin: 1.1 },
      { apiKey: 'secret' },
      { passagePrefix: 1 },
    ])
      expect(() => embeddingPreferences({ ...settings, advanced: { memory: invalid } })).toThrow()
  })
  it('keeps embedding credentials separate, accepts exact endpoints and rejects unsafe or chat-only choices', () => {
    const dedicated = modelConnection({
      ...openai,
      id: '1'.repeat(36),
      endpoint: 'https://vector.example/v1/embeddings',
    })
    expect(modelsListUrl(dedicated).href).toBe('https://vector.example/v1/models')
    const chat = { decision: { connectionId: id, model: 'chat' } }
    const selected = { connectionId: dedicated.id, model: 'cloud-embed' }
    const choices = embeddingPreferences({ memory: selected, attention: { connectionId: id, model: 'local-embed' } }, [
      openai,
      dedicated,
    ])
    const env = modelEnvironment(
      chat,
      [openai, dedicated],
      { [dedicated.id]: 'PRIVATE_EMBEDDING', unused: 'UNUSED' },
      choices,
    )
    expect(env.PERSPECTRA_ROLE_MODELS).not.toContain('PRIVATE')
    expect(env.PERSPECTRA_MODEL_KEYS).not.toContain('UNUSED')
    const roles = JSON.parse(env.PERSPECTRA_ROLE_MODELS),
      keys = JSON.parse(env.PERSPECTRA_MODEL_KEYS)
    expect(runtimeEmbeddings(roles, keys)).toMatchObject({
      memory: { provider: { endpoint: dedicated.endpoint, model: 'cloud-embed', apiKey: 'PRIVATE_EMBEDDING' } },
      attention: { provider: { endpoint: 'http://127.0.0.1:8046/v1/embeddings', model: 'local-embed' } },
    })
    expect(JSON.stringify(runtimeRoleModels(roles, keys))).not.toContain('PRIVATE')
    expect(runtimeEmbeddings({}, {})).toMatchObject({
      memory: { provider: 'auto', parameters: { ollamaModel: 'embeddinggemma-2:latest' } },
      attention: undefined,
    })
    expect(() => instanceModels({ decision: selected }, [dedicated], [])).toThrow('嵌入专用')
    expect(() => embeddingPreferences({ memory: selected, attention: 'off' }, [google])).toThrow()
    for (const endpoint of [
      'http://remote.test/v1/embeddings',
      'https://example.test/v1/embeddings?key=test',
      'https://key@example.test/v1/embeddings',
    ])
      expect(() => modelConnection({ ...dedicated, endpoint })).toThrow()
    expect(() => embeddingPreferences({ memory: { ...selected, apiKey: 'test' }, attention: 'off' })).toThrow()
  })
  it.each([
    { title: 'official OpenAI', base: openai, endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions' },
    { title: 'official Anthropic', base: anthropic, endpoint: 'https://opencode.ai/zen/go/v1/messages' },
    {
      title: 'official Google',
      base: google,
      endpoint: 'https://opencode.ai/inference/go/google/v1beta/models/fixture:generateContent',
    },
    {
      title: 'explicit proxy',
      base: openai,
      endpoint: 'https://proxy.example.test/v1/chat/completions',
      cacheMode: 'opencode-go',
    },
  ])('carries the required Go session mode to memory workers via Launcher and source entry ($title)', entry => {
    const configured = modelConnection({
      ...entry.base,
      endpoint: entry.endpoint,
      ...('cacheMode' in entry ? { cacheMode: entry.cacheMode } : {}),
    })
    const choices = { decision: { connectionId: id, model: 'fixture' } }
    const env = modelEnvironment(choices, [configured], {})
    const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    const source = environmentRoleModels({
      PERSPECTRA_MODEL_ENDPOINT: entry.endpoint,
      PERSPECTRA_MODEL_PROTOCOL: entry.base.protocol,
      PERSPECTRA_MODEL: 'fixture',
      ...('cacheMode' in entry ? { PERSPECTRA_MODEL_CACHE_MODE: entry.cacheMode } : {}),
    })
    expect([runtime.default.memory.cacheMode, source.default.memory.cacheMode]).toEqual(['opencode-go', 'opencode-go'])
    expect(runtime.default.memory).not.toHaveProperty('thinkingLevel')
  })
  it('keeps Go metadata local to the selected memory connection and exact provider route', () => {
    const third = {
      ...openai,
      id: '8a7e8f13-224a-4a00-a1a2-5fcddf576ec0',
      endpoint: 'https://opencode.ai/zen/go/v1/chat/completions',
    }
    const base = { ...openai, endpoint: 'https://elsewhere.example.test/zen/go/v1/chat/completions' }
    const choices = {
      decision: { connectionId: id, model: 'base' },
      characters: { 'character:friend': { memory: { connectionId: third.id, model: 'alt' } } },
    }
    const env = modelEnvironment(choices, [base, third], {})
    const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), {})
    expect(runtime.default.memory).not.toHaveProperty('cacheMode')
    expect(runtime.characters['character:friend']!.decision).not.toHaveProperty('cacheMode')
    expect(runtime.characters['character:friend']!.memory.cacheMode).toBe('opencode-go')
  })

  it('preserves explicit cache settings across the process boundary for decisions only', () => {
    const configured = modelConnection({ ...openai, cacheMode: 'prompt-key' })
    const choices = { decision: { connectionId: id, model: 'fixture' } }
    const env = modelEnvironment(choices, [configured], { [id]: 'private-key' })
    const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    expect(runtime.default.decision.cacheMode).toBe('prompt-key')
    expect(runtime.default.memory).not.toHaveProperty('cacheMode')
    expect(modelConnection(openai)).not.toHaveProperty('cacheMode')
    expect(() => modelConnection({ ...google, cacheMode: 'prefix' })).toThrow('Google')
    expect(() => modelConnection({ ...openai, cacheMode: 'invalid' })).toThrow('缓存适配')
    const source = environmentRoleModels({
      PERSPECTRA_MODEL_ENDPOINT: openai.endpoint,
      PERSPECTRA_MODEL: 'fixture',
      PERSPECTRA_MODEL_CACHE_MODE: 'deepseek-user',
    })
    expect(source.default.decision.cacheMode).toBe('deepseek-user')
    expect(source.default.memory).not.toHaveProperty('cacheMode')
    expect(() =>
      runtimeRoleModels(
        {
          default: {
            decision: { ...JSON.parse(env.PERSPECTRA_ROLE_MODELS).default.decision, cacheMode: 'invalid' },
            memory: JSON.parse(env.PERSPECTRA_ROLE_MODELS).default.memory,
          },
          characters: {},
        },
        {},
      ),
    ).toThrow('缓存适配')
  })
  it('validates connections with the existing endpoint rules', () => {
    expect(modelConnection({ ...openai, name: ' 本地 ' }).name).toBe('本地')
    for (const bad of [
      { ...openai, id: 'local' },
      { ...openai, name: ' ' },
      { ...openai, name: 'x'.repeat(81) },
      { ...openai, endpoint: 'http://127.0.0.1:8046/v1/chat/completions?key=1' },
      { ...openai, endpoint: 'http://127.0.0.1:8046/v1/messages' },
      { ...openai, protocol: 'other' },
      { ...openai, extra: true },
    ])
      expect(() => modelConnection(bad)).toThrow()
  })

  it('derives the model list address from the full request address', () => {
    expect(modelsListUrl(openai).href).toBe('http://127.0.0.1:8046/v1/models')
    expect(modelsListUrl(anthropic).href).toBe('https://api.anthropic.com/v1/models')
    expect(modelsListUrl(google).href).toBe('https://g.test/v1beta/models')
  })

  it('rejects Anthropic addresses the adapter cannot call before saving a connection', () => {
    expect(() => modelConnection({ ...anthropic, endpoint: 'https://gateway.test/messages' })).toThrow('/v1/messages')
    expect(modelConnection(anthropic).endpoint).toBe(anthropic.endpoint)
    const endpoint = 'https://api.deepseek.com/anthropic/v1/messages'
    expect(modelConnection({ ...anthropic, endpoint }).endpoint).toBe(endpoint)
  })

  it('reads one page of each protocol and keeps only chat-capable Google models', () => {
    expect(modelPage('openai', { data: [{ id: 'b' }, { id: 'a' }] })).toEqual({ models: ['b', 'a'] })
    expect(modelPage('anthropic', { data: [{ id: 'claude-x' }], has_more: true, last_id: 'claude-x' })).toEqual({
      models: ['claude-x'],
      next: 'claude-x',
    })
    expect(
      modelPage('google', {
        models: [
          { name: 'models/gemini-3', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embed', supportedGenerationMethods: ['embedContent'] },
        ],
        nextPageToken: 't',
      }),
    ).toEqual({ models: ['gemini-3'], next: 't' })
    expect(() => modelPage('openai', { choices: [] })).toThrow('模型列表')
  })

  it('follows pages, merges and sorts, and sends the connection key', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const pages = [
      { data: [{ id: 'claude-b' }], has_more: true, last_id: 'claude-b' },
      { data: [{ id: 'claude-a' }, { id: 'claude-b' }], has_more: false },
    ]
    const fetcher = (async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), headers: init.headers as Record<string, string> })
      return new Response(JSON.stringify(pages[seen.length - 1]))
    }) as unknown as typeof fetch
    expect(await listModels(anthropic, 'K', fetcher)).toEqual(['claude-a', 'claude-b'])
    expect(seen[1]!.url).toContain('after_id=claude-b')
    expect(seen[0]!.headers['x-api-key']).toBe('K')
    const bearer: string[] = []
    await listModels(openai, 'K', (async (_url: URL, init: RequestInit) => {
      bearer.push((init.headers as Record<string, string>).authorization!)
      return new Response(JSON.stringify({ data: [] }))
    }) as unknown as typeof fetch)
    expect(bearer).toEqual(['Bearer K'])
    const tokens: string[] = []
    await listModels(google, 'K', (async (url: URL) => {
      tokens.push(String(url))
      return new Response(JSON.stringify(tokens.length === 1 ? { models: [], nextPageToken: 't' } : { models: [] }))
    }) as unknown as typeof fetch)
    expect(tokens[1]).toContain('pageToken=t')
  })

  it('explains failures without leaking the key or the provider response', async () => {
    const respond = (response: Response | Error) =>
      (async () => {
        if (response instanceof Error) throw response
        return response
      }) as unknown as typeof fetch
    const cases: [Response | Error, string][] = [
      [new Response('PRIVATE_PROVIDER_TEXT', { status: 401 }), '认证'],
      [new Response('<html>PRIVATE_PROVIDER_TEXT</html>', { status: 404 }), '不提供模型列表'],
      [new Error('PRIVATE_NETWORK K-SECRET'), '连接失败'],
    ]
    for (const [response, expected] of cases) {
      const error = await listModels(openai, 'K-SECRET', respond(response)).then(
        () => undefined,
        (caught: Error) => caught,
      )
      expect(error?.message).toContain(expected)
      expect(error?.message).not.toContain('K-SECRET')
      expect(error?.message).not.toContain('PRIVATE')
    }
  })
})

describe('instance model choices', () => {
  const other: ModelConnection = {
    id: '7a2d3b5f-2e1c-4d4a-8b62-1e7d2c8f3a21',
    name: '其他',
    protocol: 'openai',
    endpoint: 'https://other.test/v1/chat/completions',
  }
  const connections = [openai, other]
  const characters = ['character:companion', 'character:friend']

  it('accepts a minimal choice and rejects unknown connections, empty models, foreign characters and extra fields', () => {
    expect(instanceModels({ decision: { connectionId: id, model: 'm' } }, connections, characters)).toEqual({
      decision: { connectionId: id, model: 'm' },
    })
    for (const bad of [
      { decision: { connectionId: '00000000-0000-4000-8000-000000000000', model: 'm' } },
      { decision: { connectionId: id, model: ' ' } },
      { decision: { connectionId: id, model: 'x'.repeat(121) } },
      { decision: { connectionId: id, model: 'm' }, extra: 1 },
      { decision: { connectionId: id, model: 'm', thinkingLevel: 'unknown' } },
    ])
      expect(() => instanceModels(bad, connections, characters)).toThrow()
    expect(() =>
      instanceModels(
        { decision: { connectionId: id, model: 'm' }, characters: { 'character:foreign': {} } },
        connections,
        characters,
      ),
    ).toThrow('此包之外')
  })

  it('resolves memory to follow decision unless a character overrides it', () => {
    const roles = resolveRoleModels(
      {
        decision: { connectionId: id, model: 'base', thinkingLevel: 'low' },
        characters: {
          'character:companion': { decision: { connectionId: other.id, model: 'strong', thinkingLevel: 'high' } },
          'character:friend': {
            decision: { connectionId: other.id, model: 'quick' },
            memory: { connectionId: id, model: 'cheap' },
          },
        },
      },
      connections,
    )
    expect(roles.default.decision).toEqual({
      connectionId: id,
      protocol: 'openai',
      endpoint: openai.endpoint,
      model: 'base',
      thinkingLevel: 'low',
    })
    expect(roles.default.memory).toEqual({
      connectionId: id,
      protocol: 'openai',
      endpoint: openai.endpoint,
      model: 'base',
    })
    expect(roles.characters['character:companion']!.memory).toEqual({
      connectionId: other.id,
      protocol: 'openai',
      endpoint: other.endpoint,
      model: 'strong',
    })
    expect(roles.characters['character:friend']!.memory.model).toBe('cheap')
    expect(resolveRoleModels({ decision: { connectionId: id, model: 'base' } }, connections).characters).toEqual({})
  })

  it('migrates old defaults and instance models into connections', () => {
    const migrated = migrateModels({
      defaults: { model: 'gemini-3.7-flash', endpoint: 'http://127.0.0.1:8046/v1/chat/completions' },
      instances: [
        {
          id: 'a',
          model: { model: 'local-a', endpoint: 'http://127.0.0.1:8046/v1/chat/completions', thinkingLevel: 'medium' },
        },
        {
          id: 'b',
          model: { model: 'claude-x', protocol: 'anthropic', endpoint: 'https://api.anthropic.com/v1/messages' },
        },
      ],
    })
    expect(migrated.connections.map(c => c.name)).toEqual(['127.0.0.1:8046', 'api.anthropic.com'])
    const [local, remote] = migrated.connections
    expect(migrated.instanceModels.a).toEqual({
      decision: { connectionId: local!.id, model: 'local-a', thinkingLevel: 'medium' },
    })
    expect(migrated.instanceModels.b).toEqual({ decision: { connectionId: remote!.id, model: 'claude-x' } })
    expect(migrated.lastModels).toEqual({ decision: { connectionId: local!.id, model: 'gemini-3.7-flash' } })
  })

  it('passes resolved targets through one path: role JSON plus only the keys it references', () => {
    const env = modelEnvironment(
      { decision: { connectionId: other.id, model: 'm', thinkingLevel: 'low' } },
      connections,
      { [other.id]: 'K-OTHER', [id]: 'K-LOCAL' },
    )
    expect(Object.keys(env).sort()).toEqual(['PERSPECTRA_MODEL_KEYS', 'PERSPECTRA_ROLE_MODELS'])
    expect(JSON.parse(env.PERSPECTRA_MODEL_KEYS)).toEqual({ [other.id]: 'K-OTHER' })
    expect(env.PERSPECTRA_ROLE_MODELS).not.toContain('K-')
    const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    expect(runtime.default.decision).toEqual({
      protocol: 'openai',
      endpoint: other.endpoint,
      model: 'm',
      thinkingLevel: 'low',
      apiKey: 'K-OTHER',
    })
  })

  it('builds one target from the source-entry environment and refuses an incomplete one', () => {
    expect(() => environmentRoleModels({})).toThrow('未配置模型')
    const models = environmentRoleModels({
      PERSPECTRA_MODEL_ENDPOINT: 'http://127.0.0.1:1/v1/chat/completions',
      PERSPECTRA_MODEL: 'fixture',
      PERSPECTRA_MODEL_API_KEY: 'K',
      PERSPECTRA_THINKING_LEVEL: 'low',
    })
    expect(models.default.decision).toEqual({
      protocol: 'openai',
      endpoint: 'http://127.0.0.1:1/v1/chat/completions',
      model: 'fixture',
      thinkingLevel: 'low',
      apiKey: 'K',
    })
    expect(models.default.memory).toEqual({
      protocol: 'openai',
      endpoint: 'http://127.0.0.1:1/v1/chat/completions',
      model: 'fixture',
      apiKey: 'K',
    })
    expect(models.characters).toEqual({})
  })

  it('refuses a thinking level the model does not declare, on either protocol', () => {
    for (const connection of [openai, google])
      expect(() =>
        instanceModels(
          { decision: { connectionId: id, model: 'gemini-3.8-flash', thinkingLevel: 'off' } },
          [connection],
          characters,
        ),
      ).toThrow('不支持该思考强度')
  })

  it('passes per-character targets without keys and only the keys they reference', () => {
    const third: ModelConnection = {
      ...openai,
      id: '9b2c3d4e-5f60-4a71-8b92-a3b4c5d6e7f8',
      endpoint: 'http://third.test/v1/chat/completions',
    }
    const all = [...connections, third]
    const models = {
      decision: { connectionId: id, model: 'base' },
      characters: {
        'character:companion': {
          decision: { connectionId: other.id, model: 'strong', thinkingLevel: 'high' as const },
        },
      },
    }
    const env = modelEnvironment(models, all, { [id]: 'K-LOCAL', [other.id]: 'K-OTHER', [third.id]: 'K-THIRD' })
    expect(JSON.parse(env.PERSPECTRA_MODEL_KEYS)).toEqual({ [id]: 'K-LOCAL', [other.id]: 'K-OTHER' })
    expect(env.PERSPECTRA_ROLE_MODELS).not.toContain('K-')
    const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    expect(runtime.default.memory).toEqual({
      protocol: 'openai',
      endpoint: openai.endpoint,
      model: 'base',
      apiKey: 'K-LOCAL',
    })
    expect(runtime.characters['character:companion']).toEqual({
      decision: {
        protocol: 'openai',
        endpoint: other.endpoint,
        model: 'strong',
        thinkingLevel: 'high',
        apiKey: 'K-OTHER',
      },
      memory: { protocol: 'openai', endpoint: other.endpoint, model: 'strong', apiKey: 'K-OTHER' },
    })
    expect(
      runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), {}).characters['character:companion']!.decision,
    ).not.toHaveProperty('apiKey')
    expect(() => runtimeRoleModels({ default: { decision: {}, memory: {} }, characters: {} }, {})).toThrow()
  })
})

it('enables the tool protocol for the chosen connection only', () => {
  const configured = modelConnection({ ...openai, toolProtocolMode: 'native_multi' })
  const choices = { decision: { connectionId: id, model: 'fixture' } }
  const env = modelEnvironment(choices, [configured], {})
  const runtime = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), {})
  expect(runtime.default.decision.toolProtocolMode).toBe('native_multi')
  expect(runtime.default.memory).not.toHaveProperty('toolProtocolMode')
  expect(modelConnection(openai)).not.toHaveProperty('toolProtocolMode')
  expect(() => modelConnection({ ...openai, toolProtocolMode: 'gateway' })).toThrow('工具协议')
})

it('常用模型基址补全，Google 列表与每个运行模型各用自己的路径', () => {
  expect(modelConnection({ ...openai, endpoint: 'https://api.deepseek.com' }).endpoint).toBe(
    'https://api.deepseek.com/v1/chat/completions',
  )
  expect(modelConnection({ ...openai, endpoint: 'https://gateway.test/custom/v1/' }).endpoint).toBe(
    'https://gateway.test/custom/v1/chat/completions',
  )
  expect(modelConnection({ ...anthropic, endpoint: 'https://api.anthropic.com' }).endpoint).toBe(anthropic.endpoint)
  const base = modelConnection({ ...google, endpoint: 'https://g.test' })
  expect(modelsListUrl(base).href).toBe('https://g.test/v1beta/models')
  const models = {
    decision: { connectionId: base.id, model: 'gemini-a' },
    memory: { connectionId: base.id, model: 'gemini-b' },
  }
  const roles = resolveRoleModels(models, [base])
  expect(roles.default.decision.endpoint).toBe('https://g.test/v1beta/models/gemini-a:generateContent')
  expect(roles.default.memory.endpoint).toBe('https://g.test/v1beta/models/gemini-b:generateContent')
  expect(resolveRoleModels(models, [google]).default.decision.endpoint).toBe(google.endpoint)
})

it.each(['native_multi', 'batch_single', 'legacy_single'] as const)(
  'D1: persists %s, resolving separate role and memory connections',
  async toolProtocolMode => {
    const other = toolProtocolMode === 'native_multi' ? 'batch_single' : 'native_multi'
    const special = '8a7e8f13-224a-4a00-a1a2-5fcddf576ec0'
    const connections = [
      modelConnection({ ...openai, toolProtocolMode }),
      modelConnection({ ...anthropic, id: special, toolProtocolMode: other }),
    ]
    const reopened = connections.map(c => modelConnection(JSON.parse(JSON.stringify(c))))
    const targets = {
      decision: { connectionId: id, model: 'main' },
      characters: {
        npc: { decision: { connectionId: special, model: 'alt' }, memory: { connectionId: special, model: 'memo' } },
      },
    }
    const env = modelEnvironment(targets, reopened, {})
    const roles = runtimeRoleModels(JSON.parse(env.PERSPECTRA_ROLE_MODELS), JSON.parse(env.PERSPECTRA_MODEL_KEYS))
    expect(roles.default.decision.toolProtocolMode).toBe(toolProtocolMode)
    expect(roles.characters.npc!.decision.toolProtocolMode).toBe(other)
    const signal = new AbortController().signal
    const llm = await officialLlmProvider({
      models: roles,
      inspector: new RequestInspector(),
      settings: { publicationCharacters: 2000, modelTimeoutSeconds: 10 },
      onCall: () => {},
      onRoleCall: () => {},
    }).open(
      {
        cast: {
          characterIds: ['default', 'npc'],
          characterNames: new Map(),
          locationNames: new Map(),
          playerName: 'Player',
        },
      } as never,
      signal,
    )
    for (const [characterId, mode] of [
      ['default', toolProtocolMode],
      ['npc', other],
    ] as const) {
      const request = {
        context: { character: { characterId }, history: [], affordances: [] },
        continuation: false,
        canPerform: true,
        canExpressBeforeAction: true,
      }
      const call = (await llm.prepare!(characterId, request, signal)) as ChatCall
      expect(call.toolProtocolMode ?? 'legacy_single').toBe(mode)
    }
    for (const entry of [roles.default, roles.characters.npc!])
      expect(entry.memory).not.toHaveProperty('toolProtocolMode')
  },
)
