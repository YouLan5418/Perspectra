import { runCarrierDemo } from './carrier-demo.ts'
import { LiveBudget, allowedModels, type LiveModel } from './lab-model.ts'
import { runMcpDemo } from './mcp-demo.ts'
import { runMemoryDemo } from './memory-demo.ts'

const args = process.argv.slice(2)
const scenarios = args.find(arg => arg.startsWith('--scenario='))?.slice('--scenario='.length) ?? 'ABC'
if (!['A', 'B', 'C', 'ABC'].includes(scenarios)) throw new Error('Choose --scenario=A, B, C, or ABC')
const selected = args.find(arg => arg.startsWith('--live='))?.slice('--live='.length)
if (selected && !allowedModels.some(model => model === selected))
  throw new Error('Model not allowed for the public fixture')
const focus = args
  .find(arg => arg.startsWith('--focus='))
  ?.slice('--focus='.length)
  .split(',')
const live = selected ? new LiveBudget(selected as LiveModel, focus) : undefined
const outcomes: Record<string, unknown> = {}
for (const scenario of scenarios) {
  try {
    if (scenario === 'A') {
      const executable = process.env.PERSPECTRA_CARRIER_UNITY_EXE
      if (!executable)
        throw new Error(
          'A requires PERSPECTRA_CARRIER_UNITY_EXE set to a Windows Player built from the public Carrier sample',
        )
      outcomes.A = await runCarrierDemo(executable, live)
    }
    if (scenario === 'B') outcomes.B = await runMcpDemo(live)
    if (scenario === 'C') outcomes.C = await runMemoryDemo(live, args.includes('--spoken'))
  } catch (error) {
    outcomes[scenario] = { failed: error instanceof Error ? error.message : String(error) }
    process.exitCode = 1
  }
}
console.log(
  JSON.stringify(
    {
      kind: live ? 'bounded-public-model-sample' : 'deterministic-offline',
      outcomes,
      ...(live ? { model: live.model, actualUpstreamCalls: live.calls.length, calls: live.calls } : {}),
    },
    null,
    2,
  ),
)
