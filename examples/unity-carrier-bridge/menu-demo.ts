import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startCarrierObservatory } from './observatory-demo.ts'

export const startCarrierMenu = () => startCarrierObservatory({ menu: true })

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const demo = await startCarrierMenu()
  try {
    const player = await demo.launch(process.argv[2])
    console.log('Start Observatory, publish its player menu, then select a visible mirror skill.')
    process.exitCode = (await player.exit) ?? 1
  } finally {
    await demo.close()
  }
}
