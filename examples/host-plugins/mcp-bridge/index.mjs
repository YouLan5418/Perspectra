import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, ListToolsResultSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import Ajv from 'ajv'
import Ajv2020 from 'ajv/dist/2020.js'
import { BoundedStdio } from './stdio.mjs'

export const hostApi = '2.0'
const local = new Ajv({ strict: true })
const wire = new Ajv2020({ strict: true })
const cap = /^[a-z][a-z0-9-]{0,40}$/u
const field = /^(?!__proto__$|constructor$|prototype$)[a-zA-Z_][a-zA-Z0-9_]{0,63}$/u
const label = /^[a-zA-Z0-9._:-]{1,128}$/u
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const publicError = code => new Error(code)
const fail = condition => { if (!condition) throw publicError('MCP_BRIDGE_INVALID_OPERATOR_CONFIG') }
const keys = (row, allowed) => object(row) && Object.keys(row).every(key => allowed.includes(key))
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)
const validText = (x, size) => typeof x === 'string' && x.length > 0 && x.length <= size
const unsigned = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max
const rejected = () => ({ completion: 'rejected', data: null })

/** Bounded, closed schema subset for data leaving or entering this bridge (no refs or extensions). */
function schema(row, depth = 0) {
  fail(depth <= 6 && object(row))
  switch (row.type) {
    case 'object':
      fail(keys(row, ['type', 'properties', 'required', 'additionalProperties']) &&
        row.additionalProperties === false && object(row.properties) && Object.keys(row.properties).length <= 32 &&
        Array.isArray(row.required) && new Set(row.required).size === row.required.length &&
        row.required.every(key => Object.hasOwn(row.properties, key)))
      for (const [key, value] of Object.entries(row.properties)) {
        fail(field.test(key))
        schema(value, depth + 1)
      }
      break
    case 'array':
      fail(keys(row, ['type', 'items', 'minItems', 'maxItems']) && unsigned(row.maxItems, 24))
      schema(row.items, depth + 1)
      break
    case 'string':
      fail(keys(row, ['type', 'minLength', 'maxLength', 'enum', 'const']) && unsigned(row.maxLength, 1024))
      break
    case 'boolean':
      fail(keys(row, ['type', 'const']))
      break
    case 'number':
    case 'integer':
      fail(keys(row, ['type', 'minimum', 'maximum', 'const']) &&
        Number.isFinite(row.minimum) && Number.isFinite(row.maximum))
      break
    default:
      fail(keys(row, ['const']) && Object.hasOwn(row, 'const') &&
        (typeof row.const === 'boolean' || validText(row.const, 128)))
  }
  return row
}
const schemaDialect = 'https://json-schema.org/draft/2020-12/schema'
function contract(value) {
  if (value?.$schema !== undefined && value.$schema !== schemaDialect) throw publicError('MCP_BRIDGE_SCHEMA_MISMATCH')
  const { $schema: _, ...body } = value
  return schema(body)
}
function schemaKey(value) {
  if (Array.isArray(value)) return value.map(schemaKey).sort()
  if (object(value))
    return Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + JSON.stringify(schemaKey(value[key])))
  return value
}
const same = (a, b) => JSON.stringify(schemaKey(a)) === JSON.stringify(schemaKey(b))
const includesSecret = (value, token) => token && (typeof value === 'string'
  ? value.includes(token)
  : value !== null && typeof value === 'object' && Object.values(value).some(x => includesSecret(x, token)))

function project(spec, value) {
  if (spec.type === 'object') {
    if (!object(value)) throw publicError('MCP_BRIDGE_INVALID_RESULT')
    return Object.fromEntries(Object.entries(spec.properties)
      .filter(([key]) => Object.hasOwn(value, key))
      .map(([key, child]) => [key, project(child, value[key])]))
  }
  if (spec.type === 'array') {
    if (!Array.isArray(value) || value.length > spec.maxItems) throw publicError('MCP_BRIDGE_INVALID_RESULT')
    return value.map(row => project(spec.items, row))
  }
  return value
}

