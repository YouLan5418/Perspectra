import { packFixture } from '../support/pack-fixture.ts'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { expect, it } from 'vitest'
import { runCarrierDemo } from '../../examples/external-cognition-lab/carrier-demo.ts'
import { runMcpDemo } from '../../examples/external-cognition-lab/mcp-demo.ts'
import { runMemoryDemo } from '../../examples/external-cognition-lab/memory-demo.ts'

const unity = process.env.PERSPECTRA_CARRIER_UNITY_EXE
const assets = resolve(process.env.HCW_HINDSIGHT_ONNX_DIR ?? '.tmp/hindsight-e5-small')
const hasMcp = (() => {
  try {
    createRequire(resolve('examples/host-plugins/mcp-bridge/index.mjs')).resolve(
      '@modelcontextprotocol/sdk/client/index.js',
    )
    return true
  } catch {
    return false
  }
})()

it.skipIf(!unity)(
  'A: real Unity retains a terminal through disconnect and the Host awards and wakes once',
  async () => {
    const report = await runCarrierDemo(unity!)
    expect(report).toMatchObject({ medals: 1, wakeCount: 1, reconnected: true, followUpCommitted: true })
  },
  150_000,
)

it.skipIf(!hasMcp)(
  'B: room changes and ordinary turns continue while a real stdio write requires reconciliation',
  async () => {
    const report = await runMcpDemo(undefined, packFixture('plugin-capabilities-demo'))
    expect(report).toMatchObject({
      unknownWriteAttempts: 1,
      returnedFromAnotherRoom: true,
      roleRead: true,
      bystanderRead: false,
      toolReenabled: true,
    })
  },
  100_000,
)

it.skipIf(!existsSync(join(assets, 'onnx/model_quantized.onnx')))(
  'C: real external receipt is linked through private Source and installed E5 archive into the proper role prompt',
  async () => {
    const report = await runMemoryDemo(undefined, false, packFixture('plugin-capabilities-demo'))
    expect(report.sourceSeq).toBe(report.receiptSeq)
    expect(report.installed.witness).toBeGreaterThanOrEqual(report.receiptSeq)
    expect(report.installed.bystander).toBeGreaterThanOrEqual(report.receiptSeq)
    expect(report.recall).toEqual({ witness: true, bystander: false, shortTermLeak: false })
    expect(report.reflection).toMatchObject({ triggers: 1, commits: 1, worldStateWrites: 0 })
  },
  160_000,
)
