/** Experimental encoder worker; no model credentials, archives or authority are loaded here. */
import { parentPort, workerData } from 'node:worker_threads'
import { NodeE5, E5_MAX_TOKENS } from './e5.ts'
// Retrieval uses the existing thread. Attention owns a separate native process.
const strict = !parentPort
const directory = parentPort ? workerData.directory : process.argv[2]
if (!parentPort && !process.send) throw new Error('E5 worker requires a parent')
const reply = (data: unknown) => {
  if (parentPort) parentPort.postMessage(data)
  else process.send!(data)
}
let encoder: NodeE5 | undefined
let busy = false
async function encode(request: { texts: string[]; query: boolean; batchSize?: number }) {
  if (busy) {
    reply({ error: 'E5 worker is busy' })
    return
  }
  busy = true
  try {
    if (
      !Array.isArray(request.texts) ||
      !request.texts.every(t => typeof t === 'string') ||
      typeof request.query !== 'boolean'
    )
      throw new Error('Invalid E5 input')
    encoder ??= await NodeE5.open(directory)
    const tokens = request.texts.map(t => encoder!.tokens(t, request.query, !strict))
    if (strict && tokens.some(row => row.length > E5_MAX_TOKENS)) {
      reply({ error: 'input_rejected' })
      return
    }
    const vectors = await encoder.encodeTokens(request.texts, tokens, request.batchSize)
    reply({ result: strict ? { vectors } : { tokens, vectors } })
  } catch {
    reply({ error: 'Local E5 request failed; verify frozen assets and native runtime' })
  } finally {
    busy = false
  }
}
if (parentPort) parentPort.on('message', encode)
else process.on('message', encode)