async function readConfiguration(path) {
  fail(validText(path, 1200) && isAbsolute(path) && (await stat(path)).size <= 48 * 1024)
  const bytes = await readFile(path)
  fail(bytes.length <= 48 * 1024)
  const raw = JSON.parse(bytes.toString('utf8'))
  fail(keys(raw, ['servers']) && Array.isArray(raw.servers) && raw.servers.length >= 1 && raw.servers.length <= 4)
  const ids = new Set()
  return raw.servers.map(server => {
    fail(keys(server, ['capabilityId', 'version', 'transport', 'command', 'args', 'scope', 'methods', 'useToken', 'allowExternalWrites']) &&
      matches(cap, server.capabilityId) && !ids.has(server.capabilityId) && matches(label, server.version) &&
      server.transport === 'stdio' && validText(server.command, 500) && isAbsolute(server.command) &&
      Array.isArray(server.args) && server.args.length <= 16 && server.args.every(x => validText(x, 800)) &&
      (server.useToken === undefined || typeof server.useToken === 'boolean') &&
      (server.allowExternalWrites === undefined || typeof server.allowExternalWrites === 'boolean') &&
      keys(server.scope, ['packHash', 'saveScope', 'tenantId', 'worldId', 'branchId']) &&
      /^sha256:[a-f0-9]{64}$/.test(server.scope.packHash ?? '') && /^[a-f0-9]{64}$/.test(server.scope.saveScope ?? '') &&
      [server.scope.tenantId, server.scope.worldId, server.scope.branchId].every(x => matches(label, x)) &&
      object(server.methods) && Object.keys(server.methods).length >= 1 && Object.keys(server.methods).length <= 16)
    ids.add(server.capabilityId)
    const methods = Object.fromEntries(Object.entries(server.methods).map(([name, method]) => {
      fail(cap.test(name) && keys(method, ['mcpTool', 'effect', 'timeoutMs', 'actors', 'arguments', 'result', 'wireArguments',
        'wireResult', 'fixedArguments', 'actionIdField', 'noEffectContract']) && matches(label, method.mcpTool) &&
        ['read', 'external'].includes(method.effect) && unsigned(method.timeoutMs, 20_000) && method.timeoutMs >= 100 &&
        Array.isArray(method.actors) && method.actors.length >= 1 && method.actors.length <= 24 &&
        method.actors.every(x => matches(label, x)) && new Set(method.actors).size === method.actors.length &&
        (method.effect === 'read' || server.allowExternalWrites === true) &&
        (method.noEffectContract === undefined || (method.noEffectContract === true && method.effect === 'external')))
      const args = schema(method.arguments), result = schema(method.result)
      const wireArgs = schema(method.wireArguments), wireResult = schema(method.wireResult)
      fail([args, result, wireArgs, wireResult].every(x => x.type === 'object'))
      const fixed = method.fixedArguments ?? {}
      fail(object(fixed) && Object.keys(fixed).length <= 8 && Object.keys(fixed).every(key =>
        field.test(key) && Object.hasOwn(wireArgs.properties, key) && !Object.hasOwn(args.properties, key)))
      for (const [key, value] of Object.entries(fixed)) fail(wire.compile(wireArgs.properties[key])(value))
      if (method.actionIdField !== undefined)
        fail(method.effect === 'external' && matches(field, method.actionIdField) &&
          !Object.hasOwn(fixed, method.actionIdField) && !Object.hasOwn(args.properties, method.actionIdField) &&
          wireArgs.required.includes(method.actionIdField))
      return [name, { ...method, fixed, validateWire: wire.compile(wireArgs),
        validateWireResult: wire.compile(wireResult), validateResult: local.compile(result),
        publicSpec: { effect: method.effect, arguments: args, result, timeoutMs: method.timeoutMs } }]
    }))
    return { ...server, methods, cwd: dirname(path) }
  })
}

async function discover(client, server, signal) {
  const advertised = new Map()
  let cursor
  for (let n = 0; n < 8; n++) {
    const page = await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} },
      ListToolsResultSchema, { signal })
    for (const row of page.tools) {
      if (!Object.values(server.methods).some(method => method.mcpTool === row.name)) continue
      if (advertised.has(row.name)) throw publicError('MCP_BRIDGE_SCHEMA_MISMATCH')
      advertised.set(row.name, row)
    }
    cursor = page.nextCursor
    if (!cursor) break
  }
  if (cursor) throw publicError('MCP_BRIDGE_DISCOVERY_LIMIT')
  for (const spec of Object.values(server.methods)) {
    const entry = advertised.get(spec.mcpTool)
    if (!entry || entry.execution?.taskSupport === 'required' ||
      !same(contract(entry.inputSchema), spec.wireArguments) || !same(contract(entry.outputSchema), spec.wireResult))
      throw publicError('MCP_BRIDGE_SCHEMA_MISMATCH')
  }
}

