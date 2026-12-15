// This is an external stdio server for authoring clients. Do not install it as a gameplay plugin.
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { connectDirector, toolsForScope } from '../../runtime-creation/agent.mjs'

const director = connectDirector()
const server = new Server({ name: 'perspectra-director', version: '0.1.0' }, { capabilities: { tools: {} } })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: toolsForScope(await director('director_inspect')),
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try {
    const result = await director(params.name, params.arguments)
    return { content: [{ type: 'text', text: JSON.stringify(result) }] }
  } catch (error) {
    return { isError: true, content: [{ type: 'text', text: error.message }] }
  }
})
await server.connect(new StdioServerTransport())
