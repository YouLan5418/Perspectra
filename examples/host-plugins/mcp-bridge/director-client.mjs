import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { fileURLToPath } from 'node:url'

// End-to-end lab client. The child inherits neither Host nor model credentials.
export async function openDirectorClient(origin, token) {
  const client = new Client({ name: 'perspectra-lab-client', version: '0.1.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./director.mjs', import.meta.url))],
    env: { PERSPECTRA_DIRECTOR_AGENT_ORIGIN: origin, PERSPECTRA_DIRECTOR_AGENT_TOKEN: token },
  })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    return {
      tools,
      close: () => client.close(),
      async call(name, args = {}) {
        const result = await client.callTool({ name, arguments: args })
        const text = result.content[0].text
        return result.isError ? { error: text } : JSON.parse(text)
      },
    }
  } catch (error) {
    await client.close()
    throw error
  }
}