function provider(server, token) {
  let mountedVersion
  return {
    id: server.capabilityId,
    version: server.version,
    methods: Object.fromEntries(Object.entries(server.methods).map(([key, value]) => [key, value.publicSpec])),
    async open(world, _packConfig) {
      const offline = { availability: () => 'offline', async invoke() { return rejected() }, async close() {} }
      const actual = { ...world.address, ...world.capabilityScope }
      if (!Object.entries(server.scope).every(([key, value]) => value === actual[key]) ||
        (mountedVersion !== undefined && mountedVersion !== world.worldVersion)) return offline
      // Non-secret OS variables needed by the interpreter; deliberately do not inherit user/API/Host env.
      const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'LANG'].filter(key => process.env[key])
        .map(key => [key, process.env[key]]))
      if (server.useToken) {
        if (!token) return offline
        env.PERSPECTRA_MCP_TOKEN = token
      }
      mountedVersion = world.worldVersion
      const transport = new BoundedStdio(server.command, server.args, server.cwd, env)
      const client = new Client({ name: 'perspectra-capability-bridge', version: '0.1.0' }, { capabilities: {} })
      client.onerror = () => {}
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => { await transport.close() })
      const signal = AbortSignal.timeout(2500)
      const close = async () => { await transport.close(); await client.close() }
      try {
        await client.connect(transport, { signal })
        if (transport.protocolVersion !== '2025-11-25' || !client.getServerCapabilities()?.tools)
          throw publicError('MCP_BRIDGE_PROTOCOL_UNSUPPORTED')
        await discover(client, server, signal)
      } catch {
        await close()
        // Native provider logs are for the operator. Never emit raw stderr, paths, configuration or server error data.
        console.error('MCP capability unavailable:', server.capabilityId, 'MCP_BRIDGE_STARTUP_FAILED')
        return offline
      }
      return {
        availability: () => transport.online ? 'online' : 'offline',
        permitsActor: (method, actorId) => server.methods[method]?.actors.includes(actorId) === true,
        async invoke(method, args, actorId, abort, actionId) {
          const spec = server.methods[method]
          if (!spec?.actors.includes(actorId) || !transport.online || abort.aborted) return rejected()
          const payload = { ...args, ...spec.fixed }
          if (spec.actionIdField !== undefined) {
            if (typeof actionId !== 'string') return rejected()
            payload[spec.actionIdField] = actionId
          }
          if (!spec.validateWire(payload)) return rejected()
          let sent = false
          try {
            const result = await transport.withDispatch(
              () => { sent = true },
              () => client.request({ method: 'tools/call', params: { name: spec.mcpTool, arguments: payload } },
                // Let SDK translate its own timeout before Host's enclosing abort wins. An
                // earlier caller cancellation still propagates and never proves non-execution.
                CallToolResultSchema, { signal: abort, timeout: spec.timeoutMs - 35 }),
            )
            if (result.isError) {
              const conclusion = result.structuredContent
              if (spec.effect === 'read' || (spec.noEffectContract && object(conclusion) &&
                  Object.keys(conclusion).length === 1 && conclusion.status === 'not-executed')) return rejected()
              throw publicError('MCP_BRIDGE_UNKNOWN')
            }
            // Client.request checks the MCP envelope only. Projection can hide a broken tool contract.
            if (!spec.validateWireResult(result.structuredContent)) throw publicError('MCP_BRIDGE_INVALID_RESULT')
            const data = project(spec.result, result.structuredContent)
            if (!spec.validateResult(data) || includesSecret(data, token) || Buffer.byteLength(JSON.stringify(data)) > 16 * 1024)
              throw publicError('MCP_BRIDGE_INVALID_RESULT')
            return { completion: 'completed', data }
          } catch {
            if (spec.effect === 'read' || !sent) return rejected()
            throw publicError('MCP_BRIDGE_RESULT_UNKNOWN')
          }
        },
        close,
      }
    },
  }
}

export default async function mcpBridge(ctx, config) {
  let servers
  try {
    servers = await readConfiguration(config.configPath)
  } catch {
    throw publicError('MCP_BRIDGE_INVALID_OPERATOR_CONFIG')
  }
  for (const server of servers) ctx.effect(() => ctx.capabilities.register(provider(server, config.mcpToken)))
}
