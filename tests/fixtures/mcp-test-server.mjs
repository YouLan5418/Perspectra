import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers/promises'

const path = process.argv[2],
  startup = process.argv[3]
const publicNamespace = 'temporary-public-notes'
const text = maxLength => ({ type: 'string', maxLength, minLength: 1 })
const obj = properties => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
})
const note = obj({ title: text(80), excerpt: text(240) })
const namespace = { const: publicNamespace }
const wireResult = obj({ items: { type: 'array', maxItems: 10, items: note }, internal: text(1024) })
const writeArgs = obj({
  title: { ...text(80), enum: ['normal', 'decline', 'ambiguous', 'process-exit', 'invalid-output'] },
  line: text(240),
  namespace,
  operationId: text(200),
})
const ok = obj({ ok: { const: true } })
const tools = [
  { name: 'public_note_search', inputSchema: obj({ query: text(120), namespace }), outputSchema: wireResult },
  { name: 'public_note_append', inputSchema: writeArgs, outputSchema: ok },
  { name: 'unmapped_fixture_tool', inputSchema: obj({}), outputSchema: obj({}) },
]
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')
const internal = process.env.PERSPECTRA_MCP_TOKEN || 'internal-lab-marker'
const read = () => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [])
if (startup === 'crash-at-open') process.exit(14)
if (startup === 'invalid-schema') tools[0].outputSchema = obj({ incompatible: text(80) })
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  if (request.method === 'initialize') {
    send(request.id, {
      protocolVersion: '2025-11-25',
      serverInfo: { name: 'public-notebook-fixture', version: '0.1.0' },
      capabilities: { tools: {} },
      instructions: 'internal: fixture-only instructions stay outside the game',
    })
  } else if (request.method === 'tools/list') {
    send(request.id, { tools })
  } else if (request.method === 'tools/call') {
    const { name, arguments: args } = request.params
    appendFileSync(
      path + '.calls',
      JSON.stringify({ name, operationId: args.operationId ?? null, tag: args.query ?? args.title }) + '\n',
    )
    if (args.namespace !== publicNamespace || !['public_note_search', 'public_note_append'].includes(name)) {
      send(request.id, { isError: true, content: [{ type: 'text', text: 'Fixture scope rejected' }] })
      continue
    }
    if (name === 'public_note_search') {
      if (args.query === 'timeout') await setTimeout(1100)
      if (args.query === 'oversize') {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: request.id,
            result: { content: [{ type: 'text', text: 'a'.repeat(66000) }] },
          }) + '\n',
        )
        continue
      }
      const notes = [{ title: '值班登记', excerpt: args.query === 'echo' ? internal : '夜班表已更新。' }]
      const structuredContent = startup === 'invalid-wire-result' ? { items: notes } : { items: notes, internal }
      send(request.id, { content: [{ type: 'text', text: internal }], structuredContent })
      continue
    }
    if (args.title === 'decline') {
      send(request.id, {
        isError: true,
        structuredContent: { status: 'not-executed' },
        content: [{ type: 'text', text: internal }],
      })
      continue
    }
    const rows = read()
    if (!rows.some(row => row.actionId === args.operationId)) {
      rows.push({ actionId: args.operationId, title: args.title, line: args.line })
      writeFileSync(path, JSON.stringify(rows), 'utf8')
    }
    if (args.title === 'process-exit') process.exit(13)
    if (args.title === 'ambiguous') {
      send(request.id, { isError: true, content: [{ type: 'text', text: internal }] })
      continue
    }
    if (args.title === 'invalid-output') {
      send(request.id, { content: [], structuredContent: { wrong: true } })
      continue
    }
    const structuredContent = startup === 'invalid-wire-result' ? { ok: true, extra: true } : { ok: true }
    send(request.id, { content: [{ type: 'text', text: internal }], structuredContent })
  } else if (typeof request.id === 'number') {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        error: { code: -32601, message: 'Unsupported fixture operation' },
      }) + '\n',
    )
  }
}
